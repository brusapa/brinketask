import { z } from 'zod';

/**
 * Response body of `GET /api/v1/me`: the signed-in user's profile.
 *
 * Accepts `timeZone` as a plain non-empty string so browser clients do not re-validate or
 * rewrite a server-accepted identifier against the browser's ICU data.
 */
export const meResponseSchema = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  timeZone: z.string().min(1),
  locale: z.string().min(1),
});

/** Alias for {@link meResponseSchema}. */
export const meSchema = meResponseSchema;

export type Me = z.infer<typeof meResponseSchema>;
