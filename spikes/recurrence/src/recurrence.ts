import {
  DEFAULT_HORIZON_YEARS,
  iterateCivilDates,
  parseRRule,
  RecurrenceExhaustedError,
  RecurrenceValidationError,
  validateHorizonYears,
  type ParsedRRule,
  type RRulePartKey,
} from './rrule.ts';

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
  readonly reason: 'count' | 'until' | 'exhausted';
  /** Final total consumed occurrences including the completed one and any omitted overdue ones. */
  readonly occurrenceCount: number;
  readonly skippedOverdueCount: number;
}

export interface NextOccurrenceOptions {
  /** Override calendar horizon cap in years (`1..MAX_HORIZON_YEARS`, defaults to `DEFAULT_HORIZON_YEARS` = 200). */
  readonly horizonYears?: number;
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
      /**
       * Minutes before the occurrence (0 = at time).
       * Split into `days = Math.floor(offsetMinutes / 1440)` subtracted as calendar days
       * on the zoned wall-clock (DST-compatible disambiguation) and `rest = offsetMinutes % 1440`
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

export const DEFAULT_ALLDAY_REMINDER_TIME_STR = '06:00';
const MINUTES_PER_DAY = 1440;

/**
 * Matches named IANA time zone identifiers (e.g. `Europe/Madrid`, `America/New_York`,
 * `UTC`) and rejects fixed numeric offsets (`+01:00`, `-05:00`), ISO datetime strings
 * with bracketed annotations, and whitespace.
 */
const IANA_TIME_ZONE_RE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/**
 * Matches fixed-offset aliases like `Etc/GMT+5`, `Etc/GMT-2`, `Etc/GMT+0`, `GMT+0`.
 * Rejected so users pick real regional IANA time zones (or `UTC`).
 */
const FIXED_OFFSET_ALIAS_RE = /^(?:Etc\/)?GMT[+-]\d+$/i;

const COMPLETION_MODE_ALLOWED_PARTS: ReadonlySet<RRulePartKey> = new Set<RRulePartKey>([
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
]);

/**
 * Validates that `timeZone` is a recognized regional IANA time zone (or `UTC`),
 * rejecting fixed-offset identifiers (`+01:00`, `-05:00`, `Z`, `Etc/GMT±N`) and
 * unknown names.
 *
 * Returns the case-normalized Temporal `timeZoneId` (e.g. `"europe/madrid"` →
 * `"Europe/Madrid"`, `"utc"` → `"UTC"`). Does NOT resolve IANA links (`"US/Eastern"`
 * stays `"US/Eastern"`); link → primary-id resolution and mapping UTC aliases
 * (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`) to `UTC` is deferred to the
 * `packages/core` port.
 */
export function validateIanaTimeZone(timeZone: string): string {
  if (
    timeZone.length === 0 ||
    timeZone === 'Z' ||
    timeZone === 'z' ||
    !IANA_TIME_ZONE_RE.test(timeZone) ||
    FIXED_OFFSET_ALIAS_RE.test(timeZone)
  ) {
    throw new RecurrenceValidationError(
      `Time zone must be a regional IANA identifier or "UTC" (fixed offsets and Etc/GMT±N aliases are not allowed), got "${timeZone}"`,
    );
  }

  let canonicalId: string;
  try {
    const resolved = Temporal.Instant.fromEpochNanoseconds(0n).toZonedDateTimeISO(timeZone);
    canonicalId = resolved.timeZoneId;
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RecurrenceValidationError(`Unknown IANA time zone: "${timeZone}"`);
    }
    throw err;
  }

  if (
    canonicalId.startsWith('+') ||
    canonicalId.startsWith('-') ||
    FIXED_OFFSET_ALIAS_RE.test(canonicalId)
  ) {
    throw new RecurrenceValidationError(
      `Fixed-offset time zone is not allowed, got "${timeZone}"`,
    );
  }

  return canonicalId;
}

/**
 * Validates that a parsed RRULE is compatible with `repeatFrom`.
 *
 * `repeat_from=completion` allows ONLY `FREQ`, `INTERVAL`, `COUNT`, and `UNTIL`
 * (rejecting `WKST`, `RSCALE`, `SKIP`, `BYDAY`, `BYMONTHDAY`, and `BYMONTH`,
 * even when given default values like `WKST=MO` or `RSCALE=GREGORIAN;SKIP=OMIT`).
 */
