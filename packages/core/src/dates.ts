import { ReminderValidationError } from './errors.js';
import {
  DEFAULT_ALLDAY_REMINDER_TIME_STR,
  MAX_REMINDER_OFFSET_MINUTES,
  type OccurrenceForReminder,
} from './reminders.js';
import { resolveWallClockValidated } from './temporal.js';
import { validateIanaTimeZone } from './time-zone.js';

export type TaskDateSpec = OccurrenceForReminder;

export interface SnoozeContext {
  readonly userTimeZone: string;
  readonly defaultAllDayReminderTime?: Temporal.PlainTime;
}

export type SnoozeTarget =
  | { readonly kind: 'minutes'; readonly minutes: number }
  | { readonly kind: 'tomorrow'; readonly reminderFireAt: Temporal.Instant };

/**
 * Resolves the concrete due instant of a datetime task in its effective zone
 * (pinned zone if set, else `profileZone`). Returns `null` for `none` and `allday` tasks.
 */
export function resolveTaskInstant(
  task: TaskDateSpec,
  profileZone: string,
): Temporal.Instant | null {
  const canonicalProfileZone = validateIanaTimeZone(profileZone);
  if (task.dateKind !== 'datetime') {
    return null;
  }
  const effectiveZone =
    task.timeZone !== null ? validateIanaTimeZone(task.timeZone) : canonicalProfileZone;
  return resolveWallClockValidated(task.dueDate, task.dueTime, effectiveZone).toInstant();
}

/**
 * Returns the civil date of a task in the user's profile zone (SPEC-MVP §5.3):
 * - `none`: `null`
 * - `allday`: `task.dueDate` directly (civil date with no time zone)
 * - `datetime` floating: civil date of `(dueDate, dueTime)` resolved in `profileZone`
 * - `datetime` pinned: resolved in the task's pinned zone first, then converted to
 *   `profileZone` before taking the civil date (for Today / Tomorrow / Next 7 Days).
 */
export function taskCivilDateInProfileZone(
  task: TaskDateSpec,
  profileZone: string,
): Temporal.PlainDate | null {
  const canonicalProfileZone = validateIanaTimeZone(profileZone);
  if (task.dateKind === 'none') {
    return null;
  }
  if (task.dateKind === 'allday') {
    return task.dueDate;
  }
  if (task.timeZone === null) {
    return resolveWallClockValidated(
      task.dueDate,
      task.dueTime,
      canonicalProfileZone,
    ).toPlainDate();
  }
  const canonicalTaskZone = validateIanaTimeZone(task.timeZone);
  return resolveWallClockValidated(task.dueDate, task.dueTime, canonicalTaskZone)
    .withTimeZone(canonicalProfileZone)
    .toPlainDate();
}

/**
 * Determines whether a task is overdue at an explicit clock instant `now` (SPEC-MVP §5.3):
 * - `none`: `false`
 * - `allday`: `true` when `task.dueDate < today` in `profileZone`
 * - `datetime`: `true` when the task's resolved instant is strictly before `now` (`dueInstant < now`)
 */
export function isOverdue(task: TaskDateSpec, now: Temporal.Instant, profileZone: string): boolean {
  const canonicalProfileZone = validateIanaTimeZone(profileZone);
  if (task.dateKind === 'none') {
    return false;
  }
  if (task.dateKind === 'allday') {
    const today = now.toZonedDateTimeISO(canonicalProfileZone).toPlainDate();
    return Temporal.PlainDate.compare(task.dueDate, today) < 0;
  }
  const effectiveZone =
    task.timeZone !== null ? validateIanaTimeZone(task.timeZone) : canonicalProfileZone;
  const dueInstant = resolveWallClockValidated(
    task.dueDate,
    task.dueTime,
    effectiveZone,
  ).toInstant();
  return Temporal.Instant.compare(dueInstant, now) < 0;
}

