import { RecurrenceValidationError } from './errors.js';
import { IANA_ZONE_LINKS } from './zone-links.generated.js';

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

function canonicalizeZoneLink(zone: string): string {
  const lower = zone.toLowerCase();
  return Object.hasOwn(IANA_ZONE_LINKS, lower) ? IANA_ZONE_LINKS[lower]! : zone;
}

let supportedTimeZonesCache: ReadonlySet<string> | undefined;

function normalizedSupportedTimeZones(): ReadonlySet<string> {
  if (supportedTimeZonesCache === undefined) {
    const normalized = new Set<string>();
    for (const tz of Intl.supportedValuesOf('timeZone')) {
      normalized.add(canonicalizeZoneLink(tz));
    }
    supportedTimeZonesCache = normalized;
  }
  return supportedTimeZonesCache;
}

/**
 * Memoization cache from trimmed lowercase input to canonical IANA primary id.
 * Only valid Temporal-verified regional zones and their IANA backward links are cached,
 * so the cache stays bounded by the size of the IANA tz database even under untrusted API inputs.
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
 * - Resolves IANA backward links (from the generated tzdata table in `zone-links.generated.ts`)
 *   to their IANA primary identifier (`US/Eastern` / `EST5EDT` → `America/New_York`,
 *   `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`,
 *   `GB` → `Europe/London`, `CET` → `Europe/Brussels`, `Asia/Calcutta` → `Asia/Kolkata`,
 *   `Europe/Kiev` → `Europe/Kyiv`, etc.) before validation, and normalizes letter casing
 *   (`europe/madrid` → `Europe/Madrid`).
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
  // Canonicalize known IANA backward links BEFORE calling Intl or Temporal so link resolution
  // never depends on whether the runtime's Intl canonicalizes links or preserves input ids.
  const mappedInput = Object.hasOwn(IANA_ZONE_LINKS, lower) ? IANA_ZONE_LINKS[lower]! : id;
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en', { timeZone: mappedInput }).resolvedOptions().timeZone;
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
  // Also map CLDR legacy ids returned by Intl (e.g. Asia/Kolkata -> Asia/Calcutta on V8/ICU)
  // back to their IANA primary id BEFORE any membership or Temporal check.
  const canonical = canonicalizeZoneLink(resolved);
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
