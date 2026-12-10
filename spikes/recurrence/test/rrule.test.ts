import { describe, expect, it } from 'vitest';
import { formatRRule, parseRRule, RRuleParseError } from '../src/rrule.ts';

describe('parseRRule & formatRRule', () => {
  const validCases: ReadonlyArray<{
    readonly name: string;
    readonly input: string;
    readonly canonical: string;
  }> = [
    { name: 'daily default', input: 'FREQ=DAILY', canonical: 'FREQ=DAILY' },
    { name: 'daily with RRULE: prefix', input: 'RRULE:FREQ=DAILY;INTERVAL=3', canonical: 'FREQ=DAILY;INTERVAL=3' },
    { name: 'case-insensitive input', input: 'freq=weekly;byday=mo,we,fr', canonical: 'FREQ=WEEKLY;BYDAY=MO,WE,FR' },
    { name: 'weekly with interval and WKST', input: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU', canonical: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU' },
    { name: 'monthly day 31', input: 'FREQ=MONTHLY;BYMONTHDAY=31', canonical: 'FREQ=MONTHLY;BYMONTHDAY=31' },
    { name: 'monthly last day', input: 'FREQ=MONTHLY;BYMONTHDAY=-1', canonical: 'FREQ=MONTHLY;BYMONTHDAY=-1' },
    { name: 'monthly Nth weekday', input: 'FREQ=MONTHLY;BYDAY=2TU', canonical: 'FREQ=MONTHLY;BYDAY=2TU' },
    { name: 'monthly last Friday', input: 'FREQ=MONTHLY;BYDAY=-1FR', canonical: 'FREQ=MONTHLY;BYDAY=-1FR' },
    { name: 'yearly with BYMONTH and ordinal BYDAY', input: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', canonical: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH' },
    { name: 'count bound', input: 'FREQ=DAILY;COUNT=10', canonical: 'FREQ=DAILY;COUNT=10' },
    { name: 'until civil date bound', input: 'FREQ=DAILY;UNTIL=20261231', canonical: 'FREQ=DAILY;UNTIL=20261231' },
    { name: 'interval=1 omitted in canonical', input: 'FREQ=DAILY;INTERVAL=1', canonical: 'FREQ=DAILY' },
    { name: 'wkst=MO omitted in canonical', input: 'FREQ=WEEKLY;WKST=MO;BYDAY=MO', canonical: 'FREQ=WEEKLY;BYDAY=MO' },
  ];

  it.each(validCases)('parses and formats: $name', ({ input, canonical }) => {
    const parsed = parseRRule(input);
    expect(formatRRule(parsed)).toBe(canonical);
    // Round-trip stability
    expect(formatRRule(parseRRule(canonical))).toBe(canonical);
  });

  const invalidCases: ReadonlyArray<{ readonly name: string; readonly input: string }> = [
    { name: 'empty string', input: '' },
    { name: 'missing FREQ', input: 'INTERVAL=2' },
    { name: 'unsupported FREQ=HOURLY', input: 'FREQ=HOURLY' },
    { name: 'INTERVAL=0', input: 'FREQ=DAILY;INTERVAL=0' },
    { name: 'negative INTERVAL', input: 'FREQ=DAILY;INTERVAL=-2' },
    { name: 'COUNT=0', input: 'FREQ=DAILY;COUNT=0' },
    { name: 'COUNT and UNTIL together', input: 'FREQ=DAILY;COUNT=5;UNTIL=20261231' },
    { name: 'UNTIL with Z timestamp', input: 'FREQ=DAILY;UNTIL=20261231T235959Z' },
    { name: 'UNTIL invalid calendar date', input: 'FREQ=DAILY;UNTIL=20260230' },
    { name: 'ordinal BYDAY on WEEKLY', input: 'FREQ=WEEKLY;BYDAY=1MO' },
    { name: 'BYDAY ordinal out of range', input: 'FREQ=MONTHLY;BYDAY=6MO' },
    { name: 'BYDAY ordinal zero', input: 'FREQ=MONTHLY;BYDAY=0MO' },
    { name: 'BYMONTHDAY=0', input: 'FREQ=MONTHLY;BYMONTHDAY=0' },
    { name: 'BYMONTHDAY=32', input: 'FREQ=MONTHLY;BYMONTHDAY=32' },
    { name: 'BYMONTH=13', input: 'FREQ=YEARLY;BYMONTH=13' },
    { name: 'BYDAY and BYMONTHDAY together', input: 'FREQ=MONTHLY;BYDAY=1MO;BYMONTHDAY=15' },
    { name: 'YEARLY with BYDAY but no BYMONTH', input: 'FREQ=YEARLY;BYDAY=1MO' },
    { name: 'DAILY with BYDAY', input: 'FREQ=DAILY;BYDAY=MO' },
    { name: 'duplicate key', input: 'FREQ=DAILY;INTERVAL=2;INTERVAL=3' },
    { name: 'unknown key', input: 'FREQ=DAILY;BYHOUR=9' },
    { name: 'invalid WKST', input: 'FREQ=WEEKLY;WKST=XX' },
  ];

  it.each(invalidCases)('rejects invalid rule: $name', ({ input }) => {
    expect(() => parseRRule(input)).toThrow(RRuleParseError);
  });
});
