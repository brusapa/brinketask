import { describe, expect, it, vi } from 'vitest';
import {
  assertHasOccurrence,
  buildEditorRRule,
  formatRRule,
  iterateCivilDates,
  parseRRule,
  RecurrenceExhaustedError,
  RecurrenceValidationError,
  RRuleParseError,
  type EditorRRulePreset,
  type ParsedRRule,
} from './index.js';

const pd = (s: string) => Temporal.PlainDate.from(s);

describe('parseRRule & formatRRule', () => {
  const validCases: ReadonlyArray<{
    readonly name: string;
    readonly input: string;
    readonly canonical: string;
  }> = [
    { name: 'daily default', input: 'FREQ=DAILY', canonical: 'FREQ=DAILY' },
    {
      name: 'daily with RRULE: prefix',
      input: 'RRULE:FREQ=DAILY;INTERVAL=3',
      canonical: 'FREQ=DAILY;INTERVAL=3',
    },
    {
      name: 'case-insensitive input',
      input: 'freq=weekly;byday=mo,we,fr',
      canonical: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    },
    {
      name: 'weekly with interval and WKST',
      input: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU',
      canonical: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU',
    },
    {
      name: 'monthly day 31 (default RFC 5545 OMIT)',
      input: 'FREQ=MONTHLY;BYMONTHDAY=31',
      canonical: 'FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'monthly day 31 with RFC 7529 SKIP=BACKWARD',
      input: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31',
      canonical: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'RFC 7529 SKIP=OMIT omitted in canonical output',
      input: 'RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY;BYMONTHDAY=31',
      canonical: 'RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'RFC 7529 RSCALE=GREGORIAN defaults to SKIP=OMIT',
      input: 'RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31',
      canonical: 'RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'RFC 7529 keys accepted in any order and normalized first',
      input: 'FREQ=MONTHLY;BYMONTHDAY=31;RSCALE=GREGORIAN;SKIP=BACKWARD',
      canonical: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'monthly last day (BYMONTHDAY=-1)',
      input: 'FREQ=MONTHLY;BYMONTHDAY=-1',
      canonical: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    },
    {
      name: 'monthly Nth weekday',
      input: 'FREQ=MONTHLY;BYDAY=2TU',
      canonical: 'FREQ=MONTHLY;BYDAY=2TU',
    },
    {
      name: 'monthly last Friday',
      input: 'FREQ=MONTHLY;BYDAY=-1FR',
      canonical: 'FREQ=MONTHLY;BYDAY=-1FR',
    },
    {
      name: 'yearly with BYMONTH and ordinal BYDAY',
      input: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH',
      canonical: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH',
    },
    {
      name: 'yearly with BYMONTHDAY without BYMONTH (all 12 months)',
      input: 'FREQ=YEARLY;BYMONTHDAY=1',
      canonical: 'FREQ=YEARLY;BYMONTHDAY=1',
    },
    {
      name: 'count bound at max (10000)',
      input: 'FREQ=DAILY;COUNT=10000',
      canonical: 'FREQ=DAILY;COUNT=10000',
    },
    {
      name: 'daily interval bound at max (999)',
      input: 'FREQ=DAILY;INTERVAL=999',
      canonical: 'FREQ=DAILY;INTERVAL=999',
    },
    {
      name: 'weekly interval bound at max (999)',
      input: 'FREQ=WEEKLY;INTERVAL=999',
      canonical: 'FREQ=WEEKLY;INTERVAL=999',
    },
    {
      name: 'monthly interval bound at max (999)',
      input: 'FREQ=MONTHLY;INTERVAL=999',
      canonical: 'FREQ=MONTHLY;INTERVAL=999',
    },
    {
      name: 'yearly interval bound at 200-year horizon (200)',
      input: 'FREQ=YEARLY;INTERVAL=200',
      canonical: 'FREQ=YEARLY;INTERVAL=200',
    },
    {
      name: 'until civil date bound at max year (2200)',
      input: 'FREQ=DAILY;UNTIL=22001231',
      canonical: 'FREQ=DAILY;UNTIL=22001231',
    },
    {
      name: 'interval=1 omitted in canonical',
      input: 'FREQ=DAILY;INTERVAL=1',
      canonical: 'FREQ=DAILY',
    },
    {
      name: 'wkst=MO omitted in canonical',
      input: 'FREQ=WEEKLY;WKST=MO;BYDAY=MO',
      canonical: 'FREQ=WEEKLY;BYDAY=MO',
    },
  ];

  it.each(validCases)('parses and formats: $name', ({ input, canonical }) => {
    const parsed = parseRRule(input);
    expect(formatRRule(parsed)).toBe(canonical);
    // Round-trip stability
    expect(formatRRule(parseRRule(canonical))).toBe(canonical);
  });

  it('defaults skip to OMIT when RSCALE/SKIP are omitted or only RSCALE=GREGORIAN is set', () => {
    expect(parseRRule('FREQ=MONTHLY;BYMONTHDAY=31').skip).toBe('OMIT');
    expect(parseRRule('RSCALE=GREGORIAN;FREQ=MONTHLY;BYMONTHDAY=31').skip).toBe('OMIT');
    expect(parseRRule('RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY;BYMONTHDAY=31').skip).toBe('OMIT');
    expect(parseRRule('RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31').skip).toBe(
      'BACKWARD',
    );
  });

  it('records explicit presentParts including default-valued WKST and RSCALE/SKIP', () => {
    expect(parseRRule('FREQ=WEEKLY;WKST=MO').presentParts).toEqual(['FREQ', 'WKST']);
    expect(parseRRule('RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY').presentParts).toEqual([
      'RSCALE',
      'SKIP',
      'FREQ',
    ]);
    expect(parseRRule('FREQ=DAILY;INTERVAL=2;COUNT=5').presentParts).toEqual([
      'FREQ',
      'INTERVAL',
      'COUNT',
    ]);
  });

  const invalidCases: ReadonlyArray<{ readonly name: string; readonly input: string }> = [
    { name: 'empty string', input: '' },
    { name: 'missing FREQ', input: 'INTERVAL=2' },
    { name: 'unsupported FREQ=HOURLY', input: 'FREQ=HOURLY' },
    { name: 'INTERVAL=0', input: 'FREQ=DAILY;INTERVAL=0' },
    { name: 'negative INTERVAL', input: 'FREQ=DAILY;INTERVAL=-2' },
    { name: 'INTERVAL above max (1000)', input: 'FREQ=DAILY;INTERVAL=1000' },
    { name: 'MONTHLY INTERVAL above max (1000)', input: 'FREQ=MONTHLY;INTERVAL=1000' },
    { name: 'YEARLY INTERVAL above 200-year horizon (201)', input: 'FREQ=YEARLY;INTERVAL=201' },
    {
      name: 'YEARLY INTERVAL=300 rejected at parse time (exceeds 200-year horizon)',
      input: 'FREQ=YEARLY;INTERVAL=300;COUNT=5',
    },
    {
      name: 'YEARLY INTERVAL=400 rejected at parse time (exceeds 200-year horizon)',
      input: 'FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2',
    },
    { name: 'huge INTERVAL (999999999)', input: 'FREQ=DAILY;INTERVAL=999999999' },
    { name: 'COUNT=0', input: 'FREQ=DAILY;COUNT=0' },
    { name: 'COUNT above max (10001)', input: 'FREQ=DAILY;COUNT=10001' },
    { name: 'huge COUNT (99999999999)', input: 'FREQ=DAILY;COUNT=99999999999' },
    { name: 'COUNT and UNTIL together', input: 'FREQ=DAILY;COUNT=5;UNTIL=20261231' },
    { name: 'UNTIL with Z timestamp', input: 'FREQ=DAILY;UNTIL=20261231T235959Z' },
    { name: 'UNTIL with local time', input: 'FREQ=DAILY;UNTIL=20261231T090000' },
    { name: 'UNTIL invalid calendar date', input: 'FREQ=DAILY;UNTIL=20260230' },
    { name: 'UNTIL year above max (2201)', input: 'FREQ=DAILY;UNTIL=22010101' },
    { name: 'unsupported RSCALE=HEBREW', input: 'RSCALE=HEBREW;FREQ=MONTHLY' },
    { name: 'unsupported RSCALE=ISLAMIC', input: 'RSCALE=ISLAMIC;SKIP=BACKWARD;FREQ=MONTHLY' },
    { name: 'SKIP without RSCALE', input: 'SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31' },
    {
      name: 'unsupported SKIP=FORWARD',
      input: 'RSCALE=GREGORIAN;SKIP=FORWARD;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    { name: 'ordinal BYDAY on WEEKLY', input: 'FREQ=WEEKLY;BYDAY=1MO' },
    { name: 'BYDAY ordinal out of range', input: 'FREQ=MONTHLY;BYDAY=6MO' },
    { name: 'BYDAY ordinal zero', input: 'FREQ=MONTHLY;BYDAY=0MO' },
    { name: 'BYMONTHDAY=0', input: 'FREQ=MONTHLY;BYMONTHDAY=0' },
    { name: 'BYMONTHDAY=32', input: 'FREQ=MONTHLY;BYMONTHDAY=32' },
    { name: 'negative BYMONTHDAY=-2 rejected in MVP subset', input: 'FREQ=MONTHLY;BYMONTHDAY=-2' },
    {
      name: 'negative BYMONTHDAY=-31 rejected in MVP subset',
      input: 'FREQ=MONTHLY;BYMONTHDAY=-31',
    },
    {
      name: 'negative BYMONTHDAY=-30,-29 rejected in MVP subset',
      input: 'FREQ=MONTHLY;BYMONTHDAY=-30,-29',
    },
    { name: 'BYMONTH=13', input: 'FREQ=YEARLY;BYMONTH=13' },
    { name: 'BYDAY and BYMONTHDAY together', input: 'FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=15' },
    { name: 'YEARLY with BYDAY but no BYMONTH', input: 'FREQ=YEARLY;BYDAY=1MO' },
    { name: 'DAILY with BYDAY', input: 'FREQ=DAILY;BYDAY=MO' },
    { name: 'duplicate key', input: 'FREQ=DAILY;INTERVAL=2;INTERVAL=3' },
    { name: 'unknown key BYHOUR', input: 'FREQ=DAILY;BYHOUR=9' },
    { name: 'unsupported BYSETPOS', input: 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1' },
    { name: 'invalid WKST', input: 'FREQ=WEEKLY;WKST=XX' },
  ];

  it.each(invalidCases)('rejects invalid rule: $name', ({ input }) => {
    expect(() => parseRRule(input)).toThrow(RRuleParseError);
    expect(() => parseRRule(input)).toThrow(RecurrenceValidationError);
  });

  it('re-throws non-RangeError exceptions during UNTIL parsing instead of hiding them', () => {
    const spy = vi.spyOn(Temporal.PlainDate, 'from').mockImplementation(() => {
      throw new ReferenceError('Simulated missing Temporal');
    });
    try {
      expect(() => parseRRule('FREQ=DAILY;UNTIL=20261231')).toThrow(ReferenceError);
    } finally {
      spy.mockRestore();
    }
  });

  it('mode: "stored" accepts INTERVAL in 1..999 for every FREQ while still rejecting >999 and malformed syntax', () => {
    expect(parseRRule('FREQ=YEARLY;INTERVAL=300;COUNT=5', { mode: 'stored' }).interval).toBe(300);
    expect(
      parseRRule('FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2', { mode: 'stored' })
        .interval,
    ).toBe(400);
    expect(parseRRule('FREQ=YEARLY;INTERVAL=999', { mode: 'stored' }).interval).toBe(999);
    expect(parseRRule('FREQ=MONTHLY;INTERVAL=999', { mode: 'stored' }).interval).toBe(999);
    expect(parseRRule('FREQ=WEEKLY;INTERVAL=999', { mode: 'stored' }).interval).toBe(999);
    expect(parseRRule('FREQ=DAILY;INTERVAL=999', { mode: 'stored' }).interval).toBe(999);

    for (const invalid of [
      'FREQ=YEARLY;INTERVAL=1000',
      'FREQ=YEARLY;INTERVAL=0',
      'FREQ=YEARLY;INTERVAL=-5',
      'FREQ=YEARLY;INTERVAL=abc',
      'NOT_AN_RRULE',
    ]) {
      expect(() => parseRRule(invalid, { mode: 'stored' })).toThrow(RRuleParseError);
    }
  });
});

describe('buildEditorRRule (canonical stored presets)', () => {
  const presetCases: ReadonlyArray<{
    readonly name: string;
    readonly preset: EditorRRulePreset;
    readonly expected: string;
  }> = [
    {
      name: 'Daily',
      preset: { preset: 'daily' },
      expected: 'FREQ=DAILY',
    },
    {
      name: 'Daily every 3 days with COUNT',
      preset: { preset: 'daily', interval: 3, count: 10 },
      expected: 'FREQ=DAILY;INTERVAL=3;COUNT=10',
    },
    {
      name: 'Weekdays (Mon-Fri)',
      preset: { preset: 'weekdays' },
      expected: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    },
    {
      name: 'Weekly on Mon/Wed/Fri',
      preset: { preset: 'weekly', byDay: ['MO', 'WE', 'FR'] },
      expected: 'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    },
    {
      name: 'Monthly on day 31 emits RFC 7529 RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_day', day: 31 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31',
    },
    {
      name: 'Monthly on day 30 emits RFC 7529 RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_day', day: 30 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=30',
    },
    {
      name: 'Monthly on day 29 emits RFC 7529 RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_day', day: 29 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=29',
    },
    {
      name: 'Monthly on day 15 unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_day', day: 15 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=15',
    },
    {
      name: 'Monthly on last day (-1) unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_day', day: -1 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=-1',
    },
    {
      name: 'Monthly implicit unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly' },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY',
    },
    {
      name: 'Monthly on last Friday unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'monthly_on_weekday', byDay: { nth: -1, weekday: 'FR' } },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYDAY=-1FR',
    },
    {
      name: 'Yearly on Feb 29 emits RFC 7529 RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'yearly_on_date', month: 2, day: 29 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
    },
    {
      name: 'Yearly on Jan 31 unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'yearly_on_date', month: 1, day: 31 },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=31',
    },
    {
      name: 'Yearly implicit unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: { preset: 'yearly' },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY',
    },
    {
      name: 'Yearly 4th Thursday of November with UNTIL unconditionally emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: {
        preset: 'yearly_on_weekday',
        month: 11,
        byDay: { nth: 4, weekday: 'TH' },
        until: pd('20301231'),
      },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;UNTIL=20301231',
    },
    {
      name: 'Custom daily never emits RSCALE/SKIP',
      preset: {
        preset: 'custom',
        freq: 'DAILY',
        interval: 4,
      },
      expected: 'FREQ=DAILY;INTERVAL=4',
    },
    {
      name: 'Custom weekly every 2 weeks on Tue/Thu with WKST=SU never emits RSCALE/SKIP',
      preset: {
        preset: 'custom',
        freq: 'WEEKLY',
        interval: 2,
        byDay: [{ weekday: 'TU' }, { weekday: 'TH' }],
        wkst: 'SU',
      },
      expected: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;WKST=SU',
    },
    {
      name: 'Custom monthly always emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: {
        preset: 'custom',
        freq: 'MONTHLY',
        interval: 3,
        byMonthDay: [31],
      },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=31',
    },
    {
      name: 'Custom yearly always emits RSCALE=GREGORIAN;SKIP=BACKWARD',
      preset: {
        preset: 'custom',
        freq: 'YEARLY',
        interval: 2,
        byMonth: [2],
        byMonthDay: [29],
      },
      expected: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=29',
    },
  ];

  it.each(presetCases)('$name', ({ preset, expected }) => {
    expect(buildEditorRRule(preset)).toBe(expected);
  });

  it('custom preset ignores runtime skip overrides (always BACKWARD for MONTHLY/YEARLY, never emitted for DAILY/WEEKLY)', () => {
    expect(
      buildEditorRRule({
        preset: 'custom',
        freq: 'MONTHLY',
        byMonthDay: [31],
        skip: 'OMIT',
      } as unknown as EditorRRulePreset),
    ).toBe('RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31');
    expect(
      buildEditorRRule({
        preset: 'custom',
        freq: 'YEARLY',
        byMonth: [2],
        byMonthDay: [29],
        skip: 'OMIT',
      } as unknown as EditorRRulePreset),
    ).toBe('RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29');
    expect(
      buildEditorRRule({
        preset: 'custom',
        freq: 'DAILY',
        interval: 2,
        skip: 'BACKWARD',
      } as unknown as EditorRRulePreset),
    ).toBe('FREQ=DAILY;INTERVAL=2');
    expect(
      buildEditorRRule({
        preset: 'custom',
        freq: 'WEEKLY',
        byDay: [{ weekday: 'MO' }],
        skip: 'BACKWARD',
      } as unknown as EditorRRulePreset),
    ).toBe('FREQ=WEEKLY;BYDAY=MO');
  });

  it('rejects impossible preset dates and out-of-bounds values', () => {
    expect(() => buildEditorRRule({ preset: 'yearly_on_date', month: 4, day: 31 })).toThrow(
      RRuleParseError,
    );
    expect(() => buildEditorRRule({ preset: 'yearly_on_date', month: 2, day: 30 })).toThrow(
      RRuleParseError,
    );
    expect(() => buildEditorRRule({ preset: 'monthly_on_day', day: -2 })).toThrow(RRuleParseError);
    expect(() => buildEditorRRule({ preset: 'daily', interval: 1000 })).toThrow(RRuleParseError);
    expect(() => buildEditorRRule({ preset: 'yearly', interval: 201 })).toThrow(RRuleParseError);
    expect(() =>
      buildEditorRRule({
        preset: 'custom',
        freq: 'MONTHLY',
        byDay: [{ nth: 1, weekday: 'MO' }],
        byMonthDay: [15],
      }),
    ).toThrow(RRuleParseError);
  });
});

