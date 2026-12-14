import { searchResponseSchema, type SearchQueryInput } from '@brinketask/core';
import { request } from './tasks';

export function searchTasks(
  { q, cursor, limit }: Omit<SearchQueryInput, 'limit'> & Partial<Pick<SearchQueryInput, 'limit'>>,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ q });
  if (cursor !== undefined) params.set('cursor', cursor);
  if (limit !== undefined) params.set('limit', String(limit));
  return request('/search?' + params.toString(), searchResponseSchema, 'GET', undefined, signal);
}
