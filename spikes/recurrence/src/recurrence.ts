import { iterateCivilDates, parseRRule } from './rrule.ts';

export type RepeatFrom = 'due' | 'completion';

export interface RecurringTaskBase {
  readonly rrule: string;
  readonly repeatFrom: RepeatFrom;
  /** Original series anchor (DTSTART civil date), used for rule phase & day-31 no-drift. */
  readonly seriesStart: Temporal.PlainDate;
  /** Number of occurrences already consumed (completed, skipped, or omitted overdue) before the current occurrence. */
  readonly occurrenceCount: number;
}

export interface AllDayRecurringTask extends RecurringTaskBase {
  readonly dateKind: 'allday';
  readonly dueDate: Temporal.PlainDate;
  readonly dueTime?: null;
  readonly timeZone?: null;
}

export interface DateTimeRecurringTask extends RecurringTaskBase {
  readonly dateKind: 'datetime';
  readonly dueDate: Temporal.PlainDate;
  readonly dueTime: Temporal.PlainTime;
  /** `null` = floating (evaluated in `userTimeZone`); non-null = pinned IANA zone. */
  readonly timeZone: string | null;
}

export type RecurringTask = AllDayRecurringTask | DateTimeRecurringTask;

export interface CompletionContext {
  /** Exact instant of completion (fixed clock in tests). */
  readonly completedAt: Temporal.Instant;
  /** User's profile time zone (`users.time_zone`, IANA identifier). */
  readonly userTimeZone: string;
}

export interface NextOccurrenceActive {
  readonly status: 'next';
  readonly dateKind: 'allday' | 'datetime';
  readonly dueDate: Temporal.PlainDate;
  readonly dueTime: Temporal.PlainTime | null;
  readonly timeZone: string | null;
  /** Denormalized instant for pinned datetime tasks (`null` for floating or all-day, per DATA-MODEL.md). */
  readonly dueAt: Temporal.Instant | null;
  /** Resolved ZonedDateTime in the effective zone for datetime tasks (`null` for all-day). */
  readonly resolvedZdt: Temporal.ZonedDateTime | null;
  /** Updated `tasks.occurrence_count` (consumed occurrences prior to this newly active occurrence). */
  readonly occurrenceCount: number;
  /** Number of overdue/past scheduled occurrences skipped while jumping to a strictly future occurrence. */
  readonly skippedOverdueCount: number;
  /** Civil day delta from previous `dueDate` to new `dueDate` (for shifting subtask dates per SPEC §5.4). */
  readonly civilDayDelta: number;
}

export interface NextOccurrenceEnded {
  readonly status: 'ended';
  readonly reason: 'count' | 'until';
  /** Final total consumed occurrences including the completed one and any omitted overdue ones. */
  readonly occurrenceCount: number;
  readonly skippedOverdueCount: number;
}

export type NextOccurrenceResult = NextOccurrenceActive | NextOccurrenceEnded;

export type OccurrenceForReminder =
  | {
      readonly dateKind: 'allday';
      readonly dueDate: Temporal.PlainDate;
    }
  | {
      readonly dateKind: 'datetime';
      readonly dueDate: Temporal.PlainDate;
      readonly dueTime: Temporal.PlainTime;
      readonly timeZone: string | null;
    };

