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
    '2026-01-01T00:00:00[Europe/Madrid]',
  ])('rejects %j', (input) => {
    expect(normalizeRegionTimeZone(input)).toBeNull();
    expect(() => validateIanaTimeZone(input)).toThrow(RecurrenceValidationError);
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
