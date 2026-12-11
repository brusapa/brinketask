import { describe, expect, it } from 'vitest';
import { Temporal as PolyfillTemporal } from 'temporal-polyfill/implementation';
import { Temporal as JsTemporalPolyfill } from '@js-temporal/polyfill';
import { classifyExistingTemporal, temporalSource } from '../src/ensure-temporal.ts';
import {
  assertHasOccurrence,
  buildEditorRRule,
  computeReminderFireAt,
  nextOccurrence,
  parseRRule,
  RecurrenceExhaustedError,
  RecurrenceValidationError,
  resolveEffectiveZone,
  resolveWallClock,
  RRuleParseError,
  validateIanaTimeZone,
  type AllDayRecurringTask,
  type DateTimeRecurringTask,
  type NextOccurrenceActive,
  type RecurringTask,
} from '../src/index.ts';

const pd = (s: string) => Temporal.PlainDate.from(s);
const pt = (s: string) => Temporal.PlainTime.from(s);
const inst = (s: string) => Temporal.Instant.from(s);

/**
 * Helper to step a recurring all-day task through N on-time completions
 * using a fixed clock (10:00 in userTimeZone on each due date).
 */
function stepAllDaySeries(
  rrule: string,
  seriesStart: string,
  steps: number,
  userTimeZone = 'Europe/Madrid',
): string[] {
  const dates: string[] = [seriesStart];
  let current = pd(seriesStart);
  let occurrenceCount = 0;

  for (let i = 0; i < steps; i++) {
    const completedAt = resolveWallClock(current, pt('10:00'), userTimeZone).toInstant();
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: current,
        rrule,
        repeatFrom: 'due',
        seriesStart: pd(seriesStart),
        occurrenceCount,
      },
      { completedAt, userTimeZone },
    );
    if (res.status === 'ended') {
      break;
    }
    dates.push(res.dueDate.toString());
    current = res.dueDate;
    occurrenceCount = res.occurrenceCount;
  }
  return dates;
}

describe('recurrence patterns (table-driven)', () => {
  const patternCases: ReadonlyArray<{
    readonly name: string;
    readonly rrule: string;
    readonly seriesStart: string;
    readonly steps: number;
    readonly expected: readonly string[];
  }> = [
    {
      name: 'daily interval 1',
      rrule: 'FREQ=DAILY',
      seriesStart: '2026-01-30',
      steps: 3,
      expected: ['2026-01-30', '2026-01-31', '2026-02-01', '2026-02-02'],
    },
    {
      name: 'daily interval 3',
      rrule: 'FREQ=DAILY;INTERVAL=3',
      seriesStart: '2026-01-01',
      steps: 4,
      expected: ['2026-01-01', '2026-01-04', '2026-01-07', '2026-01-10', '2026-01-13'],
    },
    {
      name: 'weekly implicit weekday',
      rrule: 'FREQ=WEEKLY',
      seriesStart: '2026-01-05', // Monday
      steps: 3,
      expected: ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26'],
    },
    {
      name: 'weekly specific weekdays (MO,WE,FR)',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
      seriesStart: '2026-01-05', // Monday
      steps: 5,
      expected: [
        '2026-01-05',
        '2026-01-07',
        '2026-01-09',
        '2026-01-12',
        '2026-01-14',
        '2026-01-16',
      ],
    },
    {
      name: 'weekly weekdays preset (MO-FR) crosses weekend',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
      seriesStart: '2026-01-08', // Thursday
      steps: 3,
      expected: ['2026-01-08', '2026-01-09', '2026-01-12', '2026-01-13'],
    },
    {
      name: 'weekly interval 2 with specific weekdays (WKST=MO)',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
      seriesStart: '2026-01-07', // Wednesday -> Fri Jan 9, then Mon Jan 19, Fri Jan 23
      steps: 4,
      expected: ['2026-01-07', '2026-01-09', '2026-01-19', '2026-01-23', '2026-02-02'],
    },
    {
      name: 'weekly interval 2 respects WKST=SU vs WKST=MO',
      rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,MO;WKST=SU',
      seriesStart: '2026-01-11', // Sunday
      steps: 4,
      expected: ['2026-01-11', '2026-01-12', '2026-01-25', '2026-01-26', '2026-02-08'],
    },
    {
      name: 'monthly by day N (15th) with interval 2',
      rrule: 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=15',
      seriesStart: '2026-01-15',
      steps: 3,
      expected: ['2026-01-15', '2026-03-15', '2026-05-15', '2026-07-15'],
    },
    {
      name: 'monthly last day (BYMONTHDAY=-1)',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
      seriesStart: '2026-01-31',
      steps: 4,
      expected: ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'],
    },
    {
      name: 'monthly 1st Monday (BYDAY=1MO)',
      rrule: 'FREQ=MONTHLY;BYDAY=1MO',
      seriesStart: '2026-01-05',
      steps: 3,
      expected: ['2026-01-05', '2026-02-02', '2026-03-02', '2026-04-06'],
    },
    {
      name: 'monthly 3rd Wednesday with interval 2 (BYDAY=3WE)',
      rrule: 'FREQ=MONTHLY;INTERVAL=2;BYDAY=3WE',
      seriesStart: '2026-01-21',
      steps: 3,
      expected: ['2026-01-21', '2026-03-18', '2026-05-20', '2026-07-15'],
    },
    {
      name: 'monthly last Friday (BYDAY=-1FR)',
      rrule: 'FREQ=MONTHLY;BYDAY=-1FR',
      seriesStart: '2026-01-30',
      steps: 4,
      expected: ['2026-01-30', '2026-02-27', '2026-03-27', '2026-04-24', '2026-05-29'],
    },
    {
      name: 'monthly second-to-last Monday (BYDAY=-2MO)',
      rrule: 'FREQ=MONTHLY;BYDAY=-2MO',
      seriesStart: '2026-01-19',
      steps: 3,
      expected: ['2026-01-19', '2026-02-16', '2026-03-23', '2026-04-20'],
    },
    {
      name: 'monthly 5th Friday skips months with only 4 Fridays',
      rrule: 'FREQ=MONTHLY;BYDAY=5FR',
      seriesStart: '2026-01-30',
      steps: 3,
      expected: ['2026-01-30', '2026-05-29', '2026-07-31', '2026-10-30'],
    },
    {
      name: 'yearly with interval 2',
      rrule: 'FREQ=YEARLY;INTERVAL=2',
      seriesStart: '2026-06-15',
      steps: 3,
      expected: ['2026-06-15', '2028-06-15', '2030-06-15', '2032-06-15'],
    },
    {
      name: 'yearly Nth weekday (4th Thursday of November)',
      rrule: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH',
      seriesStart: '2026-11-26',
      steps: 3,
      expected: ['2026-11-26', '2027-11-25', '2028-11-23', '2029-11-22'],
    },
    {
      name: 'yearly last Sunday of March (EU DST transition)',
      rrule: 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      seriesStart: '2026-03-29',
      steps: 3,
      expected: ['2026-03-29', '2027-03-28', '2028-03-26', '2029-03-25'],
    },
    {
      name: 'yearly BYMONTHDAY=1 without BYMONTH expands across all 12 months (RFC 5545)',
      rrule: 'FREQ=YEARLY;BYMONTHDAY=1',
      seriesStart: '2026-01-01',
      steps: 4,
      expected: ['2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01', '2026-05-01'],
    },
    {
      name: 'yearly INTERVAL=2 with BYMONTHDAY=15 without BYMONTH expands all 12 months of every 2nd year',
      rrule: 'FREQ=YEARLY;INTERVAL=2;BYMONTHDAY=15',
      seriesStart: '2026-11-15',
      steps: 3,
      expected: ['2026-11-15', '2026-12-15', '2028-01-15', '2028-02-15'],
    },
  ];

  it.each(patternCases)('$name', ({ rrule, seriesStart, steps, expected }) => {
    expect(stepAllDaySeries(rrule, seriesStart, steps)).toEqual(expected);
  });
});

