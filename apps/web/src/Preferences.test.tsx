import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { meResponseSchema } from '@brinketask/core';
import { ZoneNotice } from './Preferences';
import { CalendarField } from './CalendarField';
import { ReminderPrompt } from './ReminderPrompt';
import { initI18n } from './i18n';
import { auditResponse } from './audit-fixture.test-data';
import * as push from './push';
import { ApiError } from './api/tasks';
import type { ReactNode } from 'react';
async function mount(child: ReactNode) {
  return render(<I18nextProvider i18n={await initI18n()}>{child}</I18nextProvider>);
}
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it('remembers Keep for a zone pair and switches only on request', async () => {
  const initial = meResponseSchema.parse(await auditResponse('/api/v1/me').json());
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const save = vi.fn();
  const notice = (zone: string) => (
    <ZoneNotice busy={false} save={save} profile={{ ...initial, timeZone: zone }} />
  );
  await mount(notice(browser));
  expect(screen.queryByText('Switch')).toBeNull();
  cleanup();
  const other = browser === 'Europe/Paris' ? 'Asia/Tokyo' : 'Europe/Paris';
  await mount(notice(other));
  fireEvent.click(screen.getByText('Keep ' + other));
  expect(screen.queryByText('Switch')).toBeNull();
  cleanup();
  await mount(notice(other));
  expect(screen.queryByText('Switch')).toBeNull();
  expect(save).not.toHaveBeenCalled();
  cleanup();
  await mount(notice('America/Chicago' === browser ? 'UTC' : 'America/Chicago'));
  fireEvent.click(screen.getByText('Switch'));
  expect(save).toHaveBeenCalledWith({ timeZone: browser });
});
it('starts the calendar on the preferred weekday and emits ISO dates', async () => {
  const profile = meResponseSchema.parse(await auditResponse('/api/v1/me').json());
  const change = vi.fn();
  await mount(
    <CalendarField
      profile={{ ...profile, weekStart: 7 }}
      label="Due date"
      value="2026-01-15"
      change={change}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Choose Due date' }));
  expect(screen.getByText('Sun').nextElementSibling).toHaveTextContent('Mon');
  fireEvent.click(screen.getByRole('button', { name: '16/01/2026' }));
  expect(change).toHaveBeenCalledWith('2026-01-16');
});
it.each(['default', 'granted', 'denied'])(
  'shows inline notification controls for %s permission',
  async (permission) => {
    const requestPermission = vi.fn().mockResolvedValue('denied');
    vi.stubGlobal('Notification', { permission, requestPermission });
    vi.spyOn(push, 'config').mockResolvedValue({ configured: true, publicKey: 'fixture' });
    await mount(<ReminderPrompt user="fixture" onExpired={vi.fn()} />);
    const button = screen.queryByText('Enable notifications');
    if (permission === 'default') {
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button!);
      await waitFor(() =>
        expect(screen.getByText(/Allow notifications in your browser/)).toBeVisible(),
      );
    } else {
      expect(button).toBeNull();
      expect(!!screen.queryByText(/Allow notifications in your browser/)).toBe(
        permission === 'denied',
      );
    }
  },
);

it.each(['missing key', 'push_not_configured', 'expired'])(
  'handles %s before requesting permission',
  async (failure) => {
    const requestPermission = vi.fn();
    vi.stubGlobal('Notification', { permission: 'default', requestPermission });
    const expired = vi.fn();
    const config = vi.spyOn(push, 'config');
    if (failure === 'missing key') config.mockResolvedValue({ configured: true, publicKey: null });
    else
      config.mockRejectedValue(new ApiError('failed', failure === 'expired' ? 401 : 503, failure));
    await mount(<ReminderPrompt user="fixture" onExpired={expired} />);
    if (failure === 'expired') await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
    else {
      expect(
        await screen.findByText('Push notifications are not configured on this server.'),
      ).toBeVisible();
      expect(screen.queryByText('Enable notifications')).toBeNull();
    }
    expect(requestPermission).not.toHaveBeenCalled();
  },
);

it('refreshes inline permission when the window regains focus', async () => {
  const notification = { permission: 'denied' };
  vi.stubGlobal('Notification', notification);
  const config = vi
    .spyOn(push, 'config')
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue({ configured: true, publicKey: 'fixture' });
  await mount(<ReminderPrompt user="fixture" onExpired={vi.fn()} />);
  expect(screen.getByText(/Allow notifications in your browser/)).toBeVisible();
  notification.permission = 'default';
  fireEvent.focus(window);
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(config).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(screen.getByText('Enable notifications')).toBeEnabled());
  expect(screen.queryByText(/Allow notifications in your browser/)).toBeNull();
});

it('keeps canonical zone dismissals and restores focus even with storage blocked', async () => {
  const profile = meResponseSchema.parse(await auditResponse('/api/v1/me').json());
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [alias, primary] =
    browser === 'America/New_York' ? ['Japan', 'Asia/Tokyo'] : ['US/Eastern', 'America/New_York'];
  const notice = (timeZone: string) => (
    <main>
      <h1 tabIndex={-1}>Inbox</h1>
      <ZoneNotice profile={{ ...profile, timeZone }} busy={false} save={vi.fn()} />
    </main>
  );
  await mount(notice(alias));
  fireEvent.click(screen.getByText('Keep ' + alias));
  expect(screen.getByRole('heading', { name: 'Inbox' })).toHaveFocus();
  cleanup();
  await mount(notice(primary));
  expect(screen.queryByText('Switch')).toBeNull();
  cleanup();
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await mount(notice(primary));
  fireEvent.click(screen.getByText('Keep ' + primary));
  expect(screen.queryByText('Switch')).toBeNull();
});
