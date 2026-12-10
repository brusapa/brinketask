/**
 * Pure civil-date RFC 5545 RRULE subset parser, validator, serializer, and
 * occurrence generator built directly on the Temporal API (no legacy `Date`).
 *
 * Implements BrinkeTask SPEC-MVP §5.4:
 * - Frequencies: DAILY, WEEKLY, MONTHLY, YEARLY with INTERVAL >= 1.
 * - Selectors: BYDAY (weekdays or ordinal weekdays like 1MO, -1FR),
 *   BYMONTHDAY (1..31 with TickTick end-of-month clamping and no drift, or -31..-1),
 *   BYMONTH (1..12), WKST (default MO).
 * - Bounds: COUNT (positive integer) or UNTIL (inclusive civil date YYYYMMDD, no Z).
 */

export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

/** ISO 8601 day of week: 1 = Monday .. 7 = Sunday (matches Temporal.PlainDate.dayOfWeek). */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface ByDayRule {
  /** Optional ordinal position within month/year: 1..5 or -5..-1. Undefined = every matching weekday. */
  readonly nth?: number;
  readonly weekday: WeekdayCode;
}

export interface ParsedRRule {
  readonly freq: RRuleFreq;
  readonly interval: number;
  readonly byDay?: readonly ByDayRule[];
  readonly byMonthDay?: readonly number[];
  readonly byMonth?: readonly number[];
  readonly wkst: WeekdayCode;
  readonly count?: number;
  readonly until?: Temporal.PlainDate;
}

export class RRuleParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RRuleParseError';
  }
}