export function validateRepeatFromRule(rule: ParsedRRule, repeatFrom: RepeatFrom): void {
  if (repeatFrom !== 'completion') {
    return;
  }

  const disallowed = new Set<string>();
  for (const key of rule.presentParts) {
    if (!COMPLETION_MODE_ALLOWED_PARTS.has(key)) {
      disallowed.add(key);
    }
  }
  if (rule.rscale !== undefined) disallowed.add('RSCALE');
  if (rule.skip !== 'OMIT') disallowed.add('SKIP');
  if (rule.wkst !== 'MO') disallowed.add('WKST');
  if (rule.byDay !== undefined) disallowed.add('BYDAY');
  if (rule.byMonthDay !== undefined) disallowed.add('BYMONTHDAY');
  if (rule.byMonth !== undefined) disallowed.add('BYMONTH');

  if (disallowed.size > 0) {
    throw new RecurrenceValidationError(
      `repeat_from=completion only allows FREQ, INTERVAL, COUNT, and UNTIL; disallowed part(s): ${[...disallowed].join(', ')}`,
    );
  }
}

/**
 * Resolves the effective case-normalized IANA time zone for a task (pinned zone if set,
 * else user's profile zone). Validates both zones as regional IANA identifiers (or `UTC`);
 * does not resolve IANA links (deferred to the `packages/core` port).
 */
export function resolveEffectiveZone(
  taskTimeZone: string | null | undefined,
  userTimeZone: string,
): string {
  const canonicalUserZone = validateIanaTimeZone(userTimeZone);
  if (taskTimeZone !== null && taskTimeZone !== undefined) {
    return validateIanaTimeZone(taskTimeZone);
  }
  return canonicalUserZone;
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
  const canonicalZone = validateIanaTimeZone(timeZone);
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
      timeZone: canonicalZone,
    },
    { disambiguation: 'compatible' },
  );
}

function addPlainInterval(date: Temporal.PlainDate, rule: ParsedRRule): Temporal.PlainDate {
  switch (rule.freq) {
    case 'DAILY':
      return date.add({ days: rule.interval });
    case 'WEEKLY':
      return date.add({ weeks: rule.interval });
    case 'MONTHLY':
      return date.add({ months: rule.interval });
    case 'YEARLY':
      return date.add({ years: rule.interval });
  }
}

/**
 * Computes the next occurrence for a recurring task upon completion (or skip),
 * following BrinkeTask SPEC-MVP §5.3–5.4 and P0-S1 review decisions.
 */
