import { ReminderValidationError } from './errors.js';
import { resolveWallClockValidated } from './temporal.js';
import { validateIanaTimeZone } from './time-zone.js';

export const DEFAULT_ALLDAY_REMINDER_TIME_STR = '06:00';
export const MAX_REMINDERS_PER_TASK = 5;
export const MAX_REMINDER_DAYS_BEFORE = 365;
export const MAX_REMINDER_OFFSET_MINUTES = MAX_REMINDER_DAYS_BEFORE * 1440;
export const REMINDER_EXPIRY_MINUTES = 60;

const MINUTES_PER_DAY = 1440;

export type TaskDateKind = 'none' | 'allday' | 'datetime';

export type OccurrenceForReminder =
  | {
      readonly dateKind: 'none';
    }
  | {
      readonly dateKind: 'allday';
      readonly dueDate: Temporal.PlainDate;
    }
  | {
      readonly dateKind: 'datetime';
      readonly dueDate: Temporal.PlainDate;
      readonly dueTime: Temporal.PlainTime;
      /** `null` = floating (resolved in `userTimeZone`); non-null = pinned IANA zone. */
      readonly timeZone: string | null;
    };

export type ReminderDefinition =
  | {
      readonly kind: 'offset';
      /**
       * Minutes before the occurrence (0 = at time).
       * Split into `days = Math.floor(offsetMinutes / 1440)` subtracted as civil days
       * from `(dueDate, dueTime)` (DST-compatible disambiguation) and `rest = offsetMinutes % 1440`
       * subtracted as exact elapsed minutes.
       */
      readonly offsetMinutes: number;
    }
  | {
      readonly kind: 'allday';
      /** Civil days before the occurrence date (0 = on the day). */
      readonly daysBefore: number;
      /** Wall-clock reminder time; `null` uses `defaultAllDayReminderTime` (default 06:00). */
      readonly atTime: Temporal.PlainTime | null;
    };

export interface ReminderContext {
  readonly userTimeZone: string;
  readonly defaultAllDayReminderTime?: Temporal.PlainTime;
}

/**
 * Validates that a reminder definition is compatible with a task's `date_kind`
 * per SPEC-MVP §5.5 (no-date tasks cannot have reminders; datetime tasks require
 * `'offset'` reminders; all-day tasks require `'allday'` reminders).
 *
 * Throws {@link ReminderValidationError} (`code: 'incompatible_reminder_kind'`) on mismatch.
 */
export function assertReminderCompatibleWithDateKind(
  dateKind: TaskDateKind,
  reminder: ReminderDefinition,
): void {
  if (dateKind === 'none') {
    throw new ReminderValidationError(
      'incompatible_reminder_kind',
      'Tasks without a due date cannot have reminders',
    );
  }
  if (dateKind === 'datetime' && reminder.kind !== 'offset') {
    throw new ReminderValidationError(
      'incompatible_reminder_kind',
      'Datetime occurrences require an offset reminder',
    );
  }
  if (dateKind === 'allday' && reminder.kind !== 'allday') {
    throw new ReminderValidationError(
      'incompatible_reminder_kind',
      'All-day occurrences require an allday reminder',
    );
  }
}

/**
 * Computes the concrete `fire_at` instant for a reminder attached to an occurrence,
 * covering all four MVP reminder types (SPEC-MVP §5.5 and DECISIONS.md):
 * - Datetime: "at time" (`offsetMinutes = 0`) and "N minutes|hours|days before" (`offsetMinutes > 0`).
 * - All-day: "on the day at HH:MM" (`daysBefore = 0`) and "N days before at HH:MM" (`daysBefore > 0`),
 *   using `defaultAllDayReminderTime` (default `06:00`) when `atTime` is `null`.
 *
 * Throws {@link ReminderValidationError} for incompatible `date_kind` or invalid bounds,
 * and {@link RecurrenceValidationError} for invalid time zones.
 */
export function computeReminderFireAt(
  occurrence: OccurrenceForReminder,
  reminder: ReminderDefinition,
  context: ReminderContext,
): Temporal.Instant {
  const canonicalUserZone = validateIanaTimeZone(context.userTimeZone);
  assertReminderCompatibleWithDateKind(occurrence.dateKind, reminder);

  if (occurrence.dateKind === 'datetime' && reminder.kind === 'offset') {
    if (!Number.isSafeInteger(reminder.offsetMinutes) || reminder.offsetMinutes < 0) {
      throw new ReminderValidationError(
        'invalid_offset_minutes',
        `offsetMinutes must be a non-negative integer, got ${reminder.offsetMinutes}`,
      );
    }
    const effectiveZone =
      occurrence.timeZone !== null ? validateIanaTimeZone(occurrence.timeZone) : canonicalUserZone;

    // Timed reminders "N days before" build the day-shifted target directly from
    // civil parts (so a DST-gap shift on dueDate does not carry into the earlier day),
    // resolve it with compatible DST disambiguation, then subtract remaining minutes
    // as exact elapsed time.
    const days = Math.floor(reminder.offsetMinutes / MINUTES_PER_DAY);
    const rest = reminder.offsetMinutes % MINUTES_PER_DAY;
    const targetDate = days > 0 ? occurrence.dueDate.subtract({ days }) : occurrence.dueDate;
    const targetZdt = resolveWallClockValidated(targetDate, occurrence.dueTime, effectiveZone);
    return rest > 0 ? targetZdt.toInstant().subtract({ minutes: rest }) : targetZdt.toInstant();
  }

  if (occurrence.dateKind === 'allday' && reminder.kind === 'allday') {
    if (!Number.isSafeInteger(reminder.daysBefore) || reminder.daysBefore < 0) {
      throw new ReminderValidationError(
        'invalid_days_before',
        `daysBefore must be a non-negative integer, got ${reminder.daysBefore}`,
      );
    }
    const reminderDate = occurrence.dueDate.subtract({ days: reminder.daysBefore });
    const reminderTime =
      reminder.atTime ??
      context.defaultAllDayReminderTime ??
      Temporal.PlainTime.from(DEFAULT_ALLDAY_REMINDER_TIME_STR);
    return resolveWallClockValidated(reminderDate, reminderTime, canonicalUserZone).toInstant();
  }

  throw new ReminderValidationError(
    'incompatible_reminder_kind',
    'Reminder kind is incompatible with the task date kind',
  );
}