describe('iterateCivilDates horizon cap, exhaustion & assertHasOccurrence', () => {
  it('raises typed RecurrenceExhaustedError (never raw RangeError) for unsatisfiable FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU from 2027', () => {
    const rule = parseRRule('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU');
    const gen = iterateCivilDates(rule, pd('2027-01-01'));
    expect(() => gen.next()).toThrow(RecurrenceExhaustedError);
  });

  it('raises RecurrenceExhaustedError for impossible Feb 31 under SKIP=OMIT', () => {
    const rule = parseRRule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=31');
    const gen = iterateCivilDates(rule, pd('2026-01-01'));
    expect(() => gen.next()).toThrow(RecurrenceExhaustedError);
  });

  it('terminates cleanly without throwing when UNTIL precedes next period', () => {
    const rule = parseRRule('FREQ=YEARLY;INTERVAL=200;BYMONTH=2;BYDAY=5MO;UNTIL=20260228');
    const yielded = [
      ...iterateCivilDates(rule, pd('2026-02-01'), {
        after: pd('2026-02-01'),
        ...(rule.until !== undefined ? { until: rule.until } : {}),
      }),
    ];
    expect(yielded).toEqual([]);
  });

  it('assertHasOccurrence rejects rules yielding no occurrence within the horizon', () => {
    expect(() =>
      assertHasOccurrence('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU', pd('2027-01-01')),
    ).toThrow(RecurrenceExhaustedError);

    expect(() =>
      assertHasOccurrence(parseRRule('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=31'), pd('2026-01-01')),
    ).toThrow(RecurrenceExhaustedError);

    expect(() =>
      assertHasOccurrence('FREQ=MONTHLY;BYMONTHDAY=31;UNTIL=20260228', pd('2026-02-01')),
    ).toThrow(RecurrenceExhaustedError);

    expect(() => assertHasOccurrence('FREQ=YEARLY;INTERVAL=300', pd('2026-01-01'))).toThrow(
      RRuleParseError,
    );
  });

  it('assertHasOccurrence enforces strict create/update interval cap for both string and ParsedRRule inputs', () => {
    expect(() => assertHasOccurrence('FREQ=YEARLY;INTERVAL=300;COUNT=5', pd('2026-02-01'))).toThrow(
      RRuleParseError,
    );

    expect(() =>
      assertHasOccurrence(
        parseRRule('FREQ=YEARLY;INTERVAL=300;COUNT=5', { mode: 'stored' }),
        pd('2026-02-01'),
      ),
    ).toThrow(RRuleParseError);

    expect(() =>
      assertHasOccurrence(
        parseRRule('FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2', { mode: 'stored' }),
        pd('2026-02-01'),
      ),
    ).toThrow(RRuleParseError);

    // At the strict cap (YEARLY INTERVAL=200), stored-parsed input is accepted
    expect(() =>
      assertHasOccurrence(
        parseRRule('FREQ=YEARLY;INTERVAL=200;COUNT=5', { mode: 'stored' }),
        pd('2026-02-01'),
      ),
    ).not.toThrow();
  });

  it('assertHasOccurrence accepts satisfiable rules (including leap-year 5th Sunday from 2028)', () => {
    expect(() =>
      assertHasOccurrence('FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU', pd('2028-01-01')),
    ).not.toThrow();
    expect(() =>
      assertHasOccurrence('FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', pd('2026-01-01')),
    ).not.toThrow();
    expect(() => assertHasOccurrence(parseRRule('FREQ=DAILY'), pd('2026-01-01'))).not.toThrow();
  });

  it('rejects invalid horizonYears (outside 1..1000, non-integers) in iterateCivilDates and assertHasOccurrence and accepts 1..1000', () => {
    const rule = parseRRule('FREQ=DAILY');
    const invalidHorizons = [
      -1,
      -100,
      0,
      1.5,
      1001,
      300_000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ];
    for (const horizonYears of invalidHorizons) {
      expect(() => iterateCivilDates(rule, pd('2026-01-01'), { horizonYears })).toThrow(
        RecurrenceValidationError,
      );
      expect(() => assertHasOccurrence(rule, pd('2026-01-01'), { horizonYears })).toThrow(
        RecurrenceValidationError,
      );
      expect(() => assertHasOccurrence('FREQ=DAILY', pd('2026-01-01'), { horizonYears })).toThrow(
        RecurrenceValidationError,
      );
    }

    for (const horizonYears of [1, 1000]) {
      expect(() => assertHasOccurrence(rule, pd('2026-01-01'), { horizonYears })).not.toThrow();
      expect(() =>
        assertHasOccurrence('FREQ=DAILY', pd('2026-01-01'), { horizonYears }),
      ).not.toThrow();
      expect(
        iterateCivilDates(rule, pd('2026-01-01'), { horizonYears }).next().value?.toString(),
      ).toBe('2026-01-01');
    }
  });

  it('defensively omits nonexistent negative days if passed programmatically (never clamps to day 1)', () => {
    const syntheticRule: ParsedRRule = {
      skip: 'OMIT',
      freq: 'MONTHLY',
      interval: 1,
      byMonthDay: [-31],
      wkst: 'MO',
      presentParts: ['FREQ', 'BYMONTHDAY'],
    };
    const gen = iterateCivilDates(syntheticRule, pd('2026-01-01'), { after: pd('2026-01-01') });
    expect(gen.next().value?.toString()).toBe('2026-03-01');
  });
});
