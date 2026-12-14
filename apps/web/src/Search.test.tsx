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
  const props = { profile, busy: false, open: vi.fn(), complete: vi.fn(), expired: vi.fn() };
  const search = (revision: number) => (
    <I18nextProvider i18n={i18n}>
      <Search {...props} revision={revision} />
    </I18nextProvider>
  );
  const { rerender } = render(search(0));
  return { fetcher, items, refresh: (revision: number) => rerender(search(revision)) };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const query = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });

it('validates trimmed input, debounces and ignores a late aborted response', async () => {
  const { fetcher, items } = await setup();
  const status = screen.getByRole('status');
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
  expect(status).toHaveTextContent('Connecting');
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
  expect(screen.getByRole('status')).toBe(status);
  expect(status).toHaveTextContent('No tasks match');
  query('');
  expect(status).toHaveTextContent('Enter a word');
  expect(screen.queryAllByRole('listitem')).toHaveLength(0);
});

it.each([
  ['invalid_query', 'Edit your search query'],
  ['query_too_long', 'Use at most 200 characters'],
])('strips pasted NULs and asks for an edit on %s', async (code, message) => {
  const { fetcher } = await setup();
  const status = screen.getByRole('status');
  query(' \0 ');
  await tick(250);
  expect(fetcher).not.toHaveBeenCalled();
  expect(status).toHaveTextContent('Enter a word');

  fetcher.mockResolvedValueOnce(Response.json({ error: code }, { status: 400 }));
  query(' dr\0af\0t ');
  await tick(250);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(['/api/v1/search?q=draft']);
  expect(status).toHaveTextContent(message);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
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

it('refreshes every loaded page immediately and keeps focus when results move', async () => {
  const { fetcher, items, refresh } = await setup();
  const [first, second] = items;
  const lastPage = Promise.withResolvers<Response>();
  fetcher
    .mockResolvedValueOnce(Response.json({ items: [first], nextCursor: 'old' }))
    .mockResolvedValueOnce(Response.json({ items: [second], nextCursor: null }))
    .mockResolvedValueOnce(Response.json({ items: [second], nextCursor: 'fresh' }))
    .mockReturnValueOnce(lastPage.promise);
  query('draft');
  await tick(250);
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await tick(0);

  const firstRow = screen.getByText(first!.title).closest('button')!;
  firstRow.focus();
  refresh(1);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await tick(0);
  expect(fetcher.mock.calls.map(([url]) => url)).toEqual(
    ['', '&cursor=old', '', '&cursor=fresh'].map((suffix) => '/api/v1/search?q=draft' + suffix),
  );
  const list = screen.getByRole('list');
  expect(list).toHaveAttribute('aria-busy', 'true');
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(firstRow).toHaveFocus();
  expect(screen.getByText(second!.title)).toBeVisible();

  await act(async () => {
    lastPage.resolve(
      Response.json({ items: [{ ...first, title: 'Updated title' }], nextCursor: null }),
    );
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(list).toHaveAttribute('aria-busy', 'false');
  const rows = screen.getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  expect(rows[0]).toHaveTextContent(second!.title);
  expect(rows[1]).toHaveTextContent('Updated title');
  expect(firstRow).toHaveFocus();
});
