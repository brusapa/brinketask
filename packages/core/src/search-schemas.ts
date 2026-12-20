import { z } from './zod.js';
import { viewTaskResponseSchema } from './smart-lists.js';

function strictObjectError(invalidObjectCode: string) {
  return (issue: { readonly code: string }): string =>
    issue.code === 'unrecognized_keys' ? 'unknown_field' : invalidObjectCode;
}

/** Default and maximum page sizes for `GET /api/v1/search`. */
export const DEFAULT_SEARCH_LIMIT = 20;
export const MAX_SEARCH_LIMIT = 50;

/** Maximum trimmed query length accepted by `GET /api/v1/search`. */
export const MAX_SEARCH_QUERY_LENGTH = 200;

export const searchQueryTextSchema = z
  .string({ error: 'invalid_query' })
  .refine((value) => !value.includes('\0'), { error: 'invalid_query' })
  .trim()
  .min(1, { error: 'empty_query' })
  .max(MAX_SEARCH_QUERY_LENGTH, { error: 'query_too_long' });

export const searchLimitSchema = z
  .number({ error: 'invalid_limit' })
  .int({ error: 'invalid_limit' })
  .min(1, { error: 'invalid_limit' })
  .max(MAX_SEARCH_LIMIT, { error: 'invalid_limit' });

export const searchQueryInputSchema = z.strictObject(
  {
    q: searchQueryTextSchema,
    cursor: z.string({ error: 'invalid_cursor' }).min(1, { error: 'invalid_cursor' }).optional(),
    limit: searchLimitSchema.optional().default(DEFAULT_SEARCH_LIMIT),
  },
  { error: strictObjectError('invalid_search_query') },
);
export type SearchQueryInput = z.infer<typeof searchQueryInputSchema>;

// --- Strict response schemas (shared with the web) ----------------------------------------------

export const searchListRefSchema = z.strictObject(
  {
    id: z.uuid(),
    name: z.string(),
  },
  { error: strictObjectError('invalid_list_ref') },
);
export type SearchListRefDto = z.infer<typeof searchListRefSchema>;

export const searchResultTaskSchema = z.strictObject(
  {
    ...viewTaskResponseSchema.shape,
    list: searchListRefSchema,
  },
  { error: strictObjectError('invalid_search_result_task') },
);
export type SearchResultTaskDto = z.infer<typeof searchResultTaskSchema>;

export const searchResponseSchema = z.strictObject(
  {
    items: z.array(searchResultTaskSchema),
    nextCursor: z.string().nullable(),
  },
  { error: strictObjectError('invalid_search_response') },
);
export type SearchResponse = z.infer<typeof searchResponseSchema>;
