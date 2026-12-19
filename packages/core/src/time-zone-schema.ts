import { z } from './zod.js';
import { normalizeRegionTimeZone } from './time-zone.js';

/**
 * Zod schema for a normalized regional IANA time zone (or `UTC`).
 * Uses {@link normalizeRegionTimeZone} and emits stable error code `'invalid_time_zone'`.
 */
export const regionTimeZoneSchema = z
  .string({ error: 'invalid_time_zone' })
  .transform((value, ctx) => {
    const normalized = normalizeRegionTimeZone(value);
    if (normalized === null) {
      ctx.addIssue({ code: 'custom', message: 'invalid_time_zone' });
      return z.NEVER;
    }
    return normalized;
  });
