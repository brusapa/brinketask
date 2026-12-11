import { RecurrenceValidationError } from './errors.js';

/** Named IANA time zone identifiers (no numeric offsets or surrounding whitespace). */
const IANA_TIME_ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** Fixed-offset identifiers: `+01:00`, `-0530`, `Z`, `Etc/GMT±N`, and `GMT±N`. */
const FIXED_OFFSET_PATTERN = /^(?:[+-]\d{2}(?::?\d{2}){0,2}(?:\.\d+)?|z|(?:etc\/)?gmt[+-]\d+)$/i;

/** Non-IANA ICU legacy SystemV identifiers (rejected by native Temporal). */
const SYSTEM_V_PATTERN = /^systemv\//i;

/** Named UTC aliases normalized unconditionally to `UTC`. */
const UTC_ALIASES: ReadonlySet<string> = new Set([
  'utc',
  'etc/utc',
  'etc/uct',
  'etc/universal',
  'etc/zulu',
  'etc/gmt',
  'etc/gmt0',
  'etc/greenwich',
  'gmt',
  'gmt0',
  'greenwich',
  'uct',
  'universal',
  'zulu',
]);

/**
 * Explicit legacy CLDR / IANA backward-link → IANA-primary table (lowercase keys)
 * applied BEFORE any supported-set or Temporal check. This guarantees BrinkeTask
 * always returns IANA primary ids independently of whether `Intl` returns CLDR
 * legacy ids (e.g. `Asia/Calcutta`, `Europe/Kiev`), leaves backward links unmapped
 * (e.g. `EST5EDT` on Node 26), or returns input ids per newer ECMA-402 behaviour
 * (e.g. `US/Eastern`).
 */
const LEGACY_TO_IANA_PRIMARY: Readonly<Record<string, string>> = {
  // CLDR legacy primary ids
  'africa/asmera': 'Africa/Asmara',
  'america/buenos_aires': 'America/Argentina/Buenos_Aires',
  'america/catamarca': 'America/Argentina/Catamarca',
  'america/coral_harbour': 'America/Atikokan',
  'america/cordoba': 'America/Argentina/Cordoba',
  'america/godthab': 'America/Nuuk',
  'america/indianapolis': 'America/Indiana/Indianapolis',
  'america/jujuy': 'America/Argentina/Jujuy',
  'america/louisville': 'America/Kentucky/Louisville',
  'america/mendoza': 'America/Argentina/Mendoza',
  'asia/calcutta': 'Asia/Kolkata',
  'asia/katmandu': 'Asia/Kathmandu',
  'asia/rangoon': 'Asia/Yangon',
  'asia/saigon': 'Asia/Ho_Chi_Minh',
  'atlantic/faeroe': 'Atlantic/Faroe',
  'europe/kiev': 'Europe/Kyiv',
  'pacific/enderbury': 'Pacific/Kanton',
  'pacific/ponape': 'Pacific/Pohnpei',
  'pacific/truk': 'Pacific/Chuuk',
  // POSIX / IANA backward links not resolved by Node 26 Intl
  est5edt: 'America/New_York',
  cst6cdt: 'America/Chicago',
  mst7mdt: 'America/Denver',
  pst8pdt: 'America/Los_Angeles',
  // Common IANA backward links (needed under newer ECMA-402 where resolvedOptions
  // returns the input id without canonicalizing links)
  'america/argentina/comodrivadavia': 'America/Argentina/Catamarca',
  'america/rosario': 'America/Argentina/Cordoba',
  'europe/belfast': 'Europe/London',
  'europe/uzhgorod': 'Europe/Kyiv',
  'europe/zaporozhye': 'Europe/Kyiv',
  'us/alaska': 'America/Anchorage',
  'us/aleutian': 'America/Adak',
  'us/arizona': 'America/Phoenix',
  'us/central': 'America/Chicago',
  'us/east-indiana': 'America/Indiana/Indianapolis',
  'us/eastern': 'America/New_York',
  'us/hawaii': 'Pacific/Honolulu',
  'us/indiana-starke': 'America/Indiana/Knox',
  'us/michigan': 'America/Detroit',
  'us/mountain': 'America/Denver',
  'us/pacific': 'America/Los_Angeles',
  'us/samoa': 'Pacific/Pago_Pago',
};

function canonicalizeLegacyZone(zone: string): string {
  return LEGACY_TO_IANA_PRIMARY[zone.toLowerCase()] ?? zone;
}

let supportedTimeZonesCache: ReadonlySet<string> | undefined;

function normalizedSupportedTimeZones(): ReadonlySet<string> {
  if (supportedTimeZonesCache === undefined) {
    const normalized = new Set<string>();
    for (const tz of Intl.supportedValuesOf('timeZone')) {
      normalized.add(canonicalizeLegacyZone(tz));
    }
    supportedTimeZonesCache = normalized;
  }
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
 *   `Etc/GMT±N` / `GMT±N` fixed-offset aliases, `SystemV/*` non-IANA aliases, and identifiers
 *   rejected by `Temporal` (or outside the normalized `Intl.supportedValuesOf('timeZone')` set
 *   when `Temporal` is unavailable) by returning `null`.
 * - Maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, etc.) to `UTC`.
 * - Resolves IANA backward links and CLDR legacy aliases to their IANA primary identifier
 *   (`US/Eastern` / `EST5EDT` → `America/New_York`, `CST6CDT` → `America/Chicago`,
 *   `MST7MDT` → `America/Denver`, `PST8PDT` → `America/Los_Angeles`,
 *   `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`) before any membership check,
 *   and normalizes letter casing (`europe/madrid` → `Europe/Madrid`).
 */
export function normalizeRegionTimeZone(value: string): string | null {
  const id = value.trim();
  if (
    id === '' ||
    !IANA_TIME_ZONE_PATTERN.test(id) ||
    FIXED_OFFSET_PATTERN.test(id) ||
    SYSTEM_V_PATTERN.test(id)
  ) {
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
    FIXED_OFFSET_PATTERN.test(resolved) ||
    SYSTEM_V_PATTERN.test(resolved)
  ) {
    return null;
  }
  if (UTC_ALIASES.has(resolved.toLowerCase())) {
    if (hasTemporal) {
      NORMALIZED_ZONE_CACHE.set(lower, 'UTC');
    }
    return 'UTC';
  }
  // Canonicalize legacy CLDR / IANA backward links BEFORE any membership or Temporal check.
  const canonical = canonicalizeLegacyZone(resolved);
  // Accept every id Temporal (native or polyfill) resolves; fall back to the normalized
  // Intl.supportedValuesOf('timeZone') set only when Temporal is unavailable.
  if (hasTemporal) {
    try {
      globalThis.Temporal.Instant.fromEpochNanoseconds(0n).toZonedDateTimeISO(canonical);
    } catch {
      return null;
    }
    NORMALIZED_ZONE_CACHE.set(lower, canonical);
    return canonical;
  }
  if (!normalizedSupportedTimeZones().has(canonical)) {
    return null;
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