const FREQ_SET = new Set<string>(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

export const WEEKDAY_TO_ISO: Readonly<Record<WeekdayCode, IsoWeekday>> = {
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
  SU: 7,
};

export const ISO_TO_WEEKDAY: Readonly<Record<IsoWeekday, WeekdayCode>> = {
  1: 'MO',
  2: 'TU',
  3: 'WE',
  4: 'TH',
  5: 'FR',
  6: 'SA',
  7: 'SU',
};

const BYDAY_RE = /^([+-]?[1-5])?(MO|TU|WE|TH|FR|SA|SU)$/;
const UNTIL_CIVIL_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const SIGNED_INT_RE = /^[+-]?\d+$/;

function isWeekdayCode(value: string): value is WeekdayCode {
  return Object.prototype.hasOwnProperty.call(WEEKDAY_TO_ISO, value);
}

function parsePositiveInt(raw: string, key: string): number {
  if (!POSITIVE_INT_RE.test(raw)) {
    throw new RRuleParseError(`${key} must be a positive integer, got "${raw}"`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new RRuleParseError(`${key} out of range: "${raw}"`);
  }
  return parsed;
}

function parseByDay(raw: string, freq: RRuleFreq): ByDayRule[] {
  const tokens = raw.split(',');
  if (tokens.length === 0 || tokens.some((t) => t.length === 0)) {
    throw new RRuleParseError(`Invalid BYDAY value: "${raw}"`);
  }
  const seen = new Set<string>();
  const result: ByDayRule[] = [];

  for (const token of tokens) {
    const match = BYDAY_RE.exec(token);
    if (!match) {
      throw new RRuleParseError(`Invalid BYDAY token: "${token}"`);
    }
    const nthRaw = match[1];
    const weekday = match[2] as WeekdayCode;

    let nth: number | undefined;
    if (nthRaw !== undefined) {
      if (freq === 'DAILY' || freq === 'WEEKLY') {
        throw new RRuleParseError(
          `Ordinal BYDAY "${token}" is not valid for FREQ=${freq}`,
        );
      }
      nth = Number.parseInt(nthRaw, 10);
      if (nth === 0 || nth < -5 || nth > 5) {
        throw new RRuleParseError(`BYDAY ordinal out of range (-5..5, non-zero): "${token}"`);
      }
    }

    const dedupeKey = `${nth ?? ''}${weekday}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      result.push(nth !== undefined ? { nth, weekday } : { weekday });
    }
  }

  return result;
}

function parseByMonthDay(raw: string): number[] {
  const tokens = raw.split(',');
  if (tokens.length === 0 || tokens.some((t) => t.length === 0)) {
    throw new RRuleParseError(`Invalid BYMONTHDAY value: "${raw}"`);
  }
  const seen = new Set<number>();
  const result: number[] = [];

  for (const token of tokens) {
    if (!SIGNED_INT_RE.test(token)) {
      throw new RRuleParseError(`Invalid BYMONTHDAY token: "${token}"`);
    }
    const day = Number.parseInt(token, 10);
    if (day === 0 || day < -31 || day > 31) {
      throw new RRuleParseError(
        `BYMONTHDAY value must be in -31..-1 or 1..31, got "${token}"`,
      );
    }
    if (!seen.has(day)) {
      seen.add(day);
      result.push(day);
    }
  }

  return result;
}

function parseByMonth(raw: string): number[] {
  const tokens = raw.split(',');
  if (tokens.length === 0 || tokens.some((t) => t.length === 0)) {
    throw new RRuleParseError(`Invalid BYMONTH value: "${raw}"`);
  }
  const seen = new Set<number>();
  const result: number[] = [];

  for (const token of tokens) {
    if (!POSITIVE_INT_RE.test(token)) {
      throw new RRuleParseError(`Invalid BYMONTH token: "${token}"`);
    }
    const month = Number.parseInt(token, 10);
    if (month < 1 || month > 12) {
      throw new RRuleParseError(`BYMONTH value must be 1..12, got "${token}"`);
    }
    if (!seen.has(month)) {
      seen.add(month);
      result.push(month);
    }
  }

  return result.sort((a, b) => a - b);
}

function parseUntilCivilDate(raw: string): Temporal.PlainDate {
  const match = UNTIL_CIVIL_DATE_RE.exec(raw);
  if (!match) {
    throw new RRuleParseError(
      `UNTIL must be a civil date in YYYYMMDD format without time or Z, got "${raw}"`,
    );
  }
  const year = Number.parseInt(match[1]!, 10);
  const month = Number.parseInt(match[2]!, 10);
  const day = Number.parseInt(match[3]!, 10);

  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
  } catch {
    throw new RRuleParseError(`UNTIL is not a valid calendar date: "${raw}"`);
  }
}

/**
 * Parses and strictly validates an RFC 5545 RRULE string (with or without leading `RRULE:`).
 */
export function parseRRule(input: string): ParsedRRule {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new RRuleParseError('RRULE string cannot be empty');
  }

  const body = trimmed.toUpperCase().startsWith('RRULE:')
    ? trimmed.slice(6).trim()
    : trimmed;

  if (body.length === 0) {
    throw new RRuleParseError('RRULE body cannot be empty');
  }

  const parts = new Map<string, string>();
  for (const segment of body.split(';')) {
    if (segment.length === 0) {
      throw new RRuleParseError(`Empty segment in RRULE: "${input}"`);
    }
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0 || eqIdx === segment.length - 1) {
      throw new RRuleParseError(`Malformed RRULE part: "${segment}"`);
    }
    const key = segment.slice(0, eqIdx).trim().toUpperCase();
    const val = segment.slice(eqIdx + 1).trim().toUpperCase();
    if (parts.has(key)) {
      throw new RRuleParseError(`Duplicate RRULE part: "${key}"`);
    }
    parts.set(key, val);
  }

  const allowedKeys = new Set([
    'FREQ',
    'INTERVAL',
    'BYDAY',
    'BYMONTHDAY',
    'BYMONTH',
    'WKST',
    'COUNT',
    'UNTIL',
  ]);
  for (const key of parts.keys()) {
    if (!allowedKeys.has(key)) {
      throw new RRuleParseError(`Unsupported RRULE part: "${key}"`);
    }
  }

  const freqRaw = parts.get('FREQ');
  if (!freqRaw || !FREQ_SET.has(freqRaw)) {
    throw new RRuleParseError(
      `FREQ is required and must be DAILY, WEEKLY, MONTHLY, or YEARLY, got "${freqRaw ?? ''}"`,
    );
  }
  const freq = freqRaw as RRuleFreq;

  const intervalRaw = parts.get('INTERVAL');
  const interval = intervalRaw !== undefined ? parsePositiveInt(intervalRaw, 'INTERVAL') : 1;

  const wkstRaw = parts.get('WKST');
  let wkst: WeekdayCode = 'MO';
  if (wkstRaw !== undefined) {
    if (!isWeekdayCode(wkstRaw)) {
      throw new RRuleParseError(`Invalid WKST value: "${wkstRaw}"`);
    }
    wkst = wkstRaw;
  }

  const countRaw = parts.get('COUNT');
  const untilRaw = parts.get('UNTIL');
  if (countRaw !== undefined && untilRaw !== undefined) {
    throw new RRuleParseError('COUNT and UNTIL are mutually exclusive in RFC 5545');
  }

  const count = countRaw !== undefined ? parsePositiveInt(countRaw, 'COUNT') : undefined;
  const until = untilRaw !== undefined ? parseUntilCivilDate(untilRaw) : undefined;

  const byDayRaw = parts.get('BYDAY');
  const byMonthDayRaw = parts.get('BYMONTHDAY');
  const byMonthRaw = parts.get('BYMONTH');

  if (freq === 'DAILY' && (byDayRaw !== undefined || byMonthDayRaw !== undefined || byMonthRaw !== undefined)) {
    throw new RRuleParseError('FREQ=DAILY does not support BYDAY, BYMONTHDAY, or BYMONTH');
  }
  if (freq === 'WEEKLY' && (byMonthDayRaw !== undefined || byMonthRaw !== undefined)) {
    throw new RRuleParseError('FREQ=WEEKLY does not support BYMONTHDAY or BYMONTH');
  }
  if (freq === 'MONTHLY' && byMonthRaw !== undefined) {
    throw new RRuleParseError('FREQ=MONTHLY does not support BYMONTH');
  }
  if (freq === 'YEARLY' && byDayRaw !== undefined && byMonthRaw === undefined) {
    throw new RRuleParseError('FREQ=YEARLY with BYDAY requires BYMONTH');
  }
  if (byDayRaw !== undefined && byMonthDayRaw !== undefined) {
    throw new RRuleParseError('BYDAY and BYMONTHDAY cannot be combined in the same rule');
  }

  const byDay = byDayRaw !== undefined ? parseByDay(byDayRaw, freq) : undefined;
  const byMonthDay = byMonthDayRaw !== undefined ? parseByMonthDay(byMonthDayRaw) : undefined;
  const byMonth = byMonthRaw !== undefined ? parseByMonth(byMonthRaw) : undefined;

  return {
    freq,
    interval,
    wkst,
    ...(byDay !== undefined ? { byDay } : {}),
    ...(byMonthDay !== undefined ? { byMonthDay } : {}),
    ...(byMonth !== undefined ? { byMonth } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(until !== undefined ? { until } : {}),
  };
}

/**
 * Serializes a ParsedRRule into canonical RFC 5545 format (without `RRULE:` prefix).
 */
export function formatRRule(rule: ParsedRRule): string {
  const parts: string[] = [`FREQ=${rule.freq}`];
  if (rule.interval !== 1) {
    parts.push(`INTERVAL=${rule.interval}`);
  }
  if (rule.byMonth && rule.byMonth.length > 0) {
    parts.push(`BYMONTH=${rule.byMonth.join(',')}`);
  }
  if (rule.byMonthDay && rule.byMonthDay.length > 0) {
    parts.push(`BYMONTHDAY=${rule.byMonthDay.join(',')}`);
  }
  if (rule.byDay && rule.byDay.length > 0) {
    parts.push(
      `BYDAY=${rule.byDay.map((d) => `${d.nth ?? ''}${d.weekday}`).join(',')}`,
    );
  }
  if (rule.wkst !== 'MO') {
    parts.push(`WKST=${rule.wkst}`);
  }
  if (rule.count !== undefined) {
    parts.push(`COUNT=${rule.count}`);
  }
  if (rule.until !== undefined) {
    const y = String(rule.until.year).padStart(4, '0');
    const m = String(rule.until.month).padStart(2, '0');
    const d = String(rule.until.day).padStart(2, '0');
    parts.push(`UNTIL=${y}${m}${d}`);
  }
  return parts.join(';');
}

function monthDaysByWeekday(
  year: number,
  month: number,
  byDay: readonly ByDayRule[],
): Temporal.PlainDate[] {
  const firstOfMonth = Temporal.PlainDate.from({ year, month, day: 1 });
  const daysInMonth = firstOfMonth.daysInMonth;
  const matchedDays = new Set<number>();

  for (const entry of byDay) {
    const targetIso = WEEKDAY_TO_ISO[entry.weekday];
    const firstMatchDay = 1 + ((targetIso - firstOfMonth.dayOfWeek + 7) % 7);
    const occurrences: number[] = [];
    for (let d = firstMatchDay; d <= daysInMonth; d += 7) {
      occurrences.push(d);
    }

    if (entry.nth === undefined) {
      for (const d of occurrences) {
        matchedDays.add(d);
      }
    } else if (entry.nth > 0) {
      const picked = occurrences[entry.nth - 1];
      if (picked !== undefined) {
        matchedDays.add(picked);
      }
    } else {
      const picked = occurrences[occurrences.length + entry.nth];
      if (picked !== undefined) {
        matchedDays.add(picked);
      }
    }
  }

  return [...matchedDays]
    .sort((a, b) => a - b)
    .map((day) => Temporal.PlainDate.from({ year, month, day }));
}

function monthDaysByMonthDay(
  year: number,
  month: number,
  byMonthDay: readonly number[],
): Temporal.PlainDate[] {
  const daysInMonth = Temporal.PlainDate.from({ year, month, day: 1 }).daysInMonth;
  const matchedDays = new Set<number>();

  for (const rawDay of byMonthDay) {
    // TickTick day-31 rule: clamp positive days > daysInMonth to the last day of the month,
    // computed from the rule itself so subsequent months never drift.
    const resolved =
      rawDay > 0
        ? Math.min(rawDay, daysInMonth)
        : Math.max(1, daysInMonth + 1 + rawDay);
    matchedDays.add(resolved);
  }

  return [...matchedDays]
    .sort((a, b) => a - b)
    .map((day) => Temporal.PlainDate.from({ year, month, day }));
}

export interface IterateCivilDatesOptions {
  /**
   * Optional lower bound (exclusive): fast-forwards the period counter so only
   * dates strictly after `after` (and >= `anchor`) are yielded.
   */
  readonly after?: Temporal.PlainDate;
  /** Safety limit on empty/evaluated periods to prevent runaway loops (default 100_000). */
  readonly maxPeriods?: number;
}

/**
 * Lazily yields civil dates matching `rule`, anchored at `anchor` (DTSTART / series_start).
 *
 * Does NOT enforce `rule.count` or `rule.until` — callers apply those bounds so
 * both full series projection and `nextOccurrence` (with `occurrence_count`) share
 * the exact same generator without re-iterating from `series_start`.
 */
export function* iterateCivilDates(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  options: IterateCivilDatesOptions = {},
): Generator<Temporal.PlainDate, void, undefined> {
  const { after, maxPeriods = 100_000 } = options;
  const interval = rule.interval;

  const isEligible = (candidate: Temporal.PlainDate): boolean => {
    if (Temporal.PlainDate.compare(candidate, anchor) < 0) return false;
    if (after !== undefined && Temporal.PlainDate.compare(candidate, after) <= 0) return false;
    return true;
  };

  if (rule.freq === 'DAILY') {
    let period = 0;
    if (after !== undefined && Temporal.PlainDate.compare(after, anchor) >= 0) {
      const daysDiff = anchor.until(after, { largestUnit: 'day' }).days;
      period = Math.floor(daysDiff / interval);
    }
    for (let step = 0; step < maxPeriods; step++, period++) {
      const candidate = anchor.add({ days: period * interval });
      if (isEligible(candidate)) {
        yield candidate;
      }
    }
    throw new Error(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  if (rule.freq === 'WEEKLY') {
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

    let period = 0;
    if (after !== undefined && Temporal.PlainDate.compare(after, baseWeekStart) >= 0) {
      const daysDiff = baseWeekStart.until(after, { largestUnit: 'day' }).days;
      period = Math.floor(Math.floor(daysDiff / 7) / interval);
    }

    for (let step = 0; step < maxPeriods; step++, period++) {
      const weekStart = baseWeekStart.add({ days: period * interval * 7 });
      for (const offset of sortedDayOffsets) {
        const candidate = weekStart.add({ days: offset });
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
    throw new Error(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  if (rule.freq === 'MONTHLY') {
    const startMonthIndex = anchor.year * 12 + (anchor.month - 1);
    let period = 0;
    if (after !== undefined && Temporal.PlainDate.compare(after, anchor) >= 0) {
      const afterMonthIndex = after.year * 12 + (after.month - 1);
      const monthsDiff = afterMonthIndex - startMonthIndex;
      if (monthsDiff > 0) {
        period = Math.floor(monthsDiff / interval);
      }
    }

    for (let step = 0; step < maxPeriods; step++, period++) {
      const monthIndex = startMonthIndex + period * interval;
      const year = Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;

      const candidates =
        rule.byDay && rule.byDay.length > 0
          ? monthDaysByWeekday(year, month, rule.byDay)
          : monthDaysByMonthDay(year, month, rule.byMonthDay ?? [anchor.day]);

      for (const candidate of candidates) {
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
    throw new Error(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  // YEARLY
  const months = rule.byMonth && rule.byMonth.length > 0 ? rule.byMonth : [anchor.month];
  let period = 0;
  if (after !== undefined && after.year > anchor.year) {
    period = Math.floor((after.year - anchor.year) / interval);
  }

  for (let step = 0; step < maxPeriods; step++, period++) {
    const year = anchor.year + period * interval;
    for (const month of months) {
      const candidates =
        rule.byDay && rule.byDay.length > 0
          ? monthDaysByWeekday(year, month, rule.byDay)
          : monthDaysByMonthDay(year, month, rule.byMonthDay ?? [anchor.day]);

      for (const candidate of candidates) {
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
  }
  throw new Error(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
}