export type ReminderDefinition =
  | {
      readonly kind: 'offset';
      /** Minutes before the resolved occurrence instant (0 = at time). */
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

export const DEFAULT_ALLDAY_REMINDER_TIME_STR = '06:00';

/**
 * Resolves the effective IANA time zone for a task (pinned zone if set, else user's profile zone).
 */
export function resolveEffectiveZone(
  taskTimeZone: string | null | undefined,
  userTimeZone: string,
): string {
  return taskTimeZone ?? userTimeZone;
}

/**
 * Resolves a civil date + wall-clock time in an IANA time zone using SPEC §5.3 DST rules:
 * - Nonexistent local time (spring-forward gap): shifted forward (`disambiguation: 'compatible'`).
 * - Ambiguous local time (fall-back overlap): first instant (`disambiguation: 'compatible'`).
 */
export function resolveWallClock(
  date: Temporal.PlainDate,
  time: Temporal.PlainTime,
  timeZone: string,
): Temporal.ZonedDateTime {
  return Temporal.ZonedDateTime.from(
    {
      year: date.year,
      month: date.month,
      day: date.day,
      hour: time.hour,
      minute: time.minute,
      second: time.second,
      millisecond: time.millisecond,
      microsecond: time.microsecond,
      nanosecond: time.nanosecond,
      timeZone,
    },
    { disambiguation: 'compatible' },
  );
}

/**
 * Computes the next occurrence for a recurring task upon completion (or skip),
 * following BrinkeTask SPEC-MVP §5.3–5.4.
 */
export function nextOccurrence(
  task: RecurringTask,
  completion: CompletionContext,
): NextOccurrenceResult {
  if (!Number.isSafeInteger(task.occurrenceCount) || task.occurrenceCount < 0) {
    throw new RangeError(
      `occurrenceCount must be a non-negative integer, got ${task.occurrenceCount}`,
    );
  }

  const rule = parseRRule(task.rrule);
  const effectiveZone = resolveEffectiveZone(
    task.dateKind === 'datetime' ? task.timeZone : null,
    completion.userTimeZone,
  );

  // Completing/skipping the current occurrence always consumes 1 position.
  let consumed = task.occurrenceCount + 1;
  let skippedOverdueCount = 0;

  // If the completed occurrence was the last allowed by COUNT, the series ends immediately.
  if (rule.count !== undefined && consumed >= rule.count) {
    return {
      status: 'ended',
      reason: 'count',
      occurrenceCount: consumed,
      skippedOverdueCount: 0,
    };
  }

  const buildActiveResult = (nextDate: Temporal.PlainDate): NextOccurrenceActive => {
    const civilDayDelta = task.dueDate.until(nextDate, { largestUnit: 'day' }).days;
    if (task.dateKind === 'allday') {
      return {
        status: 'next',
        dateKind: 'allday',
        dueDate: nextDate,
        dueTime: null,
        timeZone: null,
        dueAt: null,
        resolvedZdt: null,
        occurrenceCount: consumed,
        skippedOverdueCount,
        civilDayDelta,
      };
    }

    const resolvedZdt = resolveWallClock(nextDate, task.dueTime, effectiveZone);
    return {
      status: 'next',
      dateKind: 'datetime',
      dueDate: nextDate,
      dueTime: task.dueTime,
      timeZone: task.timeZone,
      dueAt: task.timeZone !== null ? resolvedZdt.toInstant() : null,
      resolvedZdt,
      occurrenceCount: consumed,
      skippedOverdueCount,
      civilDayDelta,
    };
  };

  if (task.repeatFrom === 'completion') {
    const completionDate = completion.completedAt
      .toZonedDateTimeISO(effectiveZone)
      .toPlainDate();

    const gen = iterateCivilDates(rule, completionDate, { after: completionDate });
    const first = gen.next();
    if (first.done) {
      throw new Error('Unexpected empty recurrence sequence');
    }
    const nextDate = first.value;

    if (rule.until !== undefined && Temporal.PlainDate.compare(nextDate, rule.until) > 0) {
      return {
        status: 'ended',
        reason: 'until',
        occurrenceCount: consumed,
        skippedOverdueCount: 0,
      };
    }

    return buildActiveResult(nextDate);
  }

  // repeat_from = 'due': advance from the scheduled rule anchored at seriesStart,
  // skipping any overdue/non-future occurrences (each skipped position consumes COUNT).
  const userToday = completion.completedAt
    .toZonedDateTimeISO(completion.userTimeZone)
    .toPlainDate();

  for (const candidateDate of iterateCivilDates(rule, task.seriesStart, {
    after: task.dueDate,
  })) {
    if (rule.until !== undefined && Temporal.PlainDate.compare(candidateDate, rule.until) > 0) {
      return {
        status: 'ended',
        reason: 'until',
        occurrenceCount: consumed,
        skippedOverdueCount,
      };
    }

    if (rule.count !== undefined && consumed >= rule.count) {
      return {
        status: 'ended',
        reason: 'count',
        occurrenceCount: consumed,
        skippedOverdueCount,
      };
    }

    const isStrictlyFuture =
      task.dateKind === 'allday'
        ? Temporal.PlainDate.compare(candidateDate, userToday) > 0
        : Temporal.Instant.compare(
            resolveWallClock(candidateDate, task.dueTime, effectiveZone).toInstant(),
            completion.completedAt,
          ) > 0;

    if (isStrictlyFuture) {
      return buildActiveResult(candidateDate);
    }

    // Overdue (or same-day for all-day / <= now for timed) occurrence is omitted and consumes COUNT.
    consumed += 1;
    skippedOverdueCount += 1;

    if (rule.count !== undefined && consumed >= rule.count) {
      return {
        status: 'ended',
        reason: 'count',
        occurrenceCount: consumed,
        skippedOverdueCount,
      };
    }
  }

  throw new Error('Unexpected termination of recurrence generator');
}

/**
 * Computes the concrete `fire_at` instant for a reminder attached to an occurrence,
 * following BrinkeTask SPEC-MVP §5.5 and DATA-MODEL.md.
 */
export function computeReminderFireAt(
  occurrence: OccurrenceForReminder,
  reminder: ReminderDefinition,
  context: ReminderContext,
): Temporal.Instant {
  if (occurrence.dateKind === 'datetime') {
    if (reminder.kind !== 'offset') {
      throw new TypeError('Datetime occurrences require an offset reminder');
    }
    if (!Number.isSafeInteger(reminder.offsetMinutes) || reminder.offsetMinutes < 0) {
      throw new RangeError(
        `offsetMinutes must be a non-negative integer, got ${reminder.offsetMinutes}`,
      );
    }
    const effectiveZone = resolveEffectiveZone(occurrence.timeZone, context.userTimeZone);
    const resolved = resolveWallClock(occurrence.dueDate, occurrence.dueTime, effectiveZone);
    return resolved.toInstant().subtract({ minutes: reminder.offsetMinutes });
  }

  if (reminder.kind !== 'allday') {
    throw new TypeError('All-day occurrences require an allday reminder');
  }
  if (!Number.isSafeInteger(reminder.daysBefore) || reminder.daysBefore < 0) {
    throw new RangeError(
      `daysBefore must be a non-negative integer, got ${reminder.daysBefore}`,
    );
  }
  const reminderDate = occurrence.dueDate.subtract({ days: reminder.daysBefore });
  const reminderTime =
    reminder.atTime ??
    context.defaultAllDayReminderTime ??
    Temporal.PlainTime.from(DEFAULT_ALLDAY_REMINDER_TIME_STR);
  return resolveWallClock(reminderDate, reminderTime, context.userTimeZone).toInstant();
}
