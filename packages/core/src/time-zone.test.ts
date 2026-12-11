import { describe, expect, it } from 'vitest';
import { normalizeRegionTimeZone } from './index.js';

describe('normalizeRegionTimeZone', () => {
  it.each([
    ['Europe/Madrid', 'Europe/Madrid'],
    ['europe/madrid', 'Europe/Madrid'],
    [' America/New_York ', 'America/New_York'],
    ['UTC', 'UTC'],
    ['utc', 'UTC'],
    ['US/Eastern', 'US/Eastern'],
  ])('accepts %j as %j', (input, expected) => {
    expect(normalizeRegionTimeZone(input)).toBe(expected);
  });

  it.each(['', 'Nope/Zone', '+01:00', '-0530', 'Z', 'Etc/GMT+1', 'etc/gmt-14', 'GMT+1'])(
    'rejects %j',
    (input) => {
      expect(normalizeRegionTimeZone(input)).toBeNull();
    },
  );
});
