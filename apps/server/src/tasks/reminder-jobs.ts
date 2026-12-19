import { createHash } from 'node:crypto';
import {
  computeReminderFireAt,
  parseIsoPlainDate,
  parseIsoPlainTime,
  REMINDER_EXPIRY_MINUTES,
  type OccurrenceForReminder,
  type ReminderDefinition,
  type TaskDateKind,
} from '@brinketask/core';
import { and, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { notificationDeliveries, reminderJobs } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { instantToDbTimestamp, normalizeWallClockTime } from './clock.js';

export const RECOMPUTE_BATCH_SIZE = 1000;
const EXPIRED_LOG_SAMPLE_LIMIT = 50;

export interface RecomputeReminderJobsTestHooks {
  /** Test-only hook invoked after candidate pending jobs are locked `FOR UPDATE`, before batched updates execute. */
  readonly afterJobsLocked?: () => Promise<void>;
}

export interface RecomputeReminderJobsResult {
  readonly updatedCount: number;
  readonly expiredCount: number;
  readonly batches: number;
}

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
 * By default, jobs whose `fire_at` is already in the past at creation time are still inserted as
 * `pending` (the P1-T3 scheduler applies the 1 h expiry rule). Pass `onlyFutureAfter` (e.g. on
 * reopen) to skip reminders whose computed `fire_at <= onlyFutureAfter`.
 */
export async function materializeReminderJobsForTask(
  tx: Tx,
  params: {
    readonly task: TaskForReminderJobs;
    readonly activeReminders: readonly ReminderRowLike[];
    readonly userId: string;
    readonly userTimeZone: string;
    readonly defaultAlldayReminderTime: string;
    /** When set, only inserts jobs whose computed `fire_at` is strictly greater than this instant. */
    readonly onlyFutureAfter?: Temporal.Instant | undefined;
  },
): Promise<void> {
  const {
    task,
    activeReminders,
    userId,
    userTimeZone,
    defaultAlldayReminderTime,
    onlyFutureAfter,
  } = params;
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
    .flatMap((reminder) => {
      const def = toCoreReminderDefinition(reminder);
      const fireAtInstant = computeReminderFireAt(occurrence, def, {
        userTimeZone,
        defaultAllDayReminderTime: defaultTime,
      });
      if (
        onlyFutureAfter !== undefined &&
        Temporal.Instant.compare(fireAtInstant, onlyFutureAfter) <= 0
      ) {
        return [];
      }
      const idempotencyKey = computeReminderJobIdempotencyKey({
        reminderId: reminder.id,
        occurrenceDate: task.dueDate!,
        occurrenceTime: normalizedOccTime,
        generation: task.version,
        snoozedFromJobId: null,
      });
      return [
        {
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
        },
      ];
    });

  if (rowsToInsert.length > 0) {
    await tx.insert(reminderJobs).values(rowsToInsert);
  }
}

/**
 * Recomputes `fire_at` in bounded set-based batches for all pending non-snoozed `reminder_jobs`
 * belonging to floating datetime and all-day tasks (`tasks.time_zone IS NULL`) of `userId` after
 * `users.time_zone` changes. Must run inside the same transaction as the `users` `FOR UPDATE` row
 * lock.
 *
 * Rules:
 * - Pinned tasks (`tasks.time_zone IS NOT NULL`), non-pending jobs (`dispatching`/`done`/`cancelled`/
 *   `expired`), and snooze children (`snoozed_from_job_id IS NOT NULL` — preserving relative offsets
 *   for `10m`/`1h` snoozes, with `tomorrow` snoozes remaining frozen instants computed at snooze
 *   time) are left untouched.
 * - DST uses Temporal `disambiguation: 'compatible'` via `@brinketask/core`'s `computeReminderFireAt`.
 * - Jobs whose recomputed `fire_at` lands strictly more than `REMINDER_EXPIRY_MINUTES` (1 h) before
 *   `now` are transitioned to `status = 'expired'` (with `claimed_at = now`, never silently dropped)
 *   and logged; jobs < 1 h late stay `status = 'pending'` so the scheduler dispatches them on its
 *   next tick.
 * - Acquires `FOR UPDATE OF rj` ordered by `rj.id ASC` (respecting the global `users -> reminder_jobs`
 *   lock order) and applies batched `UPDATE ... FROM jsonb_to_recordset(...)` statements fenced on
 *   `rj.status = 'pending'`, avoiding per-row round trips.
 */
export async function recomputeFloatingReminderJobsForUser(
  tx: Tx,
  params: {
    readonly userId: string;
    readonly fromTimeZone: string;
    readonly newTimeZone: string;
    readonly defaultAlldayReminderTime: string;
    readonly now: Temporal.Instant;
    readonly logger?: Logger | undefined;
    readonly testHooks?: RecomputeReminderJobsTestHooks | undefined;
  },
): Promise<RecomputeReminderJobsResult> {
  const { userId, fromTimeZone, newTimeZone, defaultAlldayReminderTime, now, logger, testHooks } =
    params;
  const defaultTime = parseIsoPlainTime(defaultAlldayReminderTime);
  const expiryCutoff = now.subtract({ minutes: REMINDER_EXPIRY_MINUTES });
  const nowIso = now.toString();

  const pendingRows = await tx.execute<{
    job_id: string;
    occurrence_date: string;
    occurrence_time: string | null;
    date_kind: string;
    reminder_id: string;
    trigger_type: string;
    offset_minutes: number | null;
    days_before: number | null;
    at_time: string | null;
  }>(sql`
    SELECT
      rj.id AS job_id,
      rj.occurrence_date::text AS occurrence_date,
      rj.occurrence_time::text AS occurrence_time,
      t.date_kind,
      r.id AS reminder_id,
      r.trigger_type,
      r.offset_minutes,
      r.days_before,
      r.at_time::text AS at_time
    FROM reminder_jobs rj
    JOIN tasks t ON t.id = rj.task_id
    JOIN reminders r ON r.id = rj.reminder_id
    WHERE rj.user_id = ${userId}
      AND rj.status = 'pending'
      AND rj.handled_at IS NULL
      AND rj.snoozed_from_job_id IS NULL
      AND t.deleted_at IS NULL
      AND t.status = 'open'
      AND t.time_zone IS NULL
      AND t.date_kind IN ('allday', 'datetime')
      AND r.deleted_at IS NULL
      AND r.trigger_type = 'time'
    ORDER BY rj.id ASC
    FOR UPDATE OF rj
  `);

  await testHooks?.afterJobsLocked?.();

  if (pendingRows.length === 0) {
    return { updatedCount: 0, expiredCount: 0, batches: 0 };
  }

  interface RecomputeRow {
    readonly id: string;
    readonly fire_at: string;
    readonly expired: boolean;
  }

  const updates: RecomputeRow[] = [];
  const expiredJobIds: string[] = [];

  for (const row of pendingRows) {
    const occurrence = toCoreOccurrenceForReminder({
      dateKind: row.date_kind,
      dueDate: row.occurrence_date,
      dueTime: row.occurrence_time,
      timeZone: null,
    });
    const def = toCoreReminderDefinition({
      id: row.reminder_id,
      triggerType: row.trigger_type,
      offsetMinutes: row.offset_minutes,
      daysBefore: row.days_before,
      atTime: row.at_time,
    });
    const newFireAt = computeReminderFireAt(occurrence, def, {
      userTimeZone: newTimeZone,
      defaultAllDayReminderTime: defaultTime,
    });
    const isExpired = Temporal.Instant.compare(newFireAt, expiryCutoff) < 0;
    updates.push({
      id: row.job_id,
      fire_at: newFireAt.toString(),
      expired: isExpired,
    });
    if (isExpired) {
      expiredJobIds.push(row.job_id);
    }
  }

  let batches = 0;
  for (let offset = 0; offset < updates.length; offset += RECOMPUTE_BATCH_SIZE) {
    const batch = updates.slice(offset, offset + RECOMPUTE_BATCH_SIZE);
    await tx.execute(sql`
      UPDATE reminder_jobs AS rj
      SET fire_at = v.fire_at,
          status = CASE WHEN v.expired THEN 'expired' ELSE rj.status END,
          claimed_at = CASE WHEN v.expired THEN ${nowIso}::timestamptz ELSE rj.claimed_at END,
          claim_expires_at = CASE WHEN v.expired THEN NULL ELSE rj.claim_expires_at END
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
        AS v(id uuid, fire_at timestamptz, expired boolean)
      WHERE rj.id = v.id
        AND rj.status = 'pending'
        AND rj.handled_at IS NULL
    `);
    batches += 1;
  }

  if (expiredJobIds.length > 0) {
    logger?.info(
      {
        userId,
        fromTimeZone,
        toTimeZone: newTimeZone,
        expiredCount: expiredJobIds.length,
        jobIds: expiredJobIds.slice(0, EXPIRED_LOG_SAMPLE_LIMIT),
        truncated: expiredJobIds.length > EXPIRED_LOG_SAMPLE_LIMIT,
      },
      'reminder jobs expired after profile time zone change (overdue by more than 1 hour)',
    );
  }

  return {
    updatedCount: updates.length,
    expiredCount: expiredJobIds.length,
    batches,
  };
}
