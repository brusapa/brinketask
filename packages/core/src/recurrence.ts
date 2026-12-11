import { RecurrenceExhaustedError, RecurrenceValidationError } from './errors.js';
import {
  DEFAULT_HORIZON_YEARS,
  iterateCivilDates,
  parseRRule,
  validateHorizonYears,
  WEEKDAY_TO_ISO,
  type IsoWeekday,
  type ParsedRRule,
  type RRulePartKey,
} from './rrule.js';
import { resolveWallClockValidated } from './temporal.js';
import { validateIanaTimeZone } from './time-zone.js';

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
  /** Exact instant of completion (explicit clock, no hidden Temporal.Now). */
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

const COMPLETION_MODE_ALLOWED_PARTS: ReadonlySet<RRulePartKey> = new Set<RRulePartKey>([
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
]);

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
      'invalid_rrule_for_completion_mode',
    );
  }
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

function minPlainDate(a: Temporal.PlainDate, b: Temporal.PlainDate): Temporal.PlainDate {
  return Temporal.PlainDate.compare(a, b) <= 0 ? a : b;
}

interface FastSkipResult {
  readonly skipped: number;
  readonly newAfter: Temporal.PlainDate;
}

/**
 * Counts occurrences matching `rule` (anchored at `anchor`) that lie strictly after `afterDate`,
 * on or after `anchor`, strictly before `skipBeforeExclusive`, and within `until` and `horizonEnd`,
 * using O(1) civil arithmetic for DAILY and WEEKLY rules.
 */
function fastSkipCivilDatesBefore(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  afterDate: Temporal.PlainDate,
  skipBeforeExclusive: Temporal.PlainDate,
  until: Temporal.PlainDate | undefined,
  horizonEnd: Temporal.PlainDate,
): FastSkipResult {
  if (rule.freq !== 'DAILY' && rule.freq !== 'WEEKLY') {
    return { skipped: 0, newAfter: afterDate };
  }

  let maxSkipDate = minPlainDate(skipBeforeExclusive.subtract({ days: 1 }), horizonEnd);
  if (until !== undefined) {
    maxSkipDate = minPlainDate(maxSkipDate, until);
  }

  if (
    Temporal.PlainDate.compare(maxSkipDate, anchor) < 0 ||
    Temporal.PlainDate.compare(maxSkipDate, afterDate) <= 0
  ) {
    return { skipped: 0, newAfter: afterDate };
  }

  const interval = rule.interval;

  if (rule.freq === 'DAILY') {
    const firstPeriod =
      Temporal.PlainDate.compare(afterDate, anchor) < 0
        ? 0
        : Math.floor(anchor.until(afterDate, { largestUnit: 'day' }).days / interval) + 1;
    const maxDays = anchor.until(maxSkipDate, { largestUnit: 'day' }).days;
    const lastPeriod = Math.floor(maxDays / interval);

    if (lastPeriod < firstPeriod) {
      return { skipped: 0, newAfter: afterDate };
    }
    return {
      skipped: lastPeriod - firstPeriod + 1,
      newAfter: anchor.add({ days: lastPeriod * interval }),
    };
  }

  // WEEKLY:
  const wkstIso = WEEKDAY_TO_ISO[rule.wkst];
  const anchorOffsetFromWkst = (anchor.dayOfWeek - wkstIso + 7) % 7;
  const baseWeekStart = anchor.subtract({ days: anchorOffsetFromWkst });

  const targetIsos: IsoWeekday[] =
    rule.byDay && rule.byDay.length > 0
      ? rule.byDay.map((d) => WEEKDAY_TO_ISO[d.weekday])
      : [anchor.dayOfWeek as IsoWeekday];
  const sortedDayOffsets = [...new Set(targetIsos.map((iso) => (iso - wkstIso + 7) % 7))].sort(
    (a, b) => a - b,
  );

  const afterOffset = baseWeekStart.until(afterDate, { largestUnit: 'day' }).days;
  const minDayOffset = Math.max(anchorOffsetFromWkst, afterOffset + 1);
  const maxDayOffset = baseWeekStart.until(maxSkipDate, { largestUnit: 'day' }).days;

  if (maxDayOffset < minDayOffset) {
    return { skipped: 0, newAfter: afterDate };
  }

  const periodDays = interval * 7;
  const firstPeriod = Math.floor(minDayOffset / periodDays);
  const lastPeriod = Math.floor(maxDayOffset / periodDays);

  let skipped = 0;
  let lastSkippedOffset = -1;

  if (firstPeriod === lastPeriod) {
    const base = firstPeriod * periodDays;
    for (const offset of sortedDayOffsets) {
      const total = base + offset;
      if (total >= minDayOffset && total <= maxDayOffset) {
        skipped += 1;
        lastSkippedOffset = total;
      }
    }
  } else {
    const firstBase = firstPeriod * periodDays;
    for (const offset of sortedDayOffsets) {
      const total = firstBase + offset;
      if (total >= minDayOffset) {
        skipped += 1;
        lastSkippedOffset = total;
      }
    }

    const fullMiddlePeriods = lastPeriod - firstPeriod - 1;
    if (fullMiddlePeriods > 0) {
      skipped += fullMiddlePeriods * sortedDayOffsets.length;
      const lastMiddleBase = (lastPeriod - 1) * periodDays;
      const lastOffset = sortedDayOffsets[sortedDayOffsets.length - 1];
      if (lastOffset !== undefined) {
        lastSkippedOffset = lastMiddleBase + lastOffset;
      }
    }

    const lastBase = lastPeriod * periodDays;
    for (const offset of sortedDayOffsets) {
      const total = lastBase + offset;
      if (total <= maxDayOffset) {
        skipped += 1;
        lastSkippedOffset = total;
      }
    }
  }

  if (skipped === 0 || lastSkippedOffset < 0) {
    return { skipped: 0, newAfter: afterDate };
  }

  return {
    skipped,
    newAfter: baseWeekStart.add({ days: lastSkippedOffset }),
  };
}

