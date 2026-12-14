import { meSchema, searchResponseSchema } from '@brinketask/core';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { Search } from './Search';
import { initI18n } from './i18n';
import { auditResponse } from './audit-fixture.test-data';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function setup() {
  const profile = meSchema.parse(await auditResponse('/api/v1/me').json());
  const i18n = await initI18n();
  const items = searchResponseSchema.parse(await auditResponse('/api/v1/search').json()).items;
  const fetcher = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', fetcher);
  vi.useFakeTimers({ now: 0 });
  render(
    <I18nextProvider i18n={i18n}>
      <Search
        profile={profile}
        busy={false}
        revision={0}
        open={vi.fn()}
        complete={vi.fn()}
        expired={vi.fn()}
      />
    </I18nextProvider>,
  );
  return { fetcher, items };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const query = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });

it('validates trimmed input, debounces and ignores a late aborted response', async () => {
  const { fetcher, items } = await setup();
  query('  ');
  expect(screen.getByRole('status')).toHaveTextContent('Enter a word');
  query('a'.repeat(201));
  expect(screen.getByRole('status')).toHaveTextContent('200');
  await tick(250);
  expect(fetcher).not.toHaveBeenCalled();
  let resolve!: (response: Response) => void;
  fetcher.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  query('discard');
  await tick(200);
  query(' old ');
  await tick(249);
  expect(fetcher).not.toHaveBeenCalled();
  await tick(1);
  const [url, options] = fetcher.mock.calls[0]!;
  expect(url).toBe('/api/v1/search?q=old');
  query('new');
  expect(options.signal?.aborted).toBe(true);
  fetcher.mockResolvedValueOnce(Response.json({ items: [], nextCursor: null }));
  await tick(250);
  await act(async () => {
    resolve(Response.json({ items, nextCursor: null }));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('status')).toHaveTextContent('No tasks match');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it('appends pages, recovers an invalid cursor, and retries a failed reload', async () => {
  const { fetcher, items } = await setup();
  fetcher
    .mockResolvedValueOnce(Response.json({ items: items.slice(0, 1), nextCursor: 'a+' }))
    .mockResolvedValueOnce(Response.json({ items: items.slice(1), nextCursor: 'b' }))
    .mockResolvedValueOnce(Response.json({ error: 'invalid_cursor' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ error: 'failed' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ items: [], nextCursor: null }));
  query('draft');
  await tick(250);
  const more = () => fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  more();
  await tick(0);
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  more();
  await tick(0);
  expect(screen.getByRole('status')).toHaveTextContent('Showing the first page again');
  await tick(250);
  expect(screen.getByRole('status')).toHaveTextContent('The request failed');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await tick(0);
  expect(screen.getByRole('status')).toHaveTextContent('No tasks match');
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    ['', '&cursor=a%2B', '&cursor=b', '', ''].map((suffix) => '/api/v1/search?q=draft' + suffix),
  );
});
