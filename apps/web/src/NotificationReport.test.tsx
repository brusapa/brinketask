import axe from 'axe-core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { NotificationReport } from './NotificationReport';
import { initI18n } from './i18n';
import { emptyReport, reportFixture } from './notification-report.test-data';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mount() {
  const expired = vi.fn();
  const today = vi
    .spyOn(Temporal.Now, 'plainDateISO')
    .mockReturnValue(Temporal.PlainDate.from('2026-03-29'));
  render(
    <I18nextProvider i18n={await initI18n()}>
      <main>
        <NotificationReport
          profile={{ timeZone: 'Europe/Paris', dateFormat: 'MM/dd/yyyy' }}
          revision={0}
          onExpired={expired}
        />
      </main>
    </I18nextProvider>,
  );
  return { expired, today };
}

it('renders report units, actions, latency and the daily series accessibly', async () => {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      Response.json({
        ...reportFixture,
        counts: { ...reportFixture.counts, scheduled: 1234 },
        daily: reportFixture.daily.map((day) => ({ ...day, scheduled: day.scheduled ? 1234 : 0 })),
      }),
    ),
  );
  await mount();
  const table = await screen.findByRole('table', { name: 'Daily notification activity' });
  expect(screen.getByText('Fail · 14 of 16 eligible')).toBeVisible();
  expect(within(table).getAllByRole('row')).toHaveLength(15);
  const lastDay = within(table).getByRole('row', { name: /03\/29\/2026/ });
  expect(
    within(lastDay)
      .getAllByRole('cell')
      .map((cell) => cell.textContent),
  ).toEqual(['1,234', '1', '2', '3', '4', '14', '1', '2', '1', '14', '16']);
  expect(
    Array.from(document.querySelectorAll('dl')).map((dl) =>
      Array.from(dl.querySelectorAll('dd'), (el) => el.textContent),
    ),
  ).toEqual([
    ['1,234', '1', '2', '3', '4'],
    ['14', '1', '2', '1'],
    ['1', '2', '0', '1'],
    ['1,200 ms', '3,000 ms', '4,500 ms'],
  ]);
  expect(
    (
      await axe.run(document.querySelector('main')!, {
        rules: { 'color-contrast': { enabled: false } },
      })
    ).violations.map((v) => v.id),
  ).toEqual([]);
});

it('expires a 401 session once without showing a report error', async () => {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(Response.json({ error: 'unauthenticated' }, { status: 401 })),
  );
  const { expired } = await mount();
  await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('aborts the previous range and ignores its late response', async () => {
  const first = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(
      Response.json({
        ...emptyReport,
        range: { ...emptyReport.range, from: '2026-03-23', days: 7 },
        daily: emptyReport.daily.slice(-7),
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  await mount();
  const signal = fetcher.mock.calls[0]![1]?.signal;
  expect(signal?.aborted).toBe(false);
  fireEvent.change(screen.getByLabelText('Report range'), { target: { value: '7' } });
  expect(signal?.aborted).toBe(true);
  expect(screen.getByRole('status')).toHaveTextContent('Loading report…');
  await screen.findByText('03/23/2026 – 03/29/2026 (Europe/Paris)');
  await act(async () => {
    first.resolve(Response.json(reportFixture));
    await first.promise;
  });
  expect(screen.getByText('03/23/2026 – 03/29/2026 (Europe/Paris)')).toBeVisible();
  expect(screen.queryByRole('table')).toBeNull();
});

it('requests inclusive civil days in the profile zone for each range', async () => {
  const fetcher = vi.fn<typeof fetch>(() =>
    Promise.resolve(
      Response.json({
        ...reportFixture,
        latency: { ...reportFixture.latency, slaMet: true, eligibleCount: 14, within60sShare: 1 },
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const { today } = await mount();
  await screen.findByText('Pass · 14 of 14 eligible (100%)');
  for (const days of [7, 30]) {
    fireEvent.change(screen.getByRole('combobox', { name: 'Report range' }), {
      target: { value: String(days) },
    });
    await screen.findByText('Pass · 14 of 14 eligible (100%)');
  }
  expect(today).toHaveBeenCalledWith('Europe/Paris');
  expect(fetcher.mock.calls.map(([path]) => path)).toEqual(
    ['2026-03-16', '2026-03-23', '2026-02-28'].map(
      (from) => '/api/v1/notifications/report?from=' + from + '&to=2026-03-29',
    ),
  );
});

it('recovers from an error and shows the empty state for zero-filled days', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json(emptyReport)),
  );
  await mount();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Could not load the notification report.',
  );
  const retry = screen.getByRole('button', { name: 'Try again' });
  retry.focus();
  fireEvent.click(retry);
  expect(screen.getByRole('status')).toHaveTextContent('Loading report…');
  expect(screen.getByLabelText('Report range')).toHaveFocus();
  expect(await screen.findByText('No reminders were scheduled during this period.')).toBeVisible();
  expect(screen.getByLabelText('Report range')).toHaveFocus();
  expect(screen.queryByRole('table')).toBeNull();
});

it('distinguishes scheduled reminders without eligible outcomes from a passing target', async () => {
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      Response.json({
        ...emptyReport,
        counts: { ...emptyReport.counts, scheduled: 1 },
        daily: emptyReport.daily.map((day, index) => ({ ...day, scheduled: index === 0 ? 1 : 0 })),
      }),
    ),
  );
  await mount();
  expect(await screen.findByText('No eligible reminders or deliveries to assess.')).toBeVisible();
  expect(screen.getAllByText('No samples')).toHaveLength(3);
});
