import { afterEach, expect, it, vi } from 'vitest';
import { TASK_SORT_MODES } from '@brinketask/core';
import { tasks } from './tasks';
import { sections } from './views';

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
