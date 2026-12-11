import { RecurrenceValidationError } from './errors.js';

/** Named IANA time zone identifiers (no numeric offsets or surrounding whitespace). */
const IANA_TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** Fixed-offset identifiers: `+01:00`, `-0530`, `Z`, `Etc/GMT±N`, and `GMT±N`. */
const FIXED_OFFSET_PATTERN = /^(?:[+-]\d{2}(?::?\d{2}){0,2}(?:\.\d+)?|z|(?:etc\/)?gmt[+-]\d+)$/i;

/** Named UTC aliases normalized unconditionally to `UTC`. */
const UTC_ALIASES: ReadonlySet<string> = new Set([
  'utc',
  'etc/utc',
  'etc/uct',
  'etc/universal',
  'etc/zulu',
  'etc/gmt',
  'etc/gmt0',
  'gmt',
  'gmt0',
  'greenwich',
  'uct',
  'universal',
  'zulu',
]);

/**
 * Validates and normalizes an IANA time zone that follows a region's civil time (for example
 * `Europe/Madrid`) or `UTC`.
 *
 * - Rejects empty strings, unknown identifiers, fixed numeric offsets (`+01:00`, `-0530`, `Z`),
 *   and `Etc/GMT±N` / `GMT±N` fixed-offset aliases by returning `null`.
 * - Maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, etc.) to `UTC`.
 * - Resolves IANA links to their primary identifier where the runtime allows it (`US/Eastern` →
 *   `America/New_York`) and normalizes letter casing (`europe/madrid` → `Europe/Madrid`).
 */
export function normalizeRegionTimeZone(value: string): string | null {
  const id = value.trim();
  if (id === '' || !IANA_TIME_ZONE_PATTERN.test(id) || FIXED_OFFSET_PATTERN.test(id)) {
    return null;
  }
  if (UTC_ALIASES.has(id.toLowerCase())) {
    return 'UTC';
  }
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en', { timeZone: id }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
  if (
    resolved === '' ||
    resolved.startsWith('+') ||
    resolved.startsWith('-') ||
    FIXED_OFFSET_PATTERN.test(resolved)
  ) {
    return null;
  }
  if (UTC_ALIASES.has(resolved.toLowerCase())) {
    return 'UTC';
  }
  return resolved;
}

/**
 * Throwing domain wrapper around {@link normalizeRegionTimeZone}.
 * Throws {@link RecurrenceValidationError} (`code: 'invalid_time_zone'`) when invalid.
 */
export function validateIanaTimeZone(timeZone: string): string {
  const normalized = normalizeRegionTimeZone(timeZone);
  if (normalized === null) {
    throw new RecurrenceValidationError(
      `Time zone must be a regional IANA identifier or "UTC" (fixed offsets and Etc/GMT±N aliases are not allowed), got "${timeZone}"`,
      'invalid_time_zone',
    );
  }
  return normalized;
}

/**
 * Resolves the effective normalized IANA time zone for a task: pinned zone if set,
 * otherwise the user's profile zone. Both inputs are validated through
 * {@link normalizeRegionTimeZone}.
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