/**
 * Computes the next occurrence for a recurring task upon completion (or skip),
 * following BrinkeTask SPEC-MVP §5.3–5.4 and DECISIONS.md ("Recurrence engine").
 *
 * Uses lenient stored-rule parsing (`mode: 'stored'`) so completing or skipping a
 * stored task never throws because of strict create/update-only limits; horizon
 * exhaustion ends the series cleanly instead.
 */
export function nextOccurrence(
  task: RecurringTask,
  completion: CompletionContext,
  options: NextOccurrenceOptions = {},
): NextOccurrenceResult {
  if (!Number.isSafeInteger(task.occurrenceCount) || task.occurrenceCount < 0) {
    throw new RecurrenceValidationError(
      `occurrenceCount must be a non-negative integer, got ${task.occurrenceCount}`,
      'invalid_occurrence_count',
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

    const resolvedZdt = resolveWallClockValidated(nextDate, task.dueTime, effectiveZone);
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
  // For timed tasks, civil dates strictly before (cutoffDate - 1 day) in effectiveZone
  // are guaranteed strictly before completedAt (even across DST or 24 h dateline jumps),
  // so instant resolution is reserved for dates near the cutoff.
  const userToday = completion.completedAt.toZonedDateTimeISO(canonicalUserZone).toPlainDate();
  const safeCivilCutoff =
    task.dateKind === 'datetime'
      ? completion.completedAt
          .toZonedDateTimeISO(effectiveZone)
          .toPlainDate()
          .subtract({ days: 1 })
      : userToday.add({ days: 1 });
  const horizonEnd = task.seriesStart.add({ years: horizonYears });

  const fastSkip = fastSkipCivilDatesBefore(
    rule,
    task.seriesStart,
    task.dueDate,
    safeCivilCutoff,
    rule.until,
    horizonEnd,
  );
  if (fastSkip.skipped > 0) {
    if (rule.count !== undefined && consumed + fastSkip.skipped >= rule.count) {
      const remaining = rule.count - consumed;
      consumed += remaining;
      skippedOverdueCount += remaining;
      return {
        status: 'ended',
        reason: 'count',
        occurrenceCount: consumed,
        skippedOverdueCount,
      };
    }
    consumed += fastSkip.skipped;
    skippedOverdueCount += fastSkip.skipped;
  }

  try {
    for (const candidateDate of iterateCivilDates(rule, task.seriesStart, {
      after: fastSkip.newAfter,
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
          : Temporal.PlainDate.compare(candidateDate, safeCivilCutoff) >= 0 &&
            Temporal.Instant.compare(
              resolveWallClockValidated(candidateDate, task.dueTime, effectiveZone).toInstant(),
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