export function nextOccurrence(
  task: RecurringTask,
  completion: CompletionContext,
  options: NextOccurrenceOptions = {},
): NextOccurrenceResult {
  if (!Number.isSafeInteger(task.occurrenceCount) || task.occurrenceCount < 0) {
    throw new RangeError(
      `occurrenceCount must be a non-negative integer, got ${task.occurrenceCount}`,
    );
  }

  const horizonYears = validateHorizonYears(options.horizonYears ?? DEFAULT_HORIZON_YEARS);
  const rule = parseRRule(task.rrule, { mode: 'stored' });
  validateRepeatFromRule(rule, task.repeatFrom);

  const canonicalUserZone = validateIanaTimeZone(completion.userTimeZone);
  const canonicalTaskZone =
    task.dateKind === 'datetime' && task.timeZone !== null
      ? validateIanaTimeZone(task.timeZone)
      : null;
  const effectiveZone = canonicalTaskZone ?? canonicalUserZone;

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
      timeZone: canonicalTaskZone,
      dueAt: canonicalTaskZone !== null ? resolvedZdt.toInstant() : null,
      resolvedZdt,
      occurrenceCount: consumed,
      skippedOverdueCount,
      civilDayDelta,
    };
  };

  if (task.repeatFrom === 'completion') {
    // Civil day of completion is always taken in the user's profile zone (SPEC §5.3),
    // even for pinned tasks; the resulting civil date then gets the task's wall-clock
    // time in its effective zone. Month/year arithmetic uses Temporal `constrain`
    // (e.g. Jan 31 + 1 month -> Feb 28), independent of RFC 7529 SKIP.
    const completionDate = completion.completedAt
      .toZonedDateTimeISO(canonicalUserZone)
      .toPlainDate();

    const nextDate = addPlainInterval(completionDate, rule);

    if (rule.until !== undefined && Temporal.PlainDate.compare(nextDate, rule.until) > 0) {
      return {
        status: 'ended',
        reason: 'until',
        occurrenceCount: consumed,
        skippedOverdueCount: 0,
      };
    }

    const horizonEnd = completionDate.add({ years: horizonYears });
    if (Temporal.PlainDate.compare(nextDate, horizonEnd) > 0) {
      return {
        status: 'ended',
        reason: rule.count !== undefined ? 'count' : 'exhausted',
        occurrenceCount: consumed,
        skippedOverdueCount: 0,
      };
    }

    return buildActiveResult(nextDate);
  }

  // repeat_from = 'due': advance from the scheduled rule anchored at seriesStart,
  // skipping any overdue/non-future occurrences (each skipped position consumes COUNT).
  const userToday = completion.completedAt
    .toZonedDateTimeISO(canonicalUserZone)
    .toPlainDate();

  try {
    for (const candidateDate of iterateCivilDates(rule, task.seriesStart, {
      after: task.dueDate,
      ...(rule.until !== undefined ? { until: rule.until } : {}),
      horizonYears,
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
  } catch (err) {
    if (err instanceof RecurrenceExhaustedError) {
      // On complete/skip, horizon exhaustion ends the series cleanly instead of throwing
      // so an existing task can never become permanently uncompletable.
      return {
        status: 'ended',
        reason: rule.count !== undefined ? 'count' : 'exhausted',
        occurrenceCount: consumed,
        skippedOverdueCount,
      };
    }
    throw err;
  }

  // Generator terminated cleanly when bounded by UNTIL (e.g. a final period with no matching date).
  if (rule.until !== undefined) {
    return {
      status: 'ended',
      reason: 'until',
      occurrenceCount: consumed,
      skippedOverdueCount,
    };
  }
  if (rule.count !== undefined) {
    return {
      status: 'ended',
      reason: 'count',
      occurrenceCount: consumed,
      skippedOverdueCount,
    };
  }

  return {
    status: 'ended',
    reason: 'exhausted',
    occurrenceCount: consumed,
    skippedOverdueCount,
  };
}

/**
 * Computes the concrete `fire_at` instant for a reminder attached to an occurrence,
 * following BrinkeTask SPEC-MVP §5.5, DATA-MODEL.md, and P0-S1 review decisions.
 */
export function computeReminderFireAt(
  occurrence: OccurrenceForReminder,
  reminder: ReminderDefinition,
  context: ReminderContext,
): Temporal.Instant {
  const canonicalUserZone = validateIanaTimeZone(context.userTimeZone);

  if (occurrence.dateKind === 'datetime') {
    if (reminder.kind !== 'offset') {
      throw new TypeError('Datetime occurrences require an offset reminder');
    }
    if (!Number.isSafeInteger(reminder.offsetMinutes) || reminder.offsetMinutes < 0) {
      throw new RangeError(
        `offsetMinutes must be a non-negative integer, got ${reminder.offsetMinutes}`,
      );
    }
    const effectiveZone = resolveEffectiveZone(occurrence.timeZone, canonicalUserZone);

    // Timed reminders "N days before" build the day-shifted target directly from
    // civil parts (so a DST-gap shift on dueDate does not carry into the earlier day),
    // resolve it with compatible DST disambiguation, then subtract remaining minutes
    // as exact elapsed time.
    const days = Math.floor(reminder.offsetMinutes / MINUTES_PER_DAY);
    const rest = reminder.offsetMinutes % MINUTES_PER_DAY;
    const targetDate = days > 0 ? occurrence.dueDate.subtract({ days }) : occurrence.dueDate;
    const targetZdt = resolveWallClock(targetDate, occurrence.dueTime, effectiveZone);
    return rest > 0 ? targetZdt.toInstant().subtract({ minutes: rest }) : targetZdt.toInstant();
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
  return resolveWallClock(reminderDate, reminderTime, canonicalUserZone).toInstant();
}
