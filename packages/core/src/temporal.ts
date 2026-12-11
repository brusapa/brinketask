import { RecurrenceValidationError } from './errors.js';
import { validateIanaTimeZone } from './time-zone.js';

const ISO_PLAIN_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_PLAIN_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;

const DAYS_IN_MONTH: Readonly<Record<number, number>> = {
  1: 31,
  2: 28,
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

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * Pure Gregorian calendar date check (`YYYY-MM-DD`) that does not touch `Temporal` or `Date`,
 * so schema validation works even before any Temporal polyfill is loaded.
 */
export function isValidIsoPlainDateString(value: string): boolean {
  const match = ISO_PLAIN_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number.parseInt(match[1] ?? '', 10);
  const month = Number.parseInt(match[2] ?? '', 10);
  const day = Number.parseInt(match[3] ?? '', 10);
  if (month < 1 || month > 12) return false;
  const maxDay = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month] ?? 0);
  return day >= 1 && day <= maxDay;
}

/**
 * Pure wall-clock time check (`HH:MM` or `HH:MM:SS`, 00:00..23:59:59) that does not touch
 * `Temporal` or `Date`. Rejects offsets, `Z`, and fractional seconds.
 */
export function isValidIsoPlainTimeString(value: string): boolean {
  const match = ISO_PLAIN_TIME_RE.exec(value);
  if (!match) return false;
  const hour = Number.parseInt(match[1] ?? '', 10);
  const minute = Number.parseInt(match[2] ?? '', 10);
  const second = match[3] !== undefined ? Number.parseInt(match[3], 10) : 0;
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

/**
 * Parses a strict ISO civil date string (`YYYY-MM-DD`) into a `Temporal.PlainDate`.
 * Throws {@link RecurrenceValidationError} (`code: 'invalid_date'`) on invalid inputs.
 */
export function parseIsoPlainDate(value: string): Temporal.PlainDate {
  if (!isValidIsoPlainDateString(value)) {
    throw new RecurrenceValidationError(
      `Invalid civil date (expected YYYY-MM-DD), got "${value}"`,
      'invalid_date',
    );
  }
  return Temporal.PlainDate.from(value, { overflow: 'reject' });
}

/**
 * Parses a strict wall-clock time string (`HH:MM` or `HH:MM:SS`) into a `Temporal.PlainTime`.
 * Throws {@link RecurrenceValidationError} (`code: 'invalid_time'`) on invalid inputs.
 */
export function parseIsoPlainTime(value: string): Temporal.PlainTime {
  if (!isValidIsoPlainTimeString(value)) {
    throw new RecurrenceValidationError(
      `Invalid wall-clock time (expected HH:MM or HH:MM:SS), got "${value}"`,
      'invalid_time',
    );
  }
  return Temporal.PlainTime.from(value, { overflow: 'reject' });
}

/**
 * Internal wall-clock resolver for callers that have already validated `canonicalZone`
 * through {@link validateIanaTimeZone}. Not re-exported from the package root.
 */
export function resolveWallClockValidated(
  date: Temporal.PlainDate,
  time: Temporal.PlainTime,
  canonicalZone: string,
  disambiguation: 'compatible' | 'earlier' | 'later' | 'reject' = 'compatible',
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
      timeZone: canonicalZone,
    },
    { disambiguation },
  );
}

/**
 * Resolves a civil date + wall-clock time in an IANA time zone using SPEC-MVP §5.3 DST rules:
 * - Nonexistent local time (spring-forward gap): shifted forward (`disambiguation: 'compatible'`).
 * - Ambiguous local time (fall-back overlap): first instant (`disambiguation: 'compatible'`).
 */
export function resolveWallClock(
  date: Temporal.PlainDate,
  time: Temporal.PlainTime,
  timeZone: string,
): Temporal.ZonedDateTime {
  const canonicalZone = validateIanaTimeZone(timeZone);
  return resolveWallClockValidated(date, time, canonicalZone);
}

/**
 * Computes the denormalized `due_at` instant for a datetime task per DATA-MODEL.md:
 * - Pinned task (`timeZone` is non-null): resolved instant in the pinned IANA zone.
 * - Floating task (`timeZone` is `null` or `undefined`): returns `null`.
 */
export function computePinnedDueAt(
  date: Temporal.PlainDate,
  time: Temporal.PlainTime,
  timeZone: string | null | undefined,
): Temporal.Instant | null {
  if (timeZone === null || timeZone === undefined) {
    return null;
  }
  return resolveWallClock(date, time, timeZone).toInstant();
}