describe('Day 29-31 clamping (RFC 7529 SKIP=BACKWARD) vs RFC 5545 SKIP=OMIT', () => {
  const skipBackwardCases: ReadonlyArray<{
    readonly name: string;
    readonly rrule: string;
    readonly seriesStart: string;
    readonly steps: number;
    readonly expected: readonly string[];
  }> = [
    {
      name: 'non-leap year 2026 explicit BYMONTHDAY=31 with SKIP=BACKWARD',
      rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 31 }),
      seriesStart: '2026-01-31',
      steps: 5,
      expected: [
        '2026-01-31',
        '2026-02-28',
        '2026-03-31',
        '2026-04-30',
        '2026-05-31',
        '2026-06-30',
      ],
    },
    {
      name: 'non-leap year 2026 implicit monthly preset (unconditional SKIP=BACKWARD) anchored on Jan 31 -> Feb 28 (no drift)',
      rrule: buildEditorRRule({ preset: 'monthly' }),
      seriesStart: '2026-01-31',
      steps: 4,
      expected: ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'],
    },
    {
      name: 'implicit yearly preset (unconditional SKIP=BACKWARD) anchored on Feb 29 2028 -> Feb 28 2029 -> Feb 29 2032',
      rrule: buildEditorRRule({ preset: 'yearly' }),
      seriesStart: '2028-02-29',
      steps: 4,
      expected: ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'],
    },
    {
      name: 'leap year 2024 explicit BYMONTHDAY=31 with SKIP=BACKWARD -> Feb 29 -> Mar 31',
      rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 31 }),
      seriesStart: '2024-01-31',
      steps: 4,
      expected: ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31'],
    },
    {
      name: 'day 30 rule in non-leap year 2026 with SKIP=BACKWARD -> Feb 28 -> Mar 30',
      rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 30 }),
      seriesStart: '2026-01-30',
      steps: 3,
      expected: ['2026-01-30', '2026-02-28', '2026-03-30', '2026-04-30'],
    },
    {
      name: 'day 30 rule in leap year 2024 with SKIP=BACKWARD -> Feb 29 -> Mar 30',
      rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 30 }),
      seriesStart: '2024-01-30',
      steps: 3,
      expected: ['2024-01-30', '2024-02-29', '2024-03-30', '2024-04-30'],
    },
    {
      name: 'day 29 rule in non-leap year 2026 with SKIP=BACKWARD -> Feb 28 -> Mar 29',
      rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 29 }),
      seriesStart: '2026-01-29',
      steps: 2,
      expected: ['2026-01-29', '2026-02-28', '2026-03-29'],
    },
    {
      name: 'yearly Feb 29 with SKIP=BACKWARD clamps to Feb 28 in non-leap years and returns to Feb 29 in 2028',
      rrule: buildEditorRRule({ preset: 'yearly_on_date', month: 2, day: 29 }),
      seriesStart: '2024-02-29',
      steps: 4,
      expected: ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'],
    },
    {
      name: 'multiple BYMONTHDAY=29,30,31 with SKIP=BACKWARD deduplicates in February',
      rrule: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=29,30,31',
      seriesStart: '2026-01-31',
      steps: 4,
      expected: ['2026-01-31', '2026-02-28', '2026-03-29', '2026-03-30', '2026-03-31'],
    },
  ];

  it.each(skipBackwardCases)('SKIP=BACKWARD: $name', ({ rrule, seriesStart, steps, expected }) => {
    expect(stepAllDaySeries(rrule, seriesStart, steps)).toEqual(expected);
  });

  const skipOmitCases: ReadonlyArray<{
    readonly name: string;
    readonly rrule: string;
    readonly seriesStart: string;
    readonly steps: number;
    readonly expected: readonly string[];
  }> = [
    {
      name: 'FREQ=MONTHLY;BYMONTHDAY=31 without SKIP=BACKWARD omits Feb and Apr (RFC 5545)',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=31',
      seriesStart: '2026-01-31',
      steps: 3,
      expected: ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31'],
    },
    {
      name: 'explicit RSCALE=GREGORIAN;SKIP=OMIT omits missing days',
      rrule: 'RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY;BYMONTHDAY=31',
      seriesStart: '2026-01-31',
      steps: 3,
      expected: ['2026-01-31', '2026-03-31', '2026-05-31', '2026-07-31'],
    },
    {
      name: 'implicit FREQ=MONTHLY anchored on Jan 31 without SKIP=BACKWARD omits Feb and Apr',
      rrule: 'FREQ=MONTHLY',
      seriesStart: '2026-01-31',
      steps: 2,
      expected: ['2026-01-31', '2026-03-31', '2026-05-31'],
    },
    {
      name: 'yearly Feb 29 without SKIP=BACKWARD skips non-leap years (2024 -> 2028)',
      rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
      seriesStart: '2024-02-29',
      steps: 2,
      expected: ['2024-02-29', '2028-02-29', '2032-02-29'],
    },
  ];

  it.each(skipOmitCases)('RFC 5545 OMIT: $name', ({ rrule, seriesStart, steps, expected }) => {
    expect(stepAllDaySeries(rrule, seriesStart, steps)).toEqual(expected);
  });

  it('COUNT is not consumed by omitted/nonexistent dates under SKIP=OMIT or BYMONTHDAY=-1', () => {
    // Under SKIP=OMIT, Feb 31 and Apr 31 do not exist and must NOT consume COUNT.
    const dates = stepAllDaySeries('FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3', '2026-01-31', 5);
    expect(dates).toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);

    // Completing the 3rd real occurrence ends the series with occurrenceCount=3.
    const ended = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-05-31'),
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-31'),
        occurrenceCount: 2,
      },
      { completedAt: inst('2026-05-31T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(ended).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 3,
      skippedOverdueCount: 0,
    });

    // BYMONTHDAY=-1 with COUNT=3 produces Jan 31, Feb 28, Mar 31 cleanly.
    expect(stepAllDaySeries('FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3', '2026-01-31', 5)).toEqual([
      '2026-01-31',
      '2026-02-28',
      '2026-03-31',
    ]);
  });
});

