import { createHash } from 'node:crypto';
import {
  computeReminderFireAt,
  parseIsoPlainDate,
  parseIsoPlainTime,
  type OccurrenceForReminder,
  type ReminderDefinition,
  type TaskDateKind,
} from '@brinketask/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { notificationDeliveries, reminderJobs, reminders, tasks } from '../db/schema.js';
import { instantToDbTimestamp, normalizeWallClockTime } from './clock.js';

export type Tx = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export interface ReminderRowLike {
  readonly id: string;
  readonly triggerType: string;
  readonly offsetMinutes: number | null;
  readonly daysBefore: number | null;
  readonly atTime: string | null;
}

export interface TaskForReminderJobs {
  readonly id: string;
  readonly status: string;
  readonly deletedAt: Date | null;
  readonly dateKind: string;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly timeZone: string | null;
  readonly version: number;
}

/**
 * Deterministic `reminder_jobs.idempotency_key` = SHA-256 of
 * `(reminder_id, occurrence_date, occurrence_time, generation, snoozed_from_job_id)`.
 */
export function computeReminderJobIdempotencyKey(params: {
  readonly reminderId: string;
  readonly occurrenceDate: string;
  readonly occurrenceTime: string | null;
  readonly generation: number;
  readonly snoozedFromJobId: string | null;
}): string {
  const normalizedTime =
    params.occurrenceTime !== null ? normalizeWallClockTime(params.occurrenceTime) : null;
  const payload = JSON.stringify([
    params.reminderId,
    params.occurrenceDate,
    normalizedTime,
    params.generation,
    params.snoozedFromJobId,
  ]);
  return createHash('sha256').update(payload).digest('hex');
}

/** Converts a `reminders` table row (with `trigger_type = 'time'`) to `@brinketask/core`'s type. */
export function toCoreReminderDefinition(row: ReminderRowLike): ReminderDefinition {
  if (row.offsetMinutes !== null) {
    return { kind: 'offset', offsetMinutes: row.offsetMinutes };
  }
  if (row.daysBefore !== null) {
    return {
      kind: 'allday',
      daysBefore: row.daysBefore,
      atTime: row.atTime !== null ? parseIsoPlainTime(row.atTime) : null,
    };
  }
  throw new Error(`Reminder ${row.id} has neither offset_minutes nor days_before`);
}

/** Converts a task's date fields to `@brinketask/core`'s {@link OccurrenceForReminder}. */
export function toCoreOccurrenceForReminder(task: {
  readonly dateKind: string;
  readonly dueDate: string | null;
  readonly dueTime: string | null;
  readonly timeZone: string | null;
}): OccurrenceForReminder {
  const dateKind = task.dateKind as TaskDateKind;
  if (dateKind === 'none' || task.dueDate === null) {
    return { dateKind: 'none' };
  }
  if (dateKind === 'allday') {
    return { dateKind: 'allday', dueDate: parseIsoPlainDate(task.dueDate) };
  }
  if (task.dueTime === null) {
    throw new Error('Datetime task missing due_time');
  }
  return {
    dateKind: 'datetime',
    dueDate: parseIsoPlainDate(task.dueDate),
    dueTime: parseIsoPlainTime(task.dueTime),
    timeZone: task.timeZone,
  };
}

/**
 * Cancels all pending and in-flight dispatching `reminder_jobs` for the given task IDs inside the
 * current transaction. Cancelling `'dispatching'` jobs ensures the scheduler's pre-send liveness
 * check aborts any send for a task that was concurrently edited, completed, or deleted.
 */
export async function cancelPendingReminderJobs(tx: Tx, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  const cancelledJobs = await tx
    .update(reminderJobs)
    .set({ status: 'cancelled', claimExpiresAt: null })
    .where(
      and(
        inArray(reminderJobs.taskId, [...taskIds]),
        inArray(reminderJobs.status, ['pending', 'dispatching']),
      ),
    )
    .returning({ id: reminderJobs.id });

  if (cancelledJobs.length > 0) {
    await tx
      .update(notificationDeliveries)
      .set({
        status: 'failed',
        error: 'job_cancelled',
        claimExpiresAt: null,
        nextRetryAt: null,
      })
      .where(
        and(
          inArray(
            notificationDeliveries.jobId,
            cancelledJobs.map((j) => j.id),
          ),
          inArray(notificationDeliveries.status, ['pending', 'sending']),
        ),
      );
  }
}

/**
 * Cancels any existing pending `reminder_jobs` for `task` and regenerates exactly one pending job
 * per active time reminder for the task's current occurrence, in the same transaction.
 *
 * Jobs whose `fire_at` is already in the past at creation time are still inserted as `pending`
 * (the P1-T3 scheduler applies the 1 h expiry rule).
 */
