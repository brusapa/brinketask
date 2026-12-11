import { z } from 'zod';

/** Response body of `GET /api/v1/meta`. Placeholder schema until the API grows. */
export const metaSchema = z.object({
  name: z.literal('BrinkeTask'),
  version: z.string().min(1),
});

export type Meta = z.infer<typeof metaSchema>;
