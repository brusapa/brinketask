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
 * Explicit CLDR-legacy → IANA-primary table applied after `Intl.DateTimeFormat`
 * resolution. V8/ICU may return CLDR canonical ids (such as `Asia/Calcutta` or
 * `Europe/Kiev`), whereas BrinkeTask stores IANA primary ids independently of
 * the runtime's ICU data.
 */
const CLDR_LEGACY_TO_IANA_PRIMARY: Readonly<Record<string, string>> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

let supportedTimeZonesCache: ReadonlySet<string> | undefined;

function supportedPrimaryTimeZones(): ReadonlySet<string> {
  supportedTimeZonesCache ??= new Set(Intl.supportedValuesOf('timeZone'));
  return supportedTimeZonesCache;
}

/**
 * Memoization cache from trimmed lowercase input to canonical IANA primary id.
 * Only valid Temporal-verified regional zones are cached (~600 valid names in tzdb),
 * so the cache stays small and bounded even under untrusted API inputs.
 */
const NORMALIZED_ZONE_CACHE = new Map<string, string>();

/**
 * Validates and normalizes an IANA time zone that follows a region's civil time (for example
 * `Europe/Madrid`) or `UTC`.
 *
 * - Rejects empty strings, unknown identifiers, fixed numeric offsets (`+01:00`, `-0530`, `Z`),
 *   `Etc/GMT±N` / `GMT±N` fixed-offset aliases, and identifiers outside the supported primary
 *   zone set or rejected by `Temporal` (such as `SystemV/EST5`) by returning `null`.
 * - Maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, etc.) to `UTC`.
 * - Resolves IANA links and CLDR legacy aliases to their IANA primary identifier (`US/Eastern` →
 *   `America/New_York`, `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`) and
 *   normalizes letter casing (`europe/madrid` → `Europe/Madrid`).
 */
export function normalizeRegionTimeZone(value: string): string | null {
  const id = value.trim();
  if (id === '' || !IANA_TIME_ZONE_PATTERN.test(id) || FIXED_OFFSET_PATTERN.test(id)) {
    return null;
  }
  const lower = id.toLowerCase();
  if (UTC_ALIASES.has(lower)) {
    return 'UTC';
  }
  const hasTemporal = typeof globalThis.Temporal !== 'undefined';
  if (hasTemporal) {
    const cached = NORMALIZED_ZONE_CACHE.get(lower);
    if (cached !== undefined) {
      return cached;
    }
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
    if (hasTemporal) {
      NORMALIZED_ZONE_CACHE.set(lower, 'UTC');
    }
    return 'UTC';
  }
  if (!supportedPrimaryTimeZones().has(resolved)) {
    return null;
  }
  const canonical = CLDR_LEGACY_TO_IANA_PRIMARY[resolved] ?? resolved;
  // Lazy Temporal resolution check (never at module top level) so no accepted zone
  // can throw RangeError later when scheduling instants.
  if (hasTemporal) {
    try {
      globalThis.Temporal.Instant.fromEpochNanoseconds(0n).toZonedDateTimeISO(canonical);
    } catch {
      return null;
    }
    NORMALIZED_ZONE_CACHE.set(lower, canonical);
  }
  return canonical;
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