export async function materializeReminderJobsForTask(
  tx: Tx,
  params: {
    readonly task: TaskForReminderJobs;
    readonly activeReminders: readonly ReminderRowLike[];
    readonly userId: string;
    readonly userTimeZone: string;
    readonly defaultAlldayReminderTime: string;
  },
): Promise<void> {
  const { task, activeReminders, userId, userTimeZone, defaultAlldayReminderTime } = params;
  await cancelPendingReminderJobs(tx, [task.id]);

  if (
    task.status !== 'open' ||
    task.deletedAt !== null ||
    task.dateKind === 'none' ||
    task.dueDate === null ||
    activeReminders.length === 0
  ) {
    return;
  }

  const occurrence = toCoreOccurrenceForReminder(task);
  const defaultTime = parseIsoPlainTime(defaultAlldayReminderTime);
  const normalizedOccTime = task.dueTime !== null ? normalizeWallClockTime(task.dueTime) : null;

  const rowsToInsert = activeReminders
    .filter((r) => r.triggerType === 'time')
    .map((reminder) => {
      const def = toCoreReminderDefinition(reminder);
      const fireAtInstant = computeReminderFireAt(occurrence, def, {
        userTimeZone,
        defaultAllDayReminderTime: defaultTime,
      });
      const idempotencyKey = computeReminderJobIdempotencyKey({
        reminderId: reminder.id,
        occurrenceDate: task.dueDate!,
        occurrenceTime: normalizedOccTime,
        generation: task.version,
        snoozedFromJobId: null,
      });
      return {
        reminderId: reminder.id,
        taskId: task.id,
        userId,
        occurrenceDate: task.dueDate!,
        occurrenceTime: normalizedOccTime,
        fireAt: instantToDbTimestamp(fireAtInstant),
        status: 'pending',
        generation: task.version,
        snoozedFromJobId: null,
        idempotencyKey,
      };
    });

  if (rowsToInsert.length > 0) {
    await tx.insert(reminderJobs).values(rowsToInsert);
  }
}

/**
 * Recomputes `fire_at` in place for all pending non-snoozed `reminder_jobs` belonging to floating
 * tasks (`tasks.time_zone IS NULL`, covering both floating datetime and all-day tasks) of `userId`
 * after the user changes `users.time_zone`. Pinned tasks (`tasks.time_zone IS NOT NULL`) are left
 * untouched. Must run inside the same transaction as the `users.time_zone` update.
 */
export async function recomputeFloatingReminderJobsForUser(
  tx: Tx,
  params: {
    readonly userId: string;
    readonly newTimeZone: string;
    readonly defaultAlldayReminderTime: string;
  },
): Promise<number> {
  const { userId, newTimeZone, defaultAlldayReminderTime } = params;
  const defaultTime = parseIsoPlainTime(defaultAlldayReminderTime);

  const pendingRows = await tx
    .select({
      jobId: reminderJobs.id,
      occurrenceDate: reminderJobs.occurrenceDate,
      occurrenceTime: reminderJobs.occurrenceTime,
      dateKind: tasks.dateKind,
      reminderId: reminders.id,
      triggerType: reminders.triggerType,
      offsetMinutes: reminders.offsetMinutes,
      daysBefore: reminders.daysBefore,
      atTime: reminders.atTime,
    })
    .from(reminderJobs)
    .innerJoin(tasks, eq(tasks.id, reminderJobs.taskId))
    .innerJoin(reminders, eq(reminders.id, reminderJobs.reminderId))
    .where(
      and(
        eq(reminderJobs.userId, userId),
        eq(reminderJobs.status, 'pending'),
        isNull(reminderJobs.snoozedFromJobId),
        isNull(tasks.deletedAt),
        eq(tasks.status, 'open'),
        isNull(tasks.timeZone),
        isNull(reminders.deletedAt),
      ),
    );

  let updated = 0;
  for (const row of pendingRows) {
    if (row.triggerType !== 'time') continue;
    const occurrence = toCoreOccurrenceForReminder({
      dateKind: row.dateKind,
      dueDate: row.occurrenceDate,
      dueTime: row.occurrenceTime,
      timeZone: null,
    });
    const def = toCoreReminderDefinition({
      id: row.reminderId,
      triggerType: row.triggerType,
      offsetMinutes: row.offsetMinutes,
      daysBefore: row.daysBefore,
      atTime: row.atTime,
    });
    const newFireAt = computeReminderFireAt(occurrence, def, {
      userTimeZone: newTimeZone,
      defaultAllDayReminderTime: defaultTime,
    });
    await tx
      .update(reminderJobs)
      .set({ fireAt: instantToDbTimestamp(newFireAt) })
      .where(eq(reminderJobs.id, row.jobId));
    updated += 1;
  }
  return updated;
}