function resolveSnoozeTargetInstant(
  tomorrow: Temporal.PlainDate,
  wallTime: Temporal.PlainTime,
  canonicalZone: string,
  now: Temporal.Instant,
): Temporal.Instant {
  const compatible = resolveWallClockValidated(
    tomorrow,
    wallTime,
    canonicalZone,
    'compatible',
  ).toInstant();
  if (Temporal.Instant.compare(compatible, now) > 0) {
    return compatible;
  }
  const later = resolveWallClockValidated(tomorrow, wallTime, canonicalZone, 'later').toInstant();
  if (Temporal.Instant.compare(later, now) > 0) {
    return later;
  }
  return resolveWallClockValidated(
    tomorrow.add({ days: 1 }),
    wallTime,
    canonicalZone,
    'compatible',
  ).toInstant();
}

/**
 * Computes the snooze `fire_at` instant for "Tomorrow" (DECISIONS.md, SPEC-MVP §5.5):
 * - Target civil date = the civil date of the action instant `now` in the task's effective
 *   zone (pinned zone if set, else `userTimeZone`; `allday` uses `userTimeZone`) plus one day.
 * - Target wall-clock time = `reminderFireAt`'s wall-clock time in that zone (`datetime`), or
 *   `defaultAllDayReminderTime` (default `06:00`) for `allday` tasks.
 * - Resolved with `disambiguation: 'compatible'`; if a cross-midnight fall-back overlap puts
 *   that instant at or before `now`, resolves with `disambiguation: 'later'` (and falls back to
 *   the next civil day if still not after `now`), so the result is always strictly after `now`.
 * - `none`: throws {@link ReminderValidationError} (`code: 'incompatible_reminder_kind'`).
 */
export function computeSnoozeTomorrow(
  task: TaskDateSpec,
  now: Temporal.Instant,
  reminderFireAt: Temporal.Instant,
  context: SnoozeContext,
): Temporal.Instant {
  const canonicalUserZone = validateIanaTimeZone(context.userTimeZone);
  if (task.dateKind === 'none') {
    throw new ReminderValidationError(
      'incompatible_reminder_kind',
      'Tasks without a due date cannot be snoozed',
    );
  }
  if (task.dateKind === 'allday') {
    const tomorrow = now.toZonedDateTimeISO(canonicalUserZone).toPlainDate().add({ days: 1 });
    const reminderTime =
      context.defaultAllDayReminderTime ??
      Temporal.PlainTime.from(DEFAULT_ALLDAY_REMINDER_TIME_STR);
    return resolveSnoozeTargetInstant(tomorrow, reminderTime, canonicalUserZone, now);
  }
  const effectiveZone =
    task.timeZone !== null ? validateIanaTimeZone(task.timeZone) : canonicalUserZone;
  const tomorrow = now.toZonedDateTimeISO(effectiveZone).toPlainDate().add({ days: 1 });
  const firedWallTime = reminderFireAt.toZonedDateTimeISO(effectiveZone).toPlainTime();
  return resolveSnoozeTargetInstant(tomorrow, firedWallTime, effectiveZone, now);
}

/**
 * Computes the snooze `fire_at` instant for either a relative offset in minutes
 * (e.g. +10 min, +60 min) or "Tomorrow at the fired reminder's wall-clock time".
 */
export function computeSnoozeFireAt(
  task: TaskDateSpec,
  target: SnoozeTarget,
  now: Temporal.Instant,
  context: SnoozeContext,
): Temporal.Instant {
  if (target.kind === 'tomorrow') {
    return computeSnoozeTomorrow(task, now, target.reminderFireAt, context);
  }
  validateIanaTimeZone(context.userTimeZone);
  if (task.dateKind === 'none') {
    throw new ReminderValidationError(
      'incompatible_reminder_kind',
      'Tasks without a due date cannot be snoozed',
    );
  }
  if (
    !Number.isSafeInteger(target.minutes) ||
    target.minutes < 1 ||
    target.minutes > MAX_REMINDER_OFFSET_MINUTES
  ) {
    throw new ReminderValidationError(
      'invalid_offset_minutes',
      `Snooze minutes must be an integer in 1..${MAX_REMINDER_OFFSET_MINUTES}, got ${target.minutes}`,
    );
  }
  return now.add({ minutes: target.minutes });
}
