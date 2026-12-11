import { z } from 'zod';
import { regionTimeZoneSchema } from './time-zone-schema.js';

/** Response body of `GET /api/v1/me`: the signed-in user's profile. */
export const meSchema = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  timeZone: regionTimeZoneSchema,
  locale: z.string().min(1),
});

export type Me = z.infer<typeof meSchema>;
