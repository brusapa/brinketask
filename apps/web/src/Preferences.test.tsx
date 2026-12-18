import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import { meResponseSchema } from '@brinketask/core';
import { ZoneNotice } from './Preferences';
import { CalendarField } from './CalendarField';
import { ReminderPrompt } from './ReminderPrompt';
import { initI18n } from './i18n';
import { auditResponse } from './audit-fixture.test-data';
import type { ReactNode } from 'react';
async function mount(child: ReactNode) {
  return render(<I18nextProvider i18n={await initI18n()}>{child}</I18nextProvider>);
}
afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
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
    await mount(<ReminderPrompt user="fixture" />);
    const button = screen.queryByText('Enable notifications');
    if (permission === 'default') {
      expect(button).toBeVisible();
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
