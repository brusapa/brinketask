import { describe, expect, it } from 'vitest';
import {
  normalizeRegionTimeZone,
  RecurrenceValidationError,
  resolveEffectiveZone,
  validateIanaTimeZone,
} from './index.js';

describe('normalizeRegionTimeZone & validateIanaTimeZone', () => {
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
    // IANA links resolved to primary identifiers by the runtime
    ['US/Eastern', 'America/New_York'],
    ['us/eastern', 'America/New_York'],
    ['US/Pacific', 'America/Los_Angeles'],
    ['Europe/Belfast', 'Europe/London'],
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
    expect(() => resolveEffectiveZone('Etc/GMT+5', 'Europe/Madrid')).toThrow(
      RecurrenceValidationError,
    );
    expect(() => resolveEffectiveZone(null, '+01:00')).toThrow(RecurrenceValidationError);
  });
});