describe('repeat_from=due with overdue occurrences, COUNT/UNTIL & edge regressions', () => {
  it('all-day overdue jumps to first date strictly > today and skipped positions consume COUNT', () => {
    const task: AllDayRecurringTask = {
      dateKind: 'allday',
      dueDate: pd('2026-01-01'),
      rrule: 'FREQ=DAILY;COUNT=5',
      repeatFrom: 'due',
      seriesStart: pd('2026-01-01'),
      occurrenceCount: 0,
    };

    // Fixed clock: 2026-01-03 14:00 Europe/Madrid (today = 2026-01-03)
    const res = nextOccurrence(task, {
      completedAt: inst('2026-01-03T13:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    });

    expect(res.status).toBe('next');
    const next = res as NextOccurrenceActive;
    // Jan 1 completed (1), Jan 2 skipped (2), Jan 3 skipped because not > today (3) -> Jan 4 is pos #4
    expect(next.dueDate.toString()).toBe('2026-01-04');
    expect(next.occurrenceCount).toBe(3);
    expect(next.skippedOverdueCount).toBe(2);
    expect(next.civilDayDelta).toBe(3);

    // Completing Jan 4 -> Jan 5 (pos #5)
    const res2 = nextOccurrence(
      { ...task, dueDate: next.dueDate, occurrenceCount: next.occurrenceCount },
      { completedAt: inst('2026-01-04T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(res2.status).toBe('next');
    expect((res2 as NextOccurrenceActive).dueDate.toString()).toBe('2026-01-05');
    expect((res2 as NextOccurrenceActive).occurrenceCount).toBe(4);

    // Completing Jan 5 -> series ends (5 of 5 consumed)
    const res3 = nextOccurrence(
      { ...task, dueDate: pd('2026-01-05'), occurrenceCount: 4 },
      { completedAt: inst('2026-01-05T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(res3).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 5,
      skippedOverdueCount: 0,
    });
  });

  it('all-day overdue jump that exhausts COUNT ends the series', () => {
    const task: AllDayRecurringTask = {
      dateKind: 'allday',
      dueDate: pd('2026-01-01'),
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
      seriesStart: pd('2026-01-01'),
      occurrenceCount: 0,
    };

    const res = nextOccurrence(task, {
      completedAt: inst('2026-01-03T12:00:00Z'), // today = Jan 3 -> Jan 1 done, Jan 2 & Jan 3 skipped -> 3/3 consumed
      userTimeZone: 'Europe/Madrid',
    });

    expect(res).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 3,
      skippedOverdueCount: 2,
    });
  });

  const timedOverdueCases: ReadonlyArray<{
    readonly name: string;
    readonly dueTime: string;
    readonly nowIso: string;
    readonly expectedDueDate: string;
    readonly expectedCount: number;
    readonly expectedSkipped: number;
  }> = [
    {
      name: 'today 18:00 is still in future at 10:00 -> selects today 18:00',
      dueTime: '18:00',
      nowIso: '2026-01-03T09:00:00Z', // 10:00 Europe/Madrid
      expectedDueDate: '2026-01-03',
      expectedCount: 2, // Jan 1 completed + Jan 2 skipped
      expectedSkipped: 1,
    },
    {
      name: 'today 09:00 already passed at 10:00 -> jumps to tomorrow 09:00',
      dueTime: '09:00',
      nowIso: '2026-01-03T09:00:00Z', // 10:00 Europe/Madrid
      expectedDueDate: '2026-01-04',
      expectedCount: 3, // Jan 1 completed + Jan 2 & Jan 3 skipped
      expectedSkipped: 2,
    },
    {
      name: 'exact equality instant == now is NOT strictly future -> jumps to tomorrow',
      dueTime: '10:00',
      nowIso: '2026-01-03T09:00:00Z', // 10:00:00 Europe/Madrid
      expectedDueDate: '2026-01-04',
      expectedCount: 3,
      expectedSkipped: 2,
    },
  ];

  it.each(timedOverdueCases)(
    'timed overdue: $name',
    ({ dueTime, nowIso, expectedDueDate, expectedCount, expectedSkipped }) => {
      const task: DateTimeRecurringTask = {
        dateKind: 'datetime',
        dueDate: pd('2026-01-01'),
        dueTime: pt(dueTime),
        timeZone: null,
        rrule: 'FREQ=DAILY;COUNT=10',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      };
      const res = nextOccurrence(task, {
        completedAt: inst(nowIso),
        userTimeZone: 'Europe/Madrid',
      });
      expect(res.status).toBe('next');
      const next = res as NextOccurrenceActive;
      expect(next.dueDate.toString()).toBe(expectedDueDate);
      expect(next.dueTime?.toString()).toBe(pt(dueTime).toString());
      expect(next.occurrenceCount).toBe(expectedCount);
      expect(next.skippedOverdueCount).toBe(expectedSkipped);
    },
  );

  it('COUNT=1 ends immediately on first completion', () => {
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=DAILY;COUNT=1',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-01T08:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(res).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });
  });

  it('UNTIL is inclusive (civil date YYYYMMDD without Z) and completing the last occurrence ends series', () => {
    const baseTask: DateTimeRecurringTask = {
      dateKind: 'datetime',
      dueDate: pd('2026-03-02'),
      dueTime: pt('23:59'),
      timeZone: null,
      rrule: 'FREQ=DAILY;UNTIL=20260303',
      repeatFrom: 'due',
      seriesStart: pd('2026-03-01'),
      occurrenceCount: 1,
    };

    // Completing Mar 2 produces Mar 3 at 23:59 (UNTIL=20260303 is inclusive)
    const onMar2 = nextOccurrence(baseTask, {
      completedAt: inst('2026-03-02T20:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    });
    expect(onMar2.status).toBe('next');
    expect((onMar2 as NextOccurrenceActive).dueDate.toString()).toBe('2026-03-03');

    // Completing Mar 3 ends the series
    const onMar3 = nextOccurrence(
      { ...baseTask, dueDate: pd('2026-03-03'), occurrenceCount: 2 },
      { completedAt: inst('2026-03-03T20:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(onMar3).toEqual({
      status: 'ended',
      reason: 'until',
      occurrenceCount: 3,
      skippedOverdueCount: 0,
    });
  });

  it('UNTIL-bounded series ends cleanly when final period has no match (GPT-I1 regression)', () => {
    // Feb 2026 has no 5th Monday; INTERVAL=200 and stored INTERVAL=400 both jump past UNTIL=20260228.
    for (const rrule of [
      'FREQ=YEARLY;INTERVAL=200;BYMONTH=2;BYDAY=5MO;UNTIL=20260228',
      'FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;UNTIL=20260228',
    ]) {
      const res = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: pd('2026-02-01'),
          rrule,
          repeatFrom: 'due',
          seriesStart: pd('2026-02-01'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      );
      expect(res).toEqual({
        status: 'ended',
        reason: 'until',
        occurrenceCount: 1,
        skippedOverdueCount: 0,
      });
    }

    // Also monthly SKIP=OMIT ending in a short month with no day 31
    const shortMonthEnd = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-31'),
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=20260228',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-31'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-31T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(shortMonthEnd).toEqual({
      status: 'ended',
      reason: 'until',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });
  });

  it('on complete/skip, exhaustion ENDS the series (reason=count when COUNT is set, else exhausted) instead of throwing (GPT-1 + Claude-M2)', () => {
    // COUNT-bounded with no remaining match within horizon (in-bounds counterpart of GPT-1: Feb 2026 & Feb 2226 have no 5th Monday, 2426 > horizon)
    const countExhausted = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-02-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=200;BYMONTH=2;BYDAY=5MO;COUNT=2',
        repeatFrom: 'due',
        seriesStart: pd('2026-02-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(countExhausted).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    // COUNT-bounded unsatisfiable rule from 2027 ends with reason='count'
    const countUnsatisfiable = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2027-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU;COUNT=2',
        repeatFrom: 'due',
        seriesStart: pd('2027-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2027-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(countUnsatisfiable).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    // Unbounded unsatisfiable rule ends with reason='exhausted' on completion (never throws)
    const unboundedExhausted = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2027-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU',
        repeatFrom: 'due',
        seriesStart: pd('2027-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2027-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(unboundedExhausted).toEqual({
      status: 'ended',
      reason: 'exhausted',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    // Create/update-time validation still rejects unsatisfiable rules with RecurrenceExhaustedError
    expect(() =>
      assertHasOccurrence('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU', pd('2027-01-01')),
    ).toThrow(RecurrenceExhaustedError);

    // Multi-step YEARLY;INTERVAL=150;COUNT=5 hits 200-year horizon on 2nd completion -> ended/count (and unbounded -> ended/exhausted)
    const step1 = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=150;COUNT=5',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    ) as NextOccurrenceActive;
    expect(step1.status).toBe('next');
    expect(step1.dueDate.toString()).toBe('2176-01-01');

    const step2Count = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2176-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=150;COUNT=5',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 1,
      },
      { completedAt: inst('2176-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(step2Count).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 2,
      skippedOverdueCount: 0,
    });

    const step2Unbounded = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2176-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=150',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 1,
      },
      { completedAt: inst('2176-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(step2Unbounded).toEqual({
      status: 'ended',
      reason: 'exhausted',
      occurrenceCount: 2,
      skippedOverdueCount: 0,
    });

    // Completion-mode horizon exhaustion ends cleanly instead of throwing
    const completionCountExhausted = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=150;COUNT=5',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      { horizonYears: 100 },
    );
    expect(completionCountExhausted).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    const completionUnboundedExhausted = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=150',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      { horizonYears: 100 },
    );
    expect(completionUnboundedExhausted).toEqual({
      status: 'ended',
      reason: 'exhausted',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    // Stored rules whose YEARLY INTERVAL exceeds the 200-year create/update cap (201..999)
    // MUST end cleanly through nextOccurrence instead of throwing, while create/update
    // validation (parseRRule default + assertHasOccurrence) still rejects them.
    const stored400Due = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-02-01'),
        rrule: 'FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2',
        repeatFrom: 'due',
        seriesStart: pd('2026-02-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(stored400Due).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });

    for (const repeatFrom of ['due', 'completion'] as const) {
      const stored300Count = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: pd('2026-02-01'),
          rrule: 'FREQ=YEARLY;INTERVAL=300;COUNT=5',
          repeatFrom,
          seriesStart: pd('2026-02-01'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      );
      expect(stored300Count).toEqual({
        status: 'ended',
        reason: 'count',
        occurrenceCount: 1,
        skippedOverdueCount: 0,
      });

      const stored300Unbounded = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: pd('2026-02-01'),
          rrule: 'FREQ=YEARLY;INTERVAL=300',
          repeatFrom,
          seriesStart: pd('2026-02-01'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      );
      expect(stored300Unbounded).toEqual({
        status: 'ended',
        reason: 'exhausted',
        occurrenceCount: 1,
        skippedOverdueCount: 0,
      });
    }

    // Create/update validation still rejects YEARLY INTERVAL > 200 (string and stored-parsed inputs)
    for (const rrule of [
      'FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2',
      'FREQ=YEARLY;INTERVAL=300;COUNT=5',
    ]) {
      expect(() => parseRRule(rrule)).toThrow(RRuleParseError);
      expect(() => assertHasOccurrence(rrule, pd('2026-02-01'))).toThrow(RRuleParseError);
      expect(() =>
        assertHasOccurrence(parseRRule(rrule, { mode: 'stored' }), pd('2026-02-01')),
      ).toThrow(RRuleParseError);
    }

    // Truly malformed rules or INTERVAL > 999 still throw RRuleParseError in nextOccurrence
    for (const badRrule of ['NOT_AN_RRULE', 'FREQ=YEARLY;INTERVAL=abc', 'FREQ=YEARLY;INTERVAL=1000']) {
      expect(() =>
        nextOccurrence(
          {
            dateKind: 'allday',
            dueDate: pd('2026-02-01'),
            rrule: badRrule,
            repeatFrom: 'due',
            seriesStart: pd('2026-02-01'),
            occurrenceCount: 0,
          },
          { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
        ),
      ).toThrow(RRuleParseError);
    }
  });

  it('validates horizonYears in 1..1000 before consuming a position in both modes and accepts 1000', () => {
    const invalidHorizons = [
      -1,
      0,
      1.5,
      1001,
      300_000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ];
    for (const repeatFrom of ['due', 'completion'] as const) {
      for (const rrule of ['FREQ=DAILY', 'FREQ=DAILY;COUNT=1']) {
        for (const horizonYears of invalidHorizons) {
          expect(() =>
            nextOccurrence(
              {
                dateKind: 'allday',
                dueDate: pd('2026-02-01'),
                rrule,
                repeatFrom,
                seriesStart: pd('2026-02-01'),
                occurrenceCount: 0,
              },
              { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
              { horizonYears },
            ),
          ).toThrow(RecurrenceValidationError);
        }
      }

      // Upper bound (horizonYears = 1000) succeeds in both modes
      const validMax = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: pd('2026-02-01'),
          rrule: 'FREQ=DAILY',
          repeatFrom,
          seriesStart: pd('2026-02-01'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-02-01T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
        { horizonYears: 1000 },
      );
      expect(validMax.status).toBe('next');
      expect((validMax as NextOccurrenceActive).dueDate.toString()).toBe('2026-02-02');
    }
  });

  it('overdue jump past UNTIL ends series with reason=until', () => {
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-03-01'),
        rrule: 'FREQ=DAILY;UNTIL=20260303',
        repeatFrom: 'due',
        seriesStart: pd('2026-03-01'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-03-05T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(res).toEqual({
      status: 'ended',
      reason: 'until',
      occurrenceCount: 3, // Mar 1 completed + Mar 2 & Mar 3 skipped
      skippedOverdueCount: 2,
    });
  });

  it('early completion before due date advances normally without skipping', () => {
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-10'),
        rrule: 'FREQ=WEEKLY',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-10'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-08T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(res.status).toBe('next');
    const next = res as NextOccurrenceActive;
    expect(next.dueDate.toString()).toBe('2026-01-17');
    expect(next.skippedOverdueCount).toBe(0);
    expect(next.occurrenceCount).toBe(1);
    expect(next.civilDayDelta).toBe(7);
  });

  it('overdue jump across February preserves Day 31 rule (SKIP=BACKWARD) without drift', () => {
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-31'),
        rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 31, count: 5 }),
        repeatFrom: 'due',
        seriesStart: pd('2026-01-31'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-03-10T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    ) as NextOccurrenceActive;
    expect(res.status).toBe('next');
    expect(res.dueDate.toString()).toBe('2026-03-31');
    expect(res.occurrenceCount).toBe(2); // Jan 31 completed + Feb 28 skipped
    expect(res.skippedOverdueCount).toBe(1);
  });

  it('fast-forwards multi-year series while preserving INTERVAL phase from seriesStart', () => {
    // 2020-01-01 + 730 * 3 days = 2025-12-30; next on-phase date is 2026-01-02
    const res = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2025-12-30'),
        rrule: 'FREQ=DAILY;INTERVAL=3',
        repeatFrom: 'due',
        seriesStart: pd('2020-01-01'),
        occurrenceCount: 730,
      },
      { completedAt: inst('2025-12-30T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    ) as NextOccurrenceActive;
    expect(res.status).toBe('next');
    expect(res.dueDate.toString()).toBe('2026-01-02');
    expect(res.occurrenceCount).toBe(731);
  });

  it('timed overdue inside fall-back ambiguous hour compares against first instant', () => {
    const task: DateTimeRecurringTask = {
      dateKind: 'datetime',
      dueDate: pd('2026-10-24'),
      dueTime: pt('02:30'),
      timeZone: 'Europe/Madrid',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
      seriesStart: pd('2026-10-24'),
      occurrenceCount: 0,
    };

    // Completed at 00:15Z (02:15+02:00, BEFORE first 02:30+02:00 at 00:30Z) -> selects Oct 25
    const beforeFirst = nextOccurrence(task, {
      completedAt: inst('2026-10-25T00:15:00Z'),
      userTimeZone: 'Europe/Madrid',
    }) as NextOccurrenceActive;
    expect(beforeFirst.dueDate.toString()).toBe('2026-10-25');
    expect(beforeFirst.dueAt?.toString()).toBe('2026-10-25T00:30:00Z');
    expect(beforeFirst.skippedOverdueCount).toBe(0);

    // Completed at 01:00Z (02:00+01:00, AFTER first 02:30+02:00 at 00:30Z) -> skips Oct 25 to Oct 26
    const afterFirst = nextOccurrence(task, {
      completedAt: inst('2026-10-25T01:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    }) as NextOccurrenceActive;
    expect(afterFirst.dueDate.toString()).toBe('2026-10-26');
    expect(afterFirst.dueAt?.toString()).toBe('2026-10-26T01:30:00Z');
    expect(afterFirst.skippedOverdueCount).toBe(1);
  });
});

describe('repeat_from=completion', () => {
  const completionCases: ReadonlyArray<{
    readonly name: string;
    readonly task: RecurringTask;
    readonly completedAt: string;
    readonly userTimeZone: string;
    readonly expectedDate: string;
    readonly expectedTime: string | null;
    readonly expectedZdt?: string;
    readonly expectedDelta?: number;
  }> = [
    {
      name: 'daily interval 3 completed late keeps original wall-clock time',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-01'),
        dueTime: pt('09:00'),
        timeZone: null,
        rrule: 'FREQ=DAILY;INTERVAL=3',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      completedAt: '2026-01-05T16:45:00Z', // 17:45 Europe/Madrid -> civil date 2026-01-05
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-01-08',
      expectedTime: '09:00:00',
      expectedZdt: '2026-01-08T09:00:00+01:00[Europe/Madrid]',
    },
    {
      name: 'daily interval 1 completed early in the morning advances from civil completion date keeping 20:00',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-10'),
        dueTime: pt('20:00'),
        timeZone: null,
        rrule: 'FREQ=DAILY',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-10'),
        occurrenceCount: 0,
      },
      completedAt: '2026-01-10T07:15:00Z', // 08:15 Europe/Madrid -> civil date 2026-01-10
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-01-11',
      expectedTime: '20:00:00',
      expectedZdt: '2026-01-11T20:00:00+01:00[Europe/Madrid]',
    },
    {
      name: 'completing early moves due date backwards (intended TickTick behavior: due in 9 days completed today -> tomorrow)',
      task: {
        dateKind: 'allday',
        dueDate: pd('2026-12-20'),
        rrule: 'FREQ=DAILY',
        repeatFrom: 'completion',
        seriesStart: pd('2026-12-20'),
        occurrenceCount: 0,
      },
      completedAt: '2026-12-11T10:00:00Z', // 11:00 Europe/Madrid -> civil date 2026-12-11
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-12-12',
      expectedTime: null,
      expectedDelta: -8,
    },
    {
      name: 'weekly interval 2 (no BYDAY) shifts to 14 days from civil completion date',
      task: {
        dateKind: 'allday',
        dueDate: pd('2026-01-05'),
        rrule: 'FREQ=WEEKLY;INTERVAL=2',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-05'),
        occurrenceCount: 0,
      },
      completedAt: '2026-01-08T12:00:00Z', // Thu Jan 8
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-01-22',
      expectedTime: null,
    },
    {
      name: 'monthly (plain interval) from completion on Jan 31 constrains to Feb 28',
      task: {
        dateKind: 'allday',
        dueDate: pd('2026-01-20'),
        rrule: 'FREQ=MONTHLY',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-20'),
        occurrenceCount: 0,
      },
      completedAt: '2026-01-31T10:00:00Z',
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-02-28',
      expectedTime: null,
    },
    {
      name: 'yearly (plain interval) from completion on leap day 2024-02-29 constrains to 2025-02-28',
      task: {
        dateKind: 'allday',
        dueDate: pd('2024-02-29'),
        rrule: 'FREQ=YEARLY',
        repeatFrom: 'completion',
        seriesStart: pd('2024-02-29'),
        occurrenceCount: 0,
      },
      completedAt: '2024-02-29T10:00:00Z',
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2025-02-28',
      expectedTime: null,
    },
    {
      name: 'pinned America/New_York task takes civil completion date in user profile zone (Madrid) then applies NY wall-clock',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-10'),
        dueTime: pt('09:00'),
        timeZone: 'America/New_York',
        rrule: 'FREQ=DAILY;INTERVAL=2',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-10'),
        occurrenceCount: 0,
      },
      // 2026-01-12T00:30:00Z = 01:30 Jan 12 in Europe/Madrid (user profile zone), 19:30 Jan 11 in NY
      // Decision 3: civil completion day = 2026-01-12 (profile zone) + 2 days = 2026-01-14 at 09:00 NY
      completedAt: '2026-01-12T00:30:00Z',
      userTimeZone: 'Europe/Madrid',
      expectedDate: '2026-01-14',
      expectedTime: '09:00:00',
      expectedZdt: '2026-01-14T09:00:00-05:00[America/New_York]',
    },
  ];

  it.each(completionCases)(
    '$name',
    ({
      task,
      completedAt,
      userTimeZone,
      expectedDate,
      expectedTime,
      expectedZdt,
      expectedDelta,
    }) => {
      const res = nextOccurrence(task, { completedAt: inst(completedAt), userTimeZone });
      expect(res.status).toBe('next');
      const next = res as NextOccurrenceActive;
      expect(next.dueDate.toString()).toBe(expectedDate);
      expect(next.dueTime?.toString() ?? null).toBe(expectedTime);
      if (expectedZdt !== undefined) {
        expect(next.resolvedZdt?.toString()).toBe(expectedZdt);
      }
      if (expectedDelta !== undefined) {
        expect(next.civilDayDelta).toBe(expectedDelta);
      }
      expect(next.skippedOverdueCount).toBe(0);
    },
  );

  const invalidCompletionRules: ReadonlyArray<{ readonly name: string; readonly rrule: string }> = [
    { name: 'WEEKLY with BYDAY', rrule: 'FREQ=WEEKLY;BYDAY=MO' },
    { name: 'WEEKLY with explicit WKST=SU', rrule: 'FREQ=WEEKLY;WKST=SU' },
    { name: 'WEEKLY with explicit default WKST=MO', rrule: 'FREQ=WEEKLY;WKST=MO' },
    { name: 'MONTHLY with RSCALE=GREGORIAN;SKIP=OMIT', rrule: 'RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY' },
    { name: 'MONTHLY with RSCALE=GREGORIAN;SKIP=BACKWARD', rrule: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY' },
    { name: 'MONTHLY with RSCALE=GREGORIAN only', rrule: 'RSCALE=GREGORIAN;FREQ=MONTHLY' },
    { name: 'MONTHLY with BYMONTHDAY', rrule: 'FREQ=MONTHLY;BYMONTHDAY=15' },
    { name: 'MONTHLY with INTERVAL and BYMONTHDAY', rrule: 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15' },
    { name: 'MONTHLY with ordinal BYDAY', rrule: 'FREQ=MONTHLY;BYDAY=-1FR' },
    { name: 'YEARLY with BYMONTH', rrule: 'FREQ=YEARLY;BYMONTH=6' },
    { name: 'YEARLY with BYMONTH and BYDAY', rrule: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH' },
    { name: 'BYSETPOS (rejected at parse)', rrule: 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1' },
  ];

  it.each(invalidCompletionRules)(
    'rejects non-plain interval rule under repeat_from=completion: $name',
    ({ rrule }) => {
      expect(() =>
        nextOccurrence(
          {
            dateKind: 'allday',
            dueDate: pd('2026-12-14'),
            rrule,
            repeatFrom: 'completion',
            seriesStart: pd('2026-12-14'),
            occurrenceCount: 0,
          },
          { completedAt: inst('2026-12-11T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
        ),
      ).toThrow(RecurrenceValidationError);
    },
  );

  it('respects COUNT and UNTIL under repeat_from=completion', () => {
    const countEnded = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=DAILY;INTERVAL=5;COUNT=2',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 1,
      },
      { completedAt: inst('2026-01-10T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(countEnded).toEqual({
      status: 'ended',
      reason: 'count',
      occurrenceCount: 2,
      skippedOverdueCount: 0,
    });

    const untilEnded = nextOccurrence(
      {
        dateKind: 'allday',
        dueDate: pd('2026-01-01'),
        rrule: 'FREQ=DAILY;INTERVAL=5;UNTIL=20260114',
        repeatFrom: 'completion',
        seriesStart: pd('2026-01-01'),
        occurrenceCount: 0,
      },
      // Jan 10 + 5 days = Jan 15 > UNTIL (Jan 14)
      { completedAt: inst('2026-01-10T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
    );
    expect(untilEnded).toEqual({
      status: 'ended',
      reason: 'until',
      occurrenceCount: 1,
      skippedOverdueCount: 0,
    });
  });
});

describe('IANA time zone validation (case-normalization & rejects fixed offsets / Etc/GMT±N)', () => {
  it('accepts regional IANA time zones and UTC, returns case-normalized timeZoneId, and preserves links', () => {
    expect(validateIanaTimeZone('UTC')).toBe('UTC');
    expect(validateIanaTimeZone('utc')).toBe('UTC');
    expect(validateIanaTimeZone('Europe/Madrid')).toBe('Europe/Madrid');
    expect(validateIanaTimeZone('europe/madrid')).toBe('Europe/Madrid');
    expect(validateIanaTimeZone('AMERICA/NEW_YORK')).toBe('America/New_York');
    // Temporal case-normalizes link names without resolving them to primary IDs (deferred to packages/core)
    expect(validateIanaTimeZone('US/Eastern')).toBe('US/Eastern');
    expect(validateIanaTimeZone('us/eastern')).toBe('US/Eastern');
    expect(resolveEffectiveZone(null, 'utc')).toBe('UTC');
    expect(resolveEffectiveZone(null, 'europe/madrid')).toBe('Europe/Madrid');
    expect(resolveEffectiveZone('america/new_york', 'utc')).toBe('America/New_York');

    const res = nextOccurrence(
      {
        dateKind: 'datetime',
        dueDate: pd('2026-01-10'),
        dueTime: pt('09:00'),
        timeZone: 'america/new_york',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        seriesStart: pd('2026-01-10'),
        occurrenceCount: 0,
      },
      { completedAt: inst('2026-01-10T15:00:00Z'), userTimeZone: 'europe/madrid' },
    ) as NextOccurrenceActive;
    expect(res.status).toBe('next');
    expect(res.timeZone).toBe('America/New_York');
    expect(res.resolvedZdt?.timeZoneId).toBe('America/New_York');
  });

  const rejectedZones = [
    '+01:00',
    '-05:00',
    '+00:00',
    '+0100',
    'Z',
    'Etc/GMT+5',
    'Etc/GMT-5',
    'Etc/GMT+0',
    'Etc/GMT-0',
    'Etc/GMT+12',
    'etc/gmt+5',
    'GMT+0',
    'GMT-0',
    'Invalid/Zone',
    '',
  ];

  it.each(rejectedZones)('rejects invalid or fixed-offset zone: "%s"', (tz) => {
    expect(() => validateIanaTimeZone(tz)).toThrow(RecurrenceValidationError);
    expect(() =>
      nextOccurrence(
        {
          dateKind: 'datetime',
          dueDate: pd('2026-01-10'),
          dueTime: pt('09:00'),
          timeZone: tz,
          rrule: 'FREQ=DAILY',
          repeatFrom: 'due',
          seriesStart: pd('2026-01-10'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-01-10T09:00:00Z'), userTimeZone: 'Europe/Madrid' },
      ),
    ).toThrow(RecurrenceValidationError);

    expect(() =>
      computeReminderFireAt(
        { dateKind: 'allday', dueDate: pd('2026-01-10') },
        { kind: 'allday', daysBefore: 0, atTime: null },
        { userTimeZone: tz },
      ),
    ).toThrow(RecurrenceValidationError);
  });
});

describe('floating vs pinned time zones', () => {
  it('floating task (timeZone: null) adapts to userTimeZone and keeps dueAt=null', () => {
    const floatingTask: DateTimeRecurringTask = {
      dateKind: 'datetime',
      dueDate: pd('2026-01-10'),
      dueTime: pt('09:00'),
      timeZone: null,
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
      seriesStart: pd('2026-01-10'),
      occurrenceCount: 0,
    };

    const inMadrid = nextOccurrence(floatingTask, {
      completedAt: inst('2026-01-10T09:00:00Z'),
      userTimeZone: 'Europe/Madrid',
    }) as NextOccurrenceActive;
    expect(inMadrid.status).toBe('next');
    expect(inMadrid.dueAt).toBeNull();
    expect(inMadrid.resolvedZdt?.toString()).toBe('2026-01-11T09:00:00+01:00[Europe/Madrid]');
    expect(inMadrid.resolvedZdt?.toInstant().toString()).toBe('2026-01-11T08:00:00Z');

    // User travels to America/New_York: same wall-clock 09:00 now resolves in New York
    const inNewYork = nextOccurrence(floatingTask, {
      completedAt: inst('2026-01-10T15:00:00Z'),
      userTimeZone: 'America/New_York',
    }) as NextOccurrenceActive;
    expect(inNewYork.status).toBe('next');
    expect(inNewYork.dueAt).toBeNull();
    expect(inNewYork.resolvedZdt?.toString()).toBe('2026-01-11T09:00:00-05:00[America/New_York]');
    expect(inNewYork.resolvedZdt?.toInstant().toString()).toBe('2026-01-11T14:00:00Z');
  });

  it('pinned task stays anchored to its IANA zone regardless of userTimeZone and populates dueAt', () => {
    const pinnedTask: DateTimeRecurringTask = {
      dateKind: 'datetime',
      dueDate: pd('2026-01-10'),
      dueTime: pt('09:00'),
      timeZone: 'America/New_York',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
      seriesStart: pd('2026-01-10'),
      occurrenceCount: 0,
    };

    // User is in Europe/Madrid, completes at 2026-01-10 15:00 Madrid (09:00 NY = 14:00Z)
    const res = nextOccurrence(pinnedTask, {
      completedAt: inst('2026-01-10T14:05:00Z'),
      userTimeZone: 'Europe/Madrid',
    }) as NextOccurrenceActive;

    expect(res.status).toBe('next');
    expect(res.timeZone).toBe('America/New_York');
    expect(res.resolvedZdt?.toString()).toBe('2026-01-11T09:00:00-05:00[America/New_York]');
    expect(res.dueAt?.toString()).toBe('2026-01-11T14:00:00Z');
    // Same instant in user's Europe/Madrid profile zone is 15:00+01:00
    expect(res.dueAt?.toZonedDateTimeISO('Europe/Madrid').toString()).toBe(
      '2026-01-11T15:00:00+01:00[Europe/Madrid]',
    );
  });
});

describe('DST handling (Europe/Madrid & America/New_York)', () => {
  const dstCases: ReadonlyArray<{
    readonly name: string;
    readonly timeZone: string;
    readonly startDate: string;
    readonly dueTime: string;
    readonly completedAt: string;
    readonly expectedNextZdt: string;
    readonly expectedNextInstant: string;
    readonly expectedFollowingZdt: string;
  }> = [
    {
      name: 'Europe/Madrid spring-forward: nonexistent 02:30 -> 03:30+02:00, then returns to 02:30 next day',
      timeZone: 'Europe/Madrid',
      startDate: '2026-03-28',
      dueTime: '02:30',
      completedAt: '2026-03-28T02:00:00Z',
      expectedNextZdt: '2026-03-29T03:30:00+02:00[Europe/Madrid]',
      expectedNextInstant: '2026-03-29T01:30:00Z',
      expectedFollowingZdt: '2026-03-30T02:30:00+02:00[Europe/Madrid]',
    },
    {
      name: 'Europe/Madrid spring-forward boundary: nonexistent 02:00 -> 03:00+02:00',
      timeZone: 'Europe/Madrid',
      startDate: '2026-03-28',
      dueTime: '02:00',
      completedAt: '2026-03-28T02:00:00Z',
      expectedNextZdt: '2026-03-29T03:00:00+02:00[Europe/Madrid]',
      expectedNextInstant: '2026-03-29T01:00:00Z',
      expectedFollowingZdt: '2026-03-30T02:00:00+02:00[Europe/Madrid]',
    },
    {
      name: 'Europe/Madrid fall-back: ambiguous 02:30 -> first instant (+02:00 = 00:30Z)',
      timeZone: 'Europe/Madrid',
      startDate: '2026-10-24',
      dueTime: '02:30',
      completedAt: '2026-10-24T01:00:00Z',
      expectedNextZdt: '2026-10-25T02:30:00+02:00[Europe/Madrid]',
      expectedNextInstant: '2026-10-25T00:30:00Z',
      expectedFollowingZdt: '2026-10-26T02:30:00+01:00[Europe/Madrid]',
    },
    {
      name: 'America/New_York spring-forward: nonexistent 02:30 -> 03:30-04:00 (07:30Z)',
      timeZone: 'America/New_York',
      startDate: '2026-03-07',
      dueTime: '02:30',
      completedAt: '2026-03-07T08:00:00Z',
      expectedNextZdt: '2026-03-08T03:30:00-04:00[America/New_York]',
      expectedNextInstant: '2026-03-08T07:30:00Z',
      expectedFollowingZdt: '2026-03-09T02:30:00-04:00[America/New_York]',
    },
    {
      name: 'America/New_York fall-back: ambiguous 01:30 -> first instant (-04:00 = 05:30Z)',
      timeZone: 'America/New_York',
      startDate: '2026-10-31',
      dueTime: '01:30',
      completedAt: '2026-10-31T06:00:00Z',
      expectedNextZdt: '2026-11-01T01:30:00-04:00[America/New_York]',
      expectedNextInstant: '2026-11-01T05:30:00Z',
      expectedFollowingZdt: '2026-11-02T01:30:00-05:00[America/New_York]',
    },
  ];

  it.each(dstCases)(
    '$name',
    ({
      timeZone,
      startDate,
      dueTime,
      completedAt,
      expectedNextZdt,
      expectedNextInstant,
      expectedFollowingZdt,
    }) => {
      const task: DateTimeRecurringTask = {
        dateKind: 'datetime',
        dueDate: pd(startDate),
        dueTime: pt(dueTime),
        timeZone,
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        seriesStart: pd(startDate),
        occurrenceCount: 0,
      };

      const step1 = nextOccurrence(task, {
        completedAt: inst(completedAt),
        userTimeZone: timeZone,
      }) as NextOccurrenceActive;
      expect(step1.status).toBe('next');
      expect(step1.resolvedZdt?.toString()).toBe(expectedNextZdt);
      expect(step1.dueAt?.toString()).toBe(expectedNextInstant);
      // Original wall-clock dueTime is preserved without drift
      expect(step1.dueTime?.toString()).toBe(pt(dueTime).toString());

      const step2 = nextOccurrence(
        { ...task, dueDate: step1.dueDate, occurrenceCount: step1.occurrenceCount },
        {
          completedAt: step1.dueAt!.add({ minutes: 10 }),
          userTimeZone: timeZone,
        },
      ) as NextOccurrenceActive;
      expect(step2.status).toBe('next');
      expect(step2.resolvedZdt?.toString()).toBe(expectedFollowingZdt);
    },
  );
});

describe('reminder fire_at computation', () => {
  const datetimeReminderCases: ReadonlyArray<{
    readonly name: string;
    readonly dueDate: string;
    readonly dueTime: string;
    readonly taskTimeZone: string | null;
    readonly userTimeZone: string;
    readonly offsetMinutes: number;
    readonly expectedFireAt: string;
  }> = [
    {
      name: 'at time (offset 0) floating in Europe/Madrid',
      dueDate: '2026-01-15',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 0,
      expectedFireAt: '2026-01-15T08:00:00Z',
    },
    {
      name: '15 minutes before floating in Europe/Madrid',
      dueDate: '2026-01-15',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 15,
      expectedFireAt: '2026-01-15T07:45:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward nonexistent 02:30 (resolved 03:30+02:00) minus 30 min -> 01:00Z',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      expectedFireAt: '2026-03-29T01:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward 03:30+02:00 minus 60 min crosses DST gap -> 00:30Z (01:30+01:00)',
      dueDate: '2026-03-29',
      dueTime: '03:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 60,
      expectedFireAt: '2026-03-29T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward 03:30+02:00 minus 90 min is exact elapsed minutes -> 00:00Z (01:00+01:00)',
      dueDate: '2026-03-29',
      dueTime: '03:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 90,
      expectedFireAt: '2026-03-29T00:00:00Z',
    },
    {
      name: 'Europe/Madrid fall-back 03:00+01:00 minus 90 min is exact elapsed minutes -> 00:30Z (02:30+02:00)',
      dueDate: '2026-10-25',
      dueTime: '03:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 90,
      expectedFireAt: '2026-10-25T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before (1440 min) 2026-03-29 09:00 stays 09:00+01:00 (08:00Z)',
      dueDate: '2026-03-29',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-28T08:00:00Z',
    },
    {
      name: 'Europe/Madrid fall-back: 1 day before (1440 min) 2026-10-25 09:00 stays 09:00+02:00 (07:00Z)',
      dueDate: '2026-10-25',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-10-24T07:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before (1440 min) due 2026-03-29 02:30 (in DST gap) uses civil parts -> 2026-03-28 02:30+01:00 (01:30Z)',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-28T01:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day + 30 min before (1470 min) due 2026-03-29 02:30 -> 2026-03-28 02:00+01:00 (01:00Z)',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1470,
      expectedFireAt: '2026-03-28T01:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before 2026-03-30 02:30 lands in gap -> 2026-03-29 03:30+02:00 (01:30Z)',
      dueDate: '2026-03-30',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-29T01:30:00Z',
    },
    {
      name: 'Europe/Madrid fall-back: 1 day before 2026-10-26 02:30 lands in overlap -> first instant 02:30+02:00 (00:30Z)',
      dueDate: '2026-10-26',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-10-25T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day + 90 min before (1530 min) 2026-03-29 09:00 -> 2026-03-28 07:30+01:00 (06:30Z)',
      dueDate: '2026-03-29',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1530,
      expectedFireAt: '2026-03-28T06:30:00Z',
    },
    {
      name: 'Europe/Madrid fall-back ambiguous 02:30 (first instant 00:30Z) minus 30 min -> 00:00Z',
      dueDate: '2026-10-25',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      expectedFireAt: '2026-10-25T00:00:00Z',
    },
    {
      name: 'America/New_York spring-forward nonexistent 02:30 (resolved 03:30-04:00 = 07:30Z) minus 15 min -> 07:15Z',
      dueDate: '2026-03-08',
      dueTime: '02:30',
      taskTimeZone: 'America/New_York',
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 15,
      expectedFireAt: '2026-03-08T07:15:00Z',
    },
    {
      name: 'pinned America/New_York task fires relative to NY zone even when user is in Europe/Madrid',
      dueDate: '2026-07-10',
      dueTime: '09:00',
      taskTimeZone: 'America/New_York',
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      // 09:00 EDT (-04:00) = 13:00Z, minus 30 min = 12:30Z
      expectedFireAt: '2026-07-10T12:30:00Z',
    },
  ];

  it.each(datetimeReminderCases)(
    'datetime: $name',
    ({ dueDate, dueTime, taskTimeZone, userTimeZone, offsetMinutes, expectedFireAt }) => {
      const fireAt = computeReminderFireAt(
        {
          dateKind: 'datetime',
          dueDate: pd(dueDate),
          dueTime: pt(dueTime),
          timeZone: taskTimeZone,
        },
        { kind: 'offset', offsetMinutes },
        { userTimeZone },
      );
      expect(fireAt.toString()).toBe(expectedFireAt);
    },
  );

  const allDayReminderCases: ReadonlyArray<{
    readonly name: string;
    readonly dueDate: string;
    readonly daysBefore: number;
    readonly atTime: string | null;
    readonly defaultTime?: string;
    readonly userTimeZone: string;
    readonly expectedFireAt: string;
  }> = [
    {
      name: 'on the day at default 06:00 Europe/Madrid (winter CET +01:00)',
      dueDate: '2026-01-15',
      daysBefore: 0,
      atTime: null,
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-01-15T05:00:00Z',
    },
    {
      name: 'on the day with custom user default 08:30',
      dueDate: '2026-01-15',
      daysBefore: 0,
      atTime: null,
      defaultTime: '08:30',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-01-15T07:30:00Z',
    },
    {
      name: '1 day before at 09:00 crossing year boundary (2027-01-01 -> 2026-12-31)',
      dueDate: '2027-01-01',
      daysBefore: 1,
      atTime: '09:00',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-12-31T08:00:00Z',
    },
    {
      name: '2 days before 2026-03-30 at 06:00 crosses DST back into CET (+01:00)',
      dueDate: '2026-03-30',
      daysBefore: 2,
      atTime: '06:00',
      userTimeZone: 'Europe/Madrid',
      // 2026-03-28 06:00+01:00 = 05:00Z
      expectedFireAt: '2026-03-28T05:00:00Z',
    },
    {
      name: '1 day before 2026-03-30 at 06:00 lands on DST spring-forward day (CEST +02:00)',
      dueDate: '2026-03-30',
      daysBefore: 1,
      atTime: '06:00',
      userTimeZone: 'Europe/Madrid',
      // 2026-03-29 06:00+02:00 = 04:00Z
      expectedFireAt: '2026-03-29T04:00:00Z',
    },
    {
      name: 'on the day at nonexistent 02:30 on Europe/Madrid spring-forward shifts to 03:30+02:00',
      dueDate: '2026-03-29',
      daysBefore: 0,
      atTime: '02:30',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-03-29T01:30:00Z',
    },
    {
      name: '1 day before 2026-03-09 at 07:00 in America/New_York (on spring-forward day EDT -04:00)',
      dueDate: '2026-03-09',
      daysBefore: 1,
      atTime: '07:00',
      userTimeZone: 'America/New_York',
      // 2026-03-08 07:00-04:00 = 11:00Z
      expectedFireAt: '2026-03-08T11:00:00Z',
    },
  ];

  it.each(allDayReminderCases)(
    'allday: $name',
    ({ dueDate, daysBefore, atTime, defaultTime, userTimeZone, expectedFireAt }) => {
      const fireAt = computeReminderFireAt(
        { dateKind: 'allday', dueDate: pd(dueDate) },
        { kind: 'allday', daysBefore, atTime: atTime ? pt(atTime) : null },
        {
          userTimeZone,
          ...(defaultTime ? { defaultAllDayReminderTime: pt(defaultTime) } : {}),
        },
      );
      expect(fireAt.toString()).toBe(expectedFireAt);
    },
  );

  it('rejects incompatible reminder types and negative values', () => {
    expect(() =>
      computeReminderFireAt(
        { dateKind: 'allday', dueDate: pd('2026-01-15') },
        { kind: 'offset', offsetMinutes: 10 },
        { userTimeZone: 'Europe/Madrid' },
      ),
    ).toThrow(TypeError);

    expect(() =>
      computeReminderFireAt(
        { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
        { kind: 'allday', daysBefore: 1, atTime: null },
        { userTimeZone: 'Europe/Madrid' },
      ),
    ).toThrow(TypeError);

    expect(() =>
      computeReminderFireAt(
        { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
        { kind: 'offset', offsetMinutes: -5 },
        { userTimeZone: 'Europe/Madrid' },
      ),
    ).toThrow(RangeError);
  });
});

describe('temporal-polyfill parity (simulating Node 24 / Safari without native Temporal)', () => {
  it('produces byte-identical results for Day 31, DST, and civil-day reminders under temporal-polyfill', () => {
    const runScenario = () => {
      const day31 = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: Temporal.PlainDate.from('2026-02-28'),
          rrule: buildEditorRRule({ preset: 'monthly_on_day', day: 31 }),
          repeatFrom: 'due',
          seriesStart: Temporal.PlainDate.from('2026-01-31'),
          occurrenceCount: 1,
        },
        {
          completedAt: Temporal.Instant.from('2026-02-28T10:00:00Z'),
          userTimeZone: 'Europe/Madrid',
        },
      ) as NextOccurrenceActive;

      const dstSpring = nextOccurrence(
        {
          dateKind: 'datetime',
          dueDate: Temporal.PlainDate.from('2026-03-28'),
          dueTime: Temporal.PlainTime.from('02:30'),
          timeZone: 'Europe/Madrid',
          rrule: 'FREQ=DAILY',
          repeatFrom: 'due',
          seriesStart: Temporal.PlainDate.from('2026-03-28'),
          occurrenceCount: 0,
        },
        {
          completedAt: Temporal.Instant.from('2026-03-28T02:00:00Z'),
          userTimeZone: 'Europe/Madrid',
        },
      ) as NextOccurrenceActive;

      const reminderFireAt = computeReminderFireAt(
        {
          dateKind: 'datetime',
          dueDate: dstSpring.dueDate,
          dueTime: dstSpring.dueTime!,
          timeZone: dstSpring.timeZone,
        },
        { kind: 'offset', offsetMinutes: 30 },
        { userTimeZone: 'Europe/Madrid' },
      );

      const dayBeforeDstFireAt = computeReminderFireAt(
        {
          dateKind: 'datetime',
          dueDate: Temporal.PlainDate.from('2026-03-29'),
          dueTime: Temporal.PlainTime.from('09:00'),
          timeZone: 'Europe/Madrid',
        },
        { kind: 'offset', offsetMinutes: 1440 },
        { userTimeZone: 'Europe/Madrid' },
      );

      const allDayDefaultFireAt = computeReminderFireAt(
        {
          dateKind: 'allday',
          dueDate: Temporal.PlainDate.from('2026-03-30'),
        },
        { kind: 'allday', daysBefore: 1, atTime: null },
        { userTimeZone: 'Europe/Madrid' },
      );

      return {
        day31: day31.dueDate.toString(),
        dstZdt: dstSpring.resolvedZdt?.toString(),
        dstInstant: dstSpring.dueAt?.toString(),
        reminderFireAt: reminderFireAt.toString(),
        dayBeforeDstFireAt: dayBeforeDstFireAt.toString(),
        allDayDefaultFireAt: allDayDefaultFireAt.toString(),
      };
    };

    const runtimeResult = runScenario();

    const savedTemporal = globalThis.Temporal;
    (globalThis as unknown as { Temporal: unknown }).Temporal = PolyfillTemporal;
    let polyfillResult: ReturnType<typeof runScenario>;
    try {
      polyfillResult = runScenario();
    } finally {
      (globalThis as unknown as { Temporal: unknown }).Temporal = savedTemporal;
    }

    expect(polyfillResult).toEqual(runtimeResult);
    expect(polyfillResult).toEqual({
      day31: '2026-03-31',
      dstZdt: '2026-03-29T03:30:00+02:00[Europe/Madrid]',
      dstInstant: '2026-03-29T01:30:00Z',
      reminderFireAt: '2026-03-29T01:00:00Z',
      dayBeforeDstFireAt: '2026-03-28T08:00:00Z',
      allDayDefaultFireAt: '2026-03-29T04:00:00Z',
    });
  });

  it('classifies native Temporal vs known polyfills vs custom pre-existing implementations (GPT-4)', () => {
    expect(classifyExistingTemporal(PolyfillTemporal)).toBe('polyfill');
    expect(classifyExistingTemporal(JsTemporalPolyfill)).toBe('polyfill');
    expect(
      classifyExistingTemporal({
        PlainDate: class FakePlainDate {
          static from() {
            return {};
          }
        },
        ZonedDateTime: class FakeZonedDateTime {},
        Instant: class FakeInstant {},
      }),
    ).toBe('pre-existing');

    // Runtime temporalSource matches whether globalThis.Temporal is genuinely native or a polyfill
    const isActuallyNative = Function.prototype.toString
      .call(globalThis.Temporal.PlainDate)
      .includes('[native code]');
    expect(temporalSource).toBe(isActuallyNative ? 'native' : 'polyfill');
  });

  it('rejects BYMONTHDAY=-2 with RRuleParseError', () => {
    expect(() =>
      nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: pd('2026-01-30'),
          rrule: 'FREQ=MONTHLY;BYMONTHDAY=-2',
          repeatFrom: 'due',
          seriesStart: pd('2026-01-30'),
          occurrenceCount: 0,
        },
        { completedAt: inst('2026-01-30T10:00:00Z'), userTimeZone: 'Europe/Madrid' },
      ),
    ).toThrow(RRuleParseError);
  });
});
