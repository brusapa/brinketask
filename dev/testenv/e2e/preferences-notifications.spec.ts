// E2E tests for user preferences, browser time zone notice (Keep + Switch), theme switching,
// notification settings, test notification, and Notification Report on the test environment.
import { expect, test } from '@playwright/test';
import {
  apiGetJson,
  apiPostJson,
  loginAsAlice,
  newUuidV7,
  resetAlicePreferences,
  uniqueLabel,
  type MeProfile,
} from './helpers.js';

test('browser time zone notice (Keep and Switch), preferences, theme, and notification settings', async ({
  browser,
}) => {
  // Context 1: browser reports America/New_York while Alice profile is Europe/Madrid -> test Keep.
  const first = await loginAsAlice(browser, { timezoneId: 'America/New_York' });
  try {
    first.cleanup.trackPreferences();
    await resetAlicePreferences(first.page);
    await first.page.reload();

    const zoneBanner = first.page.getByRole('complementary', {
      name: 'Switch to America/New_York?',
    });
    await expect(zoneBanner).toBeVisible();
    await zoneBanner.getByRole('button', { name: 'Keep Europe/Madrid', exact: true }).click();
    await expect(zoneBanner).toBeHidden();

    // Dismissal persists across reloads for the same (profileZone, browserZone) pair.
    await first.page.reload();
    await expect(first.page.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await expect(zoneBanner).toHaveCount(0);
  } finally {
    await first.cleanup.run();
    await first.context.close();
  }

  // Context 2: fresh storage in America/New_York -> Switch, then configure all Preferences & Notifications.
  const second = await loginAsAlice(browser, { timezoneId: 'America/New_York' });
  try {
    const { page, cleanup } = second;
    cleanup.trackPreferences();

    // Switch via the browser zone notice.
    const zoneBanner = page.getByRole('complementary', { name: 'Switch to America/New_York?' });
    await expect(zoneBanner).toBeVisible();
    await zoneBanner.getByRole('button', { name: 'Switch', exact: true }).click();
    await expect(zoneBanner).toBeHidden();
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).timeZone)
      .toBe('America/New_York');

    // Create a dated task so we can observe date/time formatting preferences on task rows.
    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;
    const sampleTitle = uniqueLabel('FormatSample');
    const sample = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: sampleTitle,
      dateKind: 'datetime',
      dueDate: '2027-03-05',
      dueTime: '15:45',
      timeZone: null,
    });
    cleanup.trackTask(sample.id);

    // Open Settings -> Preferences.
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();

    const prefs = page.getByRole('group', { name: 'Preferences' });
    await expect(prefs).toBeVisible();

    // Change Time zone back to Europe/Madrid.
    await prefs.getByLabel('Time zone', { exact: true }).fill('Europe/Madrid');
    await prefs.getByRole('button', { name: 'Save time zone', exact: true }).click();
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).timeZone)
      .toBe('Europe/Madrid');

    // Change week start, date format, 12-hour clock, default all-day reminder time, and theme.
    await prefs.getByLabel('First day of the week').selectOption('7');
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).weekStart)
      .toBe(7);

    await prefs.getByLabel('Date format').selectOption('MM/dd/yyyy');
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).dateFormat)
      .toBe('MM/dd/yyyy');

    await prefs.getByLabel('Time format').selectOption('false');
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).timeFormat24h)
      .toBe(false);

    await prefs.getByLabel('Default all-day reminder time', { exact: true }).fill('07:30 AM');
    await prefs.getByRole('button', { name: 'Save reminder time', exact: true }).click();
    await expect
      .poll(async () => (await apiGetJson<MeProfile>(page, '/api/v1/me')).defaultAlldayReminderTime)
      .toBe('07:30');

    // Theme selector applies and removes the `.dark` class on <html>.
    await prefs.getByLabel('Appearance').selectOption('dark');
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await prefs.getByLabel('Appearance').selectOption('light');
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    // Verify formatted date/time reflects MM/dd/yyyy + 12-hour clock on the task row in Inbox.
    await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp(sampleTitle) })).toContainText(
      '03/05/2027',
    );
    await expect(page.getByRole('button', { name: new RegExp(sampleTitle) })).toContainText(
      /0?3:45\s*PM/i,
    );

    // --- Notification settings + Send test notification + Notification Report ---
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByText(/Browser permission/)).toBeVisible();
    await expect(page.getByLabel('Device name', { exact: true })).toHaveValue(/.+/);
    await expect(page.getByRole('heading', { name: 'Subscribed devices' })).toBeVisible();

    const testPushBtn = page.getByRole('button', { name: 'Send test notification', exact: true });
    await expect(testPushBtn).toBeVisible();
    await testPushBtn.click();
    await expect(
      page.getByText(/Attempted \d+, accepted \d+, failed \d+, gone \d+\./),
    ).toBeVisible();

    // Notification report expands and fetches range metrics cleanly.
    const reportToggle = page.getByRole('button', { name: 'Report', exact: true });
    await reportToggle.click();
    await expect(page.getByLabel('Report range')).toBeVisible();
    await page.getByLabel('Report range').selectOption('30');
    await expect(page.getByRole('table', { name: 'Daily notification activity' })).toBeVisible();
  } finally {
    await second.cleanup.run();
    await second.context.close();
  }
});
