/**
 * Pure civil-date RFC 5545 / RFC 7529 RRULE subset parser, validator, serializer,
 * preset builder, and occurrence generator built directly on the Temporal API
 * (no legacy `Date`, no top-level `Temporal` access).
 *
 * Implements BrinkeTask SPEC-MVP §5.4 and DECISIONS.md ("Recurrence engine"):
 * - Frequencies: DAILY, WEEKLY, MONTHLY, YEARLY with INTERVAL capped within the
 *   200-year horizon on create/update (DAILY/WEEKLY/MONTHLY in 1..999, YEARLY in 1..200)
 *   and lenient stored-rule parsing (1..999 for all FREQ) reserved for complete/skip.
 * - Calendar scaling (RFC 7529): optional RSCALE=GREGORIAN with SKIP=OMIT|BACKWARD
 *   (default OMIT). Day 29-31 clamping to the last day of the month happens ONLY
 *   when SKIP=BACKWARD; without it, standard RFC 5545 omit semantics apply.
 * - Selectors: BYDAY (weekdays or ordinal weekdays like 1MO, -1FR),
 *   BYMONTHDAY (1..31 or -1 for last day of month), BYMONTH (1..12), WKST (default MO).
 * - Bounds: COUNT (1..10000) or UNTIL (inclusive civil date YYYYMMDD, no Z, year <= 2200).
 * - Horizon cap: anchor + 200 years (default), raising RecurrenceExhaustedError for
 *   non-completion searches (`iterateCivilDates`, `assertHasOccurrence`, previews).
 */

import { RecurrenceExhaustedError, RecurrenceValidationError, RRuleParseError } from './errors.js';

export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';

export type RRuleRScale = 'GREGORIAN';

export type RRuleSkip = 'OMIT' | 'BACKWARD';

export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

/** ISO 8601 day of week: 1 = Monday .. 7 = Sunday (matches Temporal.PlainDate.dayOfWeek). */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type RRulePartKey =
  | 'RSCALE'
  | 'SKIP'
  | 'FREQ'
  | 'INTERVAL'
  | 'BYDAY'
  | 'BYMONTHDAY'
  | 'BYMONTH'
  | 'WKST'
  | 'COUNT'
  | 'UNTIL';

export const MAX_RRULE_INTERVAL = 999;
export const MAX_RRULE_COUNT = 10_000;
export const MAX_RRULE_UNTIL_YEAR = 2200;
export const DEFAULT_HORIZON_YEARS = 200;
export const MAX_HORIZON_YEARS = 1000;

/**
 * Maximum INTERVAL per FREQ so that `INTERVAL × FREQ unit` never exceeds the
 * 200-year calendar horizon (while still bounded by `MAX_RRULE_INTERVAL = 999`).
 */
export const MAX_RRULE_INTERVAL_BY_FREQ: Readonly<Record<RRuleFreq, number>> = {
  DAILY: MAX_RRULE_INTERVAL,
  WEEKLY: MAX_RRULE_INTERVAL,
  MONTHLY: MAX_RRULE_INTERVAL,
  YEARLY: DEFAULT_HORIZON_YEARS,
};

export interface ByDayRule {
  /** Optional ordinal position within month/year: 1..5 or -5..-1. Undefined = every matching weekday. */
  readonly nth?: number;
  readonly weekday: WeekdayCode;
}

export type ParseRRuleMode = 'strict' | 'stored';

export interface ParseRRuleOptions {
  /**
   * - `'strict'` (default): create/update validation; enforces per-FREQ interval caps
   *   within the 200-year horizon (`YEARLY <= 200`, others `<= 999`).
   * - `'stored'`: lenient parse path used ONLY by completion/skip (`nextOccurrence`)
   *   for already-stored rules; accepts any `INTERVAL` in `1..999` for every `FREQ`.
   */
  readonly mode?: ParseRRuleMode;
}

export interface ParsedRRule {
  readonly rscale?: RRuleRScale;
  readonly skip: RRuleSkip;
  readonly freq: RRuleFreq;
  readonly interval: number;
  readonly byDay?: readonly ByDayRule[];
  readonly byMonthDay?: readonly number[];
  readonly byMonth?: readonly number[];
  readonly wkst: WeekdayCode;
  readonly count?: number;
  readonly until?: Temporal.PlainDate;
  /**
   * Explicit RRULE part keys present in the parsed source string.
   * Used by `validateRepeatFromRule` to enforce the `repeat_from=completion` allowlist
   * even when a disallowed part matches its default (e.g. `WKST=MO`, `RSCALE=GREGORIAN;SKIP=OMIT`).
   */
  readonly presentParts: readonly RRulePartKey[];
}

