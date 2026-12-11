import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeRegionTimeZone,
  RecurrenceValidationError,
  resolveEffectiveZone,
  validateIanaTimeZone,
} from './index.js';
import { IANA_TZDATA_VERSION, IANA_ZONE_LINKS } from './zone-links.generated.js';

describe('normalizeRegionTimeZone & validateIanaTimeZone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['Europe/Madrid', 'Europe/Madrid'],
    ['europe/madrid', 'Europe/Madrid'],
    [' America/New_York ', 'America/New_York'],
    ['AMERICA/NEW_YORK', 'America/New_York'],
    ['UTC', 'UTC'],
    ['utc', 'UTC'],
    // UTC aliases
    ['Etc/UTC', 'UTC'],
    ['etc/utc', 'UTC'],
    ['GMT', 'UTC'],
    ['gmt', 'UTC'],
    ['UCT', 'UTC'],
    ['Universal', 'UTC'],
    ['Etc/GMT0', 'UTC'],
    ['etc/gmt0', 'UTC'],
    ['Zulu', 'UTC'],
    ['Etc/GMT', 'UTC'],
    ['GMT0', 'UTC'],
    ['Etc/UCT', 'UTC'],
    ['Etc/Universal', 'UTC'],
    ['Etc/Zulu', 'UTC'],
    ['Greenwich', 'UTC'],
    ['Etc/Greenwich', 'UTC'],
    // IANA backward links resolved to primary identifiers
    ['US/Eastern', 'America/New_York'],
    ['us/eastern', 'America/New_York'],
    ['US/Pacific', 'America/Los_Angeles'],
    ['Europe/Belfast', 'Europe/London'],
    ['EST5EDT', 'America/New_York'],
    ['est5edt', 'America/New_York'],
    ['CST6CDT', 'America/Chicago'],
    ['cst6cdt', 'America/Chicago'],
    ['MST7MDT', 'America/Denver'],
    ['mst7mdt', 'America/Denver'],
    ['PST8PDT', 'America/Los_Angeles'],
    ['pst8pdt', 'America/Los_Angeles'],
    ['Canada/Eastern', 'America/Toronto'],
    ['canada/eastern', 'America/Toronto'],
    ['Japan', 'Asia/Tokyo'],
    ['japan', 'Asia/Tokyo'],
    ['EST', 'America/Panama'],
    ['est', 'America/Panama'],
    ['GB', 'Europe/London'],
    ['CET', 'Europe/Brussels'],
    ['EET', 'Europe/Athens'],
    ['MET', 'Europe/Brussels'],
    ['WET', 'Europe/Lisbon'],
    ['MST', 'America/Phoenix'],
    ['HST', 'Pacific/Honolulu'],
    ['Australia/ACT', 'Australia/Sydney'],
    ['Brazil/East', 'America/Sao_Paulo'],
    ['America/Montreal', 'America/Toronto'],
    ['NZ', 'Pacific/Auckland'],
    ['ROC', 'Asia/Taipei'],
    ['Iceland', 'Atlantic/Reykjavik'],
    // ECMA-402 / zone.tab country primary zones remain unchanged
    ['Europe/Amsterdam', 'Europe/Amsterdam'],
    ['Europe/Stockholm', 'Europe/Stockholm'],
    ['Europe/Oslo', 'Europe/Oslo'],
    ['Atlantic/Reykjavik', 'Atlantic/Reykjavik'],
    // Modern IANA primary ids must come back unchanged (never rewritten to CLDR legacy ids)
    ['Asia/Kolkata', 'Asia/Kolkata'],
    ['asia/kolkata', 'Asia/Kolkata'],
    ['Europe/Kyiv', 'Europe/Kyiv'],
    ['europe/kyiv', 'Europe/Kyiv'],
    ['Asia/Ho_Chi_Minh', 'Asia/Ho_Chi_Minh'],
    ['America/Argentina/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
    ['Pacific/Kanton', 'Pacific/Kanton'],
    ['Asia/Kathmandu', 'Asia/Kathmandu'],
    ['Asia/Yangon', 'Asia/Yangon'],
    ['America/Nuuk', 'America/Nuuk'],
    ['Atlantic/Faroe', 'Atlantic/Faroe'],
    ['Pacific/Chuuk', 'Pacific/Chuuk'],
    ['Pacific/Pohnpei', 'Pacific/Pohnpei'],
    ['Africa/Asmara', 'Africa/Asmara'],
    ['America/Argentina/Catamarca', 'America/Argentina/Catamarca'],
    ['America/Argentina/Cordoba', 'America/Argentina/Cordoba'],
    ['America/Argentina/Jujuy', 'America/Argentina/Jujuy'],
    ['America/Argentina/Mendoza', 'America/Argentina/Mendoza'],
    ['America/Indiana/Indianapolis', 'America/Indiana/Indianapolis'],
    ['America/Kentucky/Louisville', 'America/Kentucky/Louisville'],
    ['America/Atikokan', 'America/Atikokan'],
    // CLDR legacy aliases map to their IANA primary ids
    ['Asia/Calcutta', 'Asia/Kolkata'],
    ['asia/calcutta', 'Asia/Kolkata'],
    ['Europe/Kiev', 'Europe/Kyiv'],
    ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
    ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
    ['Pacific/Enderbury', 'Pacific/Kanton'],
    ['Asia/Katmandu', 'Asia/Kathmandu'],
    ['Asia/Rangoon', 'Asia/Yangon'],
    ['America/Godthab', 'America/Nuuk'],
    ['Atlantic/Faeroe', 'Atlantic/Faroe'],
    ['Pacific/Truk', 'Pacific/Chuuk'],
    ['Pacific/Ponape', 'Pacific/Pohnpei'],
    ['Africa/Asmera', 'Africa/Asmara'],
    ['America/Catamarca', 'America/Argentina/Catamarca'],
    ['America/Argentina/ComodRivadavia', 'America/Argentina/Catamarca'],
    ['America/Cordoba', 'America/Argentina/Cordoba'],
    ['America/Rosario', 'America/Argentina/Cordoba'],
    ['America/Jujuy', 'America/Argentina/Jujuy'],
    ['America/Mendoza', 'America/Argentina/Mendoza'],
    ['America/Indianapolis', 'America/Indiana/Indianapolis'],
    ['America/Louisville', 'America/Kentucky/Louisville'],
    ['America/Coral_Harbour', 'America/Atikokan'],
  ])('normalizes %j to %j', (input, expected) => {
    expect(normalizeRegionTimeZone(input)).toBe(expected);
    expect(validateIanaTimeZone(input)).toBe(expected);
  });

  it.each([
    '',
    '   ',
    'Nope/Zone',
    'Invalid/Zone',
    '+01:00',
    '-05:00',
    '+00:00',
    '-0530',
    '+0100',
    'Z',
    'z',
    'Etc/GMT+0',
    'Etc/GMT-0',
    'Etc/GMT+1',
    'Etc/GMT+5',
    'Etc/GMT-5',
    'Etc/GMT+12',
    'etc/gmt+5',
    'etc/gmt-14',
    'GMT+0',
    'GMT-0',
    'GMT+1',
    'SystemV/EST5',
    'SystemV/EST5EDT',
    'SystemV/CST6',
    'Factory',
    'Etc/Unknown',
    'constructor',
    '2026-01-01T00:00:00[Europe/Madrid]',
  ])('rejects %j', (input) => {
    expect(normalizeRegionTimeZone(input)).toBeNull();
    expect(() => validateIanaTimeZone(input)).toThrow(RecurrenceValidationError);
  });

  it('rejects SystemV/EST5 with stable invalid_time_zone code', () => {
    expect(normalizeRegionTimeZone('SystemV/EST5')).toBeNull();
    try {
      validateIanaTimeZone('SystemV/EST5');
      expect.unreachable('expected validateIanaTimeZone to throw');
    } catch (err) {
      expect(err).toBeInstanceOf(RecurrenceValidationError);
      expect((err as RecurrenceValidationError).code).toBe('invalid_time_zone');
    }
  });

  it('resolves effective zone (floating -> profile zone, pinned -> task zone)', () => {
    expect(resolveEffectiveZone(null, 'europe/madrid')).toBe('Europe/Madrid');
    expect(resolveEffectiveZone(undefined, 'Etc/UTC')).toBe('UTC');
    expect(resolveEffectiveZone('US/Eastern', 'europe/madrid')).toBe('America/New_York');
    expect(resolveEffectiveZone('EST5EDT', 'europe/madrid')).toBe('America/New_York');
    expect(() => resolveEffectiveZone('Etc/GMT+5', 'Europe/Madrid')).toThrow(
      RecurrenceValidationError,
    );
    expect(() => resolveEffectiveZone(null, '+01:00')).toThrow(RecurrenceValidationError);
  });

  it('canonicalizes legacy aliases under newer ECMA-402 Intl behaviour (supportedValuesOf = IANA primaries, resolvedOptions returns input id)', async () => {
    const OriginalDateTimeFormat = Intl.DateTimeFormat;
    const origSupportedValuesOf = Intl.supportedValuesOf.bind(Intl);

    const primaryList = [
      'America/Chicago',
      'America/Denver',
      'America/Los_Angeles',
      'America/New_York',
      'America/Panama',
      'America/Toronto',
      'Asia/Kolkata',
      'Asia/Tokyo',
      'Europe/Brussels',
      'Europe/Kyiv',
      'Europe/London',
      'Europe/Madrid',
    ];

    const supportedSpy = vi.spyOn(Intl, 'supportedValuesOf').mockImplementation((key) => {
      if (key === 'timeZone') {
        return [...primaryList];
      }
      return origSupportedValuesOf(key);
    });

    const dtfSpy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
      this: Intl.DateTimeFormat,
      locales?: Intl.LocalesArgument,
      options?: Intl.DateTimeFormatOptions,
    ) {
      const formatter = new OriginalDateTimeFormat(locales, options);
      const requested = options?.timeZone;
      if (requested !== undefined) {
        const origResolved = formatter.resolvedOptions.bind(formatter);
        formatter.resolvedOptions = () => ({
          ...origResolved(),
          timeZone: requested,
        });
      }
      return formatter;
    });

    // 1. With globalThis.Temporal present (native or polyfill)
    vi.resetModules();
    const withTemporalMod = await import('./time-zone.js');
    expect(withTemporalMod.normalizeRegionTimeZone('Asia/Calcutta')).toBe('Asia/Kolkata');
    expect(withTemporalMod.normalizeRegionTimeZone('Europe/Kiev')).toBe('Europe/Kyiv');
    expect(withTemporalMod.normalizeRegionTimeZone('US/Eastern')).toBe('America/New_York');
    expect(withTemporalMod.normalizeRegionTimeZone('EST5EDT')).toBe('America/New_York');
    expect(withTemporalMod.normalizeRegionTimeZone('CST6CDT')).toBe('America/Chicago');
    expect(withTemporalMod.normalizeRegionTimeZone('MST7MDT')).toBe('America/Denver');
    expect(withTemporalMod.normalizeRegionTimeZone('PST8PDT')).toBe('America/Los_Angeles');
    expect(withTemporalMod.normalizeRegionTimeZone('Canada/Eastern')).toBe('America/Toronto');
    expect(withTemporalMod.normalizeRegionTimeZone('Japan')).toBe('Asia/Tokyo');
    expect(withTemporalMod.normalizeRegionTimeZone('EST')).toBe('America/Panama');
    expect(withTemporalMod.normalizeRegionTimeZone('GB')).toBe('Europe/London');
    expect(withTemporalMod.normalizeRegionTimeZone('CET')).toBe('Europe/Brussels');
    expect(withTemporalMod.normalizeRegionTimeZone('Europe/Madrid')).toBe('Europe/Madrid');
    expect(withTemporalMod.normalizeRegionTimeZone('SystemV/EST5')).toBeNull();
    expect(withTemporalMod.normalizeRegionTimeZone('Etc/GMT+5')).toBeNull();
    expect(dtfSpy).toHaveBeenCalled();

    // 2. Without globalThis.Temporal (fallback to normalized Intl.supportedValuesOf)
    const savedTemporal = globalThis.Temporal;
    (globalThis as unknown as { Temporal: unknown }).Temporal = undefined;
    try {
      vi.resetModules();
      const withoutTemporalMod = await import('./time-zone.js');
      expect(withoutTemporalMod.normalizeRegionTimeZone('Asia/Calcutta')).toBe('Asia/Kolkata');
      expect(withoutTemporalMod.normalizeRegionTimeZone('Europe/Kiev')).toBe('Europe/Kyiv');
      expect(withoutTemporalMod.normalizeRegionTimeZone('US/Eastern')).toBe('America/New_York');
      expect(withoutTemporalMod.normalizeRegionTimeZone('EST5EDT')).toBe('America/New_York');
      expect(withoutTemporalMod.normalizeRegionTimeZone('CST6CDT')).toBe('America/Chicago');
      expect(withoutTemporalMod.normalizeRegionTimeZone('MST7MDT')).toBe('America/Denver');
      expect(withoutTemporalMod.normalizeRegionTimeZone('PST8PDT')).toBe('America/Los_Angeles');
      expect(withoutTemporalMod.normalizeRegionTimeZone('Canada/Eastern')).toBe('America/Toronto');
      expect(withoutTemporalMod.normalizeRegionTimeZone('Japan')).toBe('Asia/Tokyo');
      expect(withoutTemporalMod.normalizeRegionTimeZone('EST')).toBe('America/Panama');
      expect(withoutTemporalMod.normalizeRegionTimeZone('GB')).toBe('Europe/London');
      expect(withoutTemporalMod.normalizeRegionTimeZone('CET')).toBe('Europe/Brussels');
      expect(withoutTemporalMod.normalizeRegionTimeZone('Europe/Madrid')).toBe('Europe/Madrid');
      expect(withoutTemporalMod.normalizeRegionTimeZone('SystemV/EST5')).toBeNull();
      expect(withoutTemporalMod.normalizeRegionTimeZone('Etc/GMT+5')).toBeNull();
      expect(supportedSpy).toHaveBeenCalledWith('timeZone');
    } finally {
      (globalThis as unknown as { Temporal: unknown }).Temporal = savedTemporal;
    }
  });

  it('generated IANA_ZONE_LINKS table invariants hold (frozen, sorted, primaries only, no Etc/*)', () => {
    expect(IANA_TZDATA_VERSION).toMatch(/^\d{4}[a-z]$/);
    expect(Object.isFrozen(IANA_ZONE_LINKS)).toBe(true);

    const entries = Object.entries(IANA_ZONE_LINKS);
    expect(entries.length).toBeGreaterThan(100);

    const keys = entries.map(([k]) => k);
    const sortedKeys = [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(keys).toEqual(sortedKeys);

    const keySet = new Set(keys);
    for (const [key, value] of entries) {
      expect(key).toBe(key.toLowerCase());
      // Every table value must be a primary (never itself a key in the table).
      expect(keySet.has(value.toLowerCase())).toBe(false);
      // No table value may start with Etc/ (UTC aliases map to 'UTC' via UTC_ALIASES).
      expect(value.toLowerCase().startsWith('etc/')).toBe(false);
      // Every primary value is valid in Temporal and normalizes to itself.
      expect(normalizeRegionTimeZone(value)).toBe(value);
      // Every link key normalizes to its mapped primary.
      expect(normalizeRegionTimeZone(key)).toBe(value);
    }
  });
});
