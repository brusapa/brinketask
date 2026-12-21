import { afterEach, expect, it, vi } from 'vitest';
import { TASK_SORT_MODES } from '@brinketask/core';
import { ApiError, counts, tasks } from './tasks';
import { counts as countsFromViews, sections } from './views';

afterEach(() => vi.unstubAllGlobals());
it.each(TASK_SORT_MODES)('sends one request per sortable endpoint for %s', async (sort) => {
  const id = '0193b5a0-0000-7000-8000-000000000001';
  const fetcher = vi.fn((url: string) => {
    const payload = url.includes('/today?')
      ? { overdue: [], today: [] }
      : url.includes('/next7?')
        ? {
            days: Array.from({ length: 7 }, (_, i) => ({ date: '2026-01-0' + (i + 1), tasks: [] })),
          }
        : { tasks: [] };
    return Promise.resolve(Response.json(payload));
  });
  vi.stubGlobal('fetch', fetcher);
  await tasks(id, sort);
  for (const view of ['today', 'tomorrow', 'next7', `tag/${id}`] as const)
    await sections(view, sort);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    '/api/v1/lists/' + id + '/tasks' + (sort === 'manual' ? '' : '?sort=' + sort),
    ...['/views/today', '/views/tomorrow', '/views/next7', '/tags/' + id + '/tasks'].map(
      (path) => '/api/v1' + path + '?sort=' + sort,
    ),
  ]);
});

it('fetches and parses sidebar counts via GET /api/v1/counts', async () => {
  const listId = '0193b5a0-0000-7000-8000-000000000001';
  const tagId = '0193b5a0-0000-7000-8000-000000000002';
  const payload = {
    smart: { today: 2, tomorrow: 1, next7: 4, inbox: 3 },
    lists: { [listId]: 3 },
    tags: { [tagId]: 1 },
  };
  const controller = new AbortController();
  const fetcher = vi.fn(() => Promise.resolve(Response.json(payload)));
  vi.stubGlobal('fetch', fetcher);

  expect(countsFromViews).toBe(counts);
  const result = await counts(controller.signal);
  expect(result).toEqual(payload);
  expect(fetcher).toHaveBeenCalledWith('/api/v1/counts', {
    method: 'GET',
    signal: controller.signal,
    credentials: 'same-origin',
  });

  fetcher.mockResolvedValueOnce(Response.json({ error: 'unauthenticated' }, { status: 401 }));
  await expect(counts()).rejects.toMatchObject<Partial<ApiError>>({
    kind: 'unauthenticated',
    status: 401,
  });
});