const FREQ_SET = new Set<string>(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
const ALL_MONTHS: readonly number[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const MAX_DAYS_IN_GREGORIAN_MONTH: Readonly<Record<number, number>> = {
  1: 31,
  2: 29,
  3: 31,
  4: 30,
  5: 31,
  6: 30,
  7: 31,
  8: 31,
  9: 30,
  10: 31,
  11: 30,
  12: 31,
};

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

function parseBoundedPositiveInt(raw: string, key: string, max: number): number {
  if (!POSITIVE_INT_RE.test(raw)) {
    throw new RRuleParseError(`${key} must be a positive integer, got "${raw}"`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    throw new RRuleParseError(`${key} must be in 1..${max}, got "${raw}"`);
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
        throw new RRuleParseError(`Ordinal BYDAY "${token}" is not valid for FREQ=${freq}`);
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
    if (day !== -1 && (day < 1 || day > 31)) {
      throw new RRuleParseError(
        `BYMONTHDAY value must be 1..31 or -1 (last day of month), got "${token}"`,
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
  if (!match || match[1] === undefined || match[2] === undefined || match[3] === undefined) {
    throw new RRuleParseError(
      `UNTIL must be a civil date in YYYYMMDD format without time or Z, got "${raw}"`,
    );
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (year > MAX_RRULE_UNTIL_YEAR) {
    throw new RRuleParseError(`UNTIL year must be <= ${MAX_RRULE_UNTIL_YEAR}, got "${raw}"`);
  }

  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
  } catch (err) {
    if (err instanceof RangeError) {
      throw new RRuleParseError(`UNTIL is not a valid calendar date: "${raw}"`);
    }
    throw err;
  }
}

/**
 * Validates `horizonYears` as an integer in `1..MAX_HORIZON_YEARS` (`1..1000`).
 * Rejects 0, negatives, values above 1000, non-integers, NaN, Infinity, and unsafe integers
 * with {@link RecurrenceValidationError} before any Temporal arithmetic.
 */
export function validateHorizonYears(horizonYears: number): number {
  if (!Number.isSafeInteger(horizonYears) || horizonYears < 1 || horizonYears > MAX_HORIZON_YEARS) {
    throw new RecurrenceValidationError(
      `horizonYears must be an integer in 1..${MAX_HORIZON_YEARS}, got ${horizonYears}`,
      'invalid_horizon_years',
    );
  }
  return horizonYears;
}

/**
 * Parses and validates an RFC 5545 / RFC 7529 RRULE string
 * (with or without leading `RRULE:`).
 *
 * Defaults to `mode: 'strict'` (create/update validation, capping `YEARLY` intervals
 * at 200). Pass `{ mode: 'stored' }` ONLY from completion/skip (`nextOccurrence`) so
 * stored rules with intervals up to 999 end cleanly rather than throwing on strict limits.
 */
export function parseRRule(input: string, options: ParseRRuleOptions = {}): ParsedRRule {
  const mode = options.mode ?? 'strict';
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new RRuleParseError('RRULE string cannot be empty');
  }

  const body = trimmed.toUpperCase().startsWith('RRULE:') ? trimmed.slice(6).trim() : trimmed;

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
    const val = segment
      .slice(eqIdx + 1)
      .trim()
      .toUpperCase();
    if (parts.has(key)) {
      throw new RRuleParseError(`Duplicate RRULE part: "${key}"`);
    }
    parts.set(key, val);
  }

  const allowedKeys = new Set([
    'RSCALE',
    'SKIP',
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

  const rscaleRaw = parts.get('RSCALE');
  let rscale: RRuleRScale | undefined;
  if (rscaleRaw !== undefined) {
    if (rscaleRaw !== 'GREGORIAN') {
      throw new RRuleParseError(
        `Unsupported RSCALE value: "${rscaleRaw}" (only RSCALE=GREGORIAN is supported)`,
      );
    }
    rscale = 'GREGORIAN';
  }

  const skipRaw = parts.get('SKIP');
  let skip: RRuleSkip = 'OMIT';
  if (skipRaw !== undefined) {
    if (rscale === undefined) {
      throw new RRuleParseError('SKIP requires RSCALE=GREGORIAN (RFC 7529)');
    }
    if (skipRaw !== 'BACKWARD' && skipRaw !== 'OMIT') {
      throw new RRuleParseError(`Unsupported SKIP value: "${skipRaw}" (expected BACKWARD or OMIT)`);
    }
    skip = skipRaw;
  }

  const freqRaw = parts.get('FREQ');
  if (!freqRaw || !FREQ_SET.has(freqRaw)) {
    throw new RRuleParseError(
      `FREQ is required and must be DAILY, WEEKLY, MONTHLY, or YEARLY, got "${freqRaw ?? ''}"`,
    );
  }
  const freq = freqRaw as RRuleFreq;

  const intervalRaw = parts.get('INTERVAL');
  const maxInterval = mode === 'stored' ? MAX_RRULE_INTERVAL : MAX_RRULE_INTERVAL_BY_FREQ[freq];
  const interval =
    intervalRaw !== undefined ? parseBoundedPositiveInt(intervalRaw, 'INTERVAL', maxInterval) : 1;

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

  const count =
    countRaw !== undefined
      ? parseBoundedPositiveInt(countRaw, 'COUNT', MAX_RRULE_COUNT)
      : undefined;
  const until = untilRaw !== undefined ? parseUntilCivilDate(untilRaw) : undefined;

  const byDayRaw = parts.get('BYDAY');
  const byMonthDayRaw = parts.get('BYMONTHDAY');
  const byMonthRaw = parts.get('BYMONTH');

  if (
    freq === 'DAILY' &&
    (byDayRaw !== undefined || byMonthDayRaw !== undefined || byMonthRaw !== undefined)
  ) {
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

  const presentParts = [...parts.keys()] as RRulePartKey[];

  return {
    ...(rscale !== undefined ? { rscale } : {}),
    skip,
    freq,
    interval,
    wkst,
    ...(byDay !== undefined ? { byDay } : {}),
    ...(byMonthDay !== undefined ? { byMonthDay } : {}),
    ...(byMonth !== undefined ? { byMonth } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(until !== undefined ? { until } : {}),
    presentParts,
  };
}

/**
 * Serializes a {@link ParsedRRule} into canonical RFC 5545 / RFC 7529 format (without `RRULE:` prefix).
 */
export function formatRRule(rule: ParsedRRule): string {
  const parts: string[] = [];
  if (rule.skip === 'BACKWARD') {
    parts.push('RSCALE=GREGORIAN', 'SKIP=BACKWARD');
  } else if (rule.rscale === 'GREGORIAN') {
    parts.push('RSCALE=GREGORIAN');
  }
  parts.push(`FREQ=${rule.freq}`);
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
    parts.push(`BYDAY=${rule.byDay.map((d) => `${d.nth ?? ''}${d.weekday}`).join(',')}`);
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

export interface EditorRRuleBounds {
  readonly interval?: number;
  readonly count?: number;
  readonly until?: Temporal.PlainDate;
}

export type EditorRRulePreset =
  | ({ readonly preset: 'daily' } & EditorRRuleBounds)
  | ({ readonly preset: 'weekdays' } & Omit<EditorRRuleBounds, 'interval'>)
  | ({
      readonly preset: 'weekly';
      readonly byDay?: readonly WeekdayCode[];
      readonly wkst?: WeekdayCode;
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'monthly';
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'monthly_on_day';
      /** Day of month (1..31, or -1 for last day). */
      readonly day: number;
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'monthly_on_weekday';
      readonly byDay: ByDayRule;
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'yearly';
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'yearly_on_date';
      readonly month: number;
      /** Day of month (1..31, or -1 for last day). */
      readonly day: number;
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'yearly_on_weekday';
      readonly month: number;
      readonly byDay: ByDayRule;
    } & EditorRRuleBounds)
  | ({
      readonly preset: 'custom';
      readonly freq: RRuleFreq;
      readonly byDay?: readonly ByDayRule[];
      readonly byMonthDay?: readonly number[];
      readonly byMonth?: readonly number[];
      readonly wkst?: WeekdayCode;
      readonly skip?: RRuleSkip;
    } & EditorRRuleBounds);

function derivePresentParts(rule: Omit<ParsedRRule, 'presentParts'>): RRulePartKey[] {
  const keys: RRulePartKey[] = [];
  if (rule.rscale !== undefined) keys.push('RSCALE');
  if (rule.skip !== 'OMIT') keys.push('SKIP');
  keys.push('FREQ');
  if (rule.interval !== 1) keys.push('INTERVAL');
  if (rule.byMonth && rule.byMonth.length > 0) keys.push('BYMONTH');
  if (rule.byMonthDay && rule.byMonthDay.length > 0) keys.push('BYMONTHDAY');
  if (rule.byDay && rule.byDay.length > 0) keys.push('BYDAY');
  if (rule.wkst !== 'MO') keys.push('WKST');
  if (rule.count !== undefined) keys.push('COUNT');
  if (rule.until !== undefined) keys.push('UNTIL');
  return keys;
}

/**
 * Builds the canonical, interoperable RFC 5545 / RFC 7529 stored RRULE string
 * for BrinkeTask editor presets (`repeat_from=due`).
 *
 * Monthly and yearly presets unconditionally emit `RSCALE=GREGORIAN;SKIP=BACKWARD`
 * (including implicit-day `monthly` / `yearly` presets and `custom` monthly/yearly
 * presets by default) so clamping never silently drops when an anchor falls on day
 * 29–31 or Feb 29.
 */
export function buildEditorRRule(preset: EditorRRulePreset): string {
  const interval = 'interval' in preset && preset.interval !== undefined ? preset.interval : 1;
  const count = preset.count;
  const until = preset.until;

  const isYearly =
    preset.preset === 'yearly' ||
    preset.preset === 'yearly_on_date' ||
    preset.preset === 'yearly_on_weekday' ||
    (preset.preset === 'custom' && preset.freq === 'YEARLY');
  const maxInterval = isYearly ? MAX_RRULE_INTERVAL_BY_FREQ.YEARLY : MAX_RRULE_INTERVAL;

  if (!Number.isSafeInteger(interval) || interval < 1 || interval > maxInterval) {
    throw new RRuleParseError(`INTERVAL must be in 1..${maxInterval}, got ${interval}`);
  }
  if (count !== undefined && until !== undefined) {
    throw new RRuleParseError('COUNT and UNTIL are mutually exclusive in RFC 5545');
  }
  if (
    count !== undefined &&
    (!Number.isSafeInteger(count) || count < 1 || count > MAX_RRULE_COUNT)
  ) {
    throw new RRuleParseError(`COUNT must be in 1..${MAX_RRULE_COUNT}, got ${count}`);
  }
  if (until !== undefined && until.year > MAX_RRULE_UNTIL_YEAR) {
    throw new RRuleParseError(
      `UNTIL year must be <= ${MAX_RRULE_UNTIL_YEAR}, got ${until.toString()}`,
    );
  }

  let candidate: Omit<ParsedRRule, 'presentParts'>;

  switch (preset.preset) {
    case 'daily':
      candidate = {
        skip: 'OMIT',
        freq: 'DAILY',
        interval,
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'weekdays':
      candidate = {
        skip: 'OMIT',
        freq: 'WEEKLY',
        interval: 1,
        byDay: [
          { weekday: 'MO' },
          { weekday: 'TU' },
          { weekday: 'WE' },
          { weekday: 'TH' },
          { weekday: 'FR' },
        ],
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'weekly':
      candidate = {
        skip: 'OMIT',
        freq: 'WEEKLY',
        interval,
        ...(preset.byDay && preset.byDay.length > 0
          ? { byDay: preset.byDay.map((weekday) => ({ weekday })) }
          : {}),
        wkst: preset.wkst ?? 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'monthly':
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'MONTHLY',
        interval,
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'monthly_on_day': {
      if (
        !Number.isSafeInteger(preset.day) ||
        (preset.day !== -1 && (preset.day < 1 || preset.day > 31))
      ) {
        throw new RRuleParseError(
          `BYMONTHDAY value must be 1..31 or -1 (last day of month), got ${preset.day}`,
        );
      }
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'MONTHLY',
        interval,
        byMonthDay: [preset.day],
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;
    }

    case 'monthly_on_weekday':
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'MONTHLY',
        interval,
        byDay: [preset.byDay],
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'yearly':
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'YEARLY',
        interval,
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'yearly_on_date': {
      if (!Number.isSafeInteger(preset.month) || preset.month < 1 || preset.month > 12) {
        throw new RRuleParseError(`BYMONTH value must be 1..12, got ${preset.month}`);
      }
      const maxDay = MAX_DAYS_IN_GREGORIAN_MONTH[preset.month] ?? 0;
      if (
        !Number.isSafeInteger(preset.day) ||
        (preset.day !== -1 && (preset.day < 1 || preset.day > maxDay))
      ) {
        throw new RRuleParseError(
          `Day ${preset.day} is not valid for month ${preset.month} (expected 1..${maxDay} or -1)`,
        );
      }
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'YEARLY',
        interval,
        byMonth: [preset.month],
        byMonthDay: [preset.day],
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;
    }

    case 'yearly_on_weekday':
      candidate = {
        rscale: 'GREGORIAN',
        skip: 'BACKWARD',
        freq: 'YEARLY',
        interval,
        byMonth: [preset.month],
        byDay: [preset.byDay],
        wkst: 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;

    case 'custom': {
      const defaultSkip: RRuleSkip =
        preset.freq === 'MONTHLY' || preset.freq === 'YEARLY' ? 'BACKWARD' : 'OMIT';
      const skip = preset.skip ?? defaultSkip;
      candidate = {
        ...(skip === 'BACKWARD' ? { rscale: 'GREGORIAN' as const } : {}),
        skip,
        freq: preset.freq,
        interval,
        ...(preset.byMonth && preset.byMonth.length > 0 ? { byMonth: preset.byMonth } : {}),
        ...(preset.byMonthDay && preset.byMonthDay.length > 0
          ? { byMonthDay: preset.byMonthDay }
          : {}),
        ...(preset.byDay && preset.byDay.length > 0 ? { byDay: preset.byDay } : {}),
        wkst: preset.wkst ?? 'MO',
        ...(count !== undefined ? { count } : {}),
        ...(until !== undefined ? { until } : {}),
      };
      break;
    }
  }

  // Round-trip through parseRRule to guarantee every invariant holds.
  const candidateWithParts: ParsedRRule = {
    ...candidate,
    presentParts: derivePresentParts(candidate),
  };
  return formatRRule(parseRRule(formatRRule(candidateWithParts)));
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
  skip: RRuleSkip,
): Temporal.PlainDate[] {
  const daysInMonth = Temporal.PlainDate.from({ year, month, day: 1 }).daysInMonth;
  const matchedDays = new Set<number>();

  for (const rawDay of byMonthDay) {
    if (rawDay === -1) {
      matchedDays.add(daysInMonth);
    } else if (rawDay > 0) {
      if (rawDay <= daysInMonth) {
        matchedDays.add(rawDay);
      } else if (skip === 'BACKWARD') {
        // RFC 7529 SKIP=BACKWARD: clamp missing day (29-31) to the last day of the month.
        matchedDays.add(daysInMonth);
      }
      // SKIP=OMIT (RFC 5545 default): omit nonexistent calendar dates.
    } else {
      // Defensive handling if a non--1 negative day is passed programmatically: never clamp to day 1.
      const resolved = daysInMonth + 1 + rawDay;
      if (resolved >= 1) {
        matchedDays.add(resolved);
      }
    }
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
  /**
   * Optional inclusive upper bound (e.g. `rule.until`). When the next period or
   * candidate passes `until`, the generator terminates cleanly without throwing.
   */
  readonly until?: Temporal.PlainDate;
  /**
   * Calendar horizon cap in years from `anchor` (`1..MAX_HORIZON_YEARS`, default
   * `DEFAULT_HORIZON_YEARS` = 200). Exceeding this cap without reaching `until`
   * throws {@link RecurrenceExhaustedError}.
   */
  readonly horizonYears?: number;
  /** Safety limit on evaluated periods to prevent runaway loops (default 100_000). */
  readonly maxPeriods?: number;
}

/**
 * Lazily yields civil dates matching `rule`, anchored at `anchor` (`DTSTART` / `series_start`).
 *
 * Does NOT enforce `rule.count` — callers apply COUNT so both full series projection
 * and `nextOccurrence` (with `occurrence_count`) share the exact same generator.
 * Callers may pass `options.until` (e.g. `rule.until`) so finite UNTIL-bounded series
 * terminate cleanly even when trailing periods have no matching dates.
 */
export function iterateCivilDates(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  options: IterateCivilDatesOptions = {},
): Generator<Temporal.PlainDate, void, undefined> {
  const horizonYears = validateHorizonYears(options.horizonYears ?? DEFAULT_HORIZON_YEARS);
  return iterateCivilDatesImpl(rule, anchor, { ...options, horizonYears });
}

function* iterateCivilDatesImpl(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  options: IterateCivilDatesOptions & { readonly horizonYears: number },
): Generator<Temporal.PlainDate, void, undefined> {
  const { after, until, horizonYears, maxPeriods = 100_000 } = options;
  const interval = rule.interval;
  const horizonEnd = anchor.add({ years: horizonYears });

  if (until !== undefined && Temporal.PlainDate.compare(until, anchor) < 0) {
    return;
  }

  const isEligible = (candidate: Temporal.PlainDate): boolean => {
    if (Temporal.PlainDate.compare(candidate, anchor) < 0) return false;
    if (after !== undefined && Temporal.PlainDate.compare(candidate, after) <= 0) return false;
    return true;
  };

  if (rule.freq === 'DAILY') {
    const untilDays =
      until !== undefined ? anchor.until(until, { largestUnit: 'day' }).days : undefined;
    const horizonDays = anchor.until(horizonEnd, { largestUnit: 'day' }).days;

    let period = 0;
    if (after !== undefined && Temporal.PlainDate.compare(after, anchor) >= 0) {
      const daysDiff = anchor.until(after, { largestUnit: 'day' }).days;
      period = Math.floor(daysDiff / interval);
    }

    for (let step = 0; step < maxPeriods; step++, period++) {
      const daysOffset = period * interval;
      if (untilDays !== undefined && daysOffset > untilDays) {
        return;
      }
      if (daysOffset > horizonDays) {
        throw new RecurrenceExhaustedError(
          `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
        );
      }
      const candidate = anchor.add({ days: daysOffset });
      if (isEligible(candidate)) {
        yield candidate;
      }
    }
    throw new RecurrenceExhaustedError(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  if (rule.freq === 'WEEKLY') {
    const wkstIso = WEEKDAY_TO_ISO[rule.wkst];
    const anchorOffsetFromWkst = (anchor.dayOfWeek - wkstIso + 7) % 7;
    const baseWeekStart = anchor.subtract({ days: anchorOffsetFromWkst });
    const untilDays =
      until !== undefined ? baseWeekStart.until(until, { largestUnit: 'day' }).days : undefined;
    const horizonDays = baseWeekStart.until(horizonEnd, { largestUnit: 'day' }).days;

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
      const weekStartOffset = period * interval * 7;
      if (untilDays !== undefined && weekStartOffset > untilDays) {
        return;
      }
      if (weekStartOffset > horizonDays) {
        throw new RecurrenceExhaustedError(
          `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
        );
      }
      for (const offset of sortedDayOffsets) {
        const totalOffset = weekStartOffset + offset;
        if (untilDays !== undefined && totalOffset > untilDays) {
          return;
        }
        if (totalOffset > horizonDays) {
          throw new RecurrenceExhaustedError(
            `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
          );
        }
        const candidate = baseWeekStart.add({ days: totalOffset });
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
    throw new RecurrenceExhaustedError(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  if (rule.freq === 'MONTHLY') {
    const startMonthIndex = anchor.year * 12 + (anchor.month - 1);
    const untilMonthIndex = until !== undefined ? until.year * 12 + (until.month - 1) : undefined;
    const horizonMonthIndex = horizonEnd.year * 12 + (horizonEnd.month - 1);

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
      if (untilMonthIndex !== undefined && monthIndex > untilMonthIndex) {
        return;
      }
      if (monthIndex > horizonMonthIndex) {
        throw new RecurrenceExhaustedError(
          `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
        );
      }
      const year = Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;

      const candidates =
        rule.byDay && rule.byDay.length > 0
          ? monthDaysByWeekday(year, month, rule.byDay)
          : monthDaysByMonthDay(year, month, rule.byMonthDay ?? [anchor.day], rule.skip);

      for (const candidate of candidates) {
        if (until !== undefined && Temporal.PlainDate.compare(candidate, until) > 0) {
          return;
        }
        if (Temporal.PlainDate.compare(candidate, horizonEnd) > 0) {
          throw new RecurrenceExhaustedError(
            `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
          );
        }
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
    throw new RecurrenceExhaustedError(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
  }

  // YEARLY:
  // - If BYMONTH is present, expand those months.
  // - Else if BYMONTHDAY is present (without BYMONTH), RFC 5545 expands across all 12 months.
  // - Else default to the anchor's month.
  const months =
    rule.byMonth && rule.byMonth.length > 0
      ? rule.byMonth
      : rule.byMonthDay && rule.byMonthDay.length > 0
        ? ALL_MONTHS
        : [anchor.month];

  let period = 0;
  if (after !== undefined && after.year > anchor.year) {
    period = Math.floor((after.year - anchor.year) / interval);
  }

  for (let step = 0; step < maxPeriods; step++, period++) {
    const year = anchor.year + period * interval;
    if (until !== undefined && year > until.year) {
      return;
    }
    if (year > horizonEnd.year) {
      throw new RecurrenceExhaustedError(
        `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
      );
    }
    for (const month of months) {
      if (until !== undefined && year === until.year && month > until.month) {
        return;
      }
      const candidates =
        rule.byDay && rule.byDay.length > 0
          ? monthDaysByWeekday(year, month, rule.byDay)
          : monthDaysByMonthDay(year, month, rule.byMonthDay ?? [anchor.day], rule.skip);

      for (const candidate of candidates) {
        if (until !== undefined && Temporal.PlainDate.compare(candidate, until) > 0) {
          return;
        }
        if (Temporal.PlainDate.compare(candidate, horizonEnd) > 0) {
          throw new RecurrenceExhaustedError(
            `Recurrence exceeded calendar horizon of ${horizonYears} years from ${anchor.toString()}`,
          );
        }
        if (isEligible(candidate)) {
          yield candidate;
        }
      }
    }
  }
  throw new RecurrenceExhaustedError(`Recurrence exceeded safety cap of ${maxPeriods} periods`);
}

export interface AssertHasOccurrenceOptions {
  /** Calendar horizon cap in years (`1..MAX_HORIZON_YEARS`, default `DEFAULT_HORIZON_YEARS` = 200). */
  readonly horizonYears?: number;
  readonly maxPeriods?: number;
}

/**
 * Create/update-time validation helper: enforces the strict per-frequency interval cap
 * (`rule.interval <= MAX_RRULE_INTERVAL_BY_FREQ[rule.freq]`, for both string and
 * `ParsedRRule` inputs) and verifies that `rule` produces at least one civil occurrence
 * on or after `anchor` within the calendar horizon (and on or before `UNTIL`, if set).
 *
 * Throws {@link RecurrenceValidationError} if `horizonYears` is out of `1..1000`,
 * {@link RRuleParseError} if a string rule fails parsing or a `ParsedRRule` violates the
 * strict create/update interval cap, or {@link RecurrenceExhaustedError} if no occurrence
 * exists within the horizon.
 */
export function assertHasOccurrence(
  rule: ParsedRRule | string,
  anchor: Temporal.PlainDate,
  options: AssertHasOccurrenceOptions = {},
): void {
  const horizonYears = validateHorizonYears(options.horizonYears ?? DEFAULT_HORIZON_YEARS);
  const parsed = typeof rule === 'string' ? parseRRule(rule) : rule;
  const maxInterval = MAX_RRULE_INTERVAL_BY_FREQ[parsed.freq];
  if (
    !Number.isSafeInteger(parsed.interval) ||
    parsed.interval < 1 ||
    parsed.interval > maxInterval
  ) {
    throw new RRuleParseError(
      `INTERVAL must be in 1..${maxInterval} for FREQ=${parsed.freq}, got "${parsed.interval}"`,
    );
  }
  const gen = iterateCivilDates(parsed, anchor, {
    ...(parsed.until !== undefined ? { until: parsed.until } : {}),
    horizonYears,
    ...(options.maxPeriods !== undefined ? { maxPeriods: options.maxPeriods } : {}),
  });
  const first = gen.next();
  if (first.done || first.value === undefined) {
    throw new RecurrenceExhaustedError(
      `Recurrence rule "${formatRRule(parsed)}" yields no occurrence on or after ${anchor.toString()}${
        parsed.until !== undefined ? ` on or before UNTIL=${parsed.until.toString()}` : ''
      }`,
    );
  }
}
