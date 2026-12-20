// Fixed-clock Playwright E2E spec exercising the existing server clock test hook
// (`createApp({ nowInstant })`) in `apps/server/src/test/e2e-clock-server.ts` alongside
// Playwright's `page.clock` API, throwaway PostgreSQL 18, FakeIdp, and FakePushServer.
// Covers:
//   1. Smart lists rolling across midnight in a fixed profile time zone (`Europe/Madrid`,
//      2026-06-15 23:55 -> 2026-06-16 00:05).
//   2. Real encrypted RFC 8291 Web Push test notification, scheduled reminder delivery, and
//      Notification Report metrics in Settings.
import { expect, test } from '@playwright/test';
import { ClockHarness, signInViaFakeOidc } from './clock-harness.js';
import { apiGetJson, apiPostJson, newUuidV7 } from './helpers.js';

// This spec uses an ephemeral throwaway server + FakeIdp destroyed in `finally` (never live
// Pocket ID or live pod sessions), so retaining traces on failure is safe here.
test.use({ trace: 'retain-on-failure' });

test('fixed server clock hook: smart lists across midnight (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report', async ({
  browser,
}) => {
  // 2026-06-15 23:55:00+02:00 in Europe/Madrid = 2026-06-15T21:55:00Z.
  const beforeMidnightIso = '2026-06-15T21:55:00Z';
  const afterMidnightIso = '2026-06-15T22:05:00Z';
  const afterReminderIso = '2026-06-15T22:10:05Z';

  const harness = await ClockHarness.start(beforeMidnightIso);
  const { publicUrl, fakeDevice } = harness.info;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
    timezoneId: 'Europe/Madrid',
  });

  try {
    const page = await context.newPage();

    // Real OIDC Authorization Code + PKCE login against FakeIdp.
    expect(await signInViaFakeOidc(page, harness, 'alice')).toBe(302);
    await page.waitForURL(`${publicUrl}/`);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    // Install Playwright browser clock matching the server clock hook.
    await page.clock.install({ time: new Date(beforeMidnightIso) });
    await page.goto(publicUrl);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    // Seed tasks spanning today (all-day + 23:58 timed), tomorrow (+ dated subtask), +2d, and +7d.
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 15',
        dateKind: 'allday',
        dueDate: '2026-06-15',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight Timed 2358',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '23:58',
        timeZone: null,
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 16',
        dateKind: 'allday',
        dueDate: '2026-06-16',
      },
      201,
      publicUrl,
    );
    const parent = await apiPostJson<{ id: string }>(
      page,
      '/api/v1/tasks',
      { id: newUuidV7(), listId: inboxId, title: 'Midnight Parent' },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        parentId: parent.id,
        title: 'Midnight Subtask 16',
        dateKind: 'allday',
        dueDate: '2026-06-16',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 17',
        dateKind: 'allday',
        dueDate: '2026-06-17',
      },
      201,
      publicUrl,
    );
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Midnight AllDay 22',
        dateKind: 'allday',
        dueDate: '2026-06-22',
      },
      201,
      publicUrl,
    );

    const overdueSection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Overdue', level: 2 }),
    });
    const todaySection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Today', level: 2 }),
    });

    // --- 1. At 23:55 Europe/Madrid (before midnight) ---
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(overdueSection.locator('ul li')).toHaveCount(0);
    await expect(todaySection.getByRole('button', { name: /^Midnight AllDay 15/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /^Midnight Timed 2358/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /^Midnight AllDay 16/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 16/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Midnight Subtask 16/ })).toContainText(
      'Subtask of Midnight Parent',
    );
    await expect(page.getByRole('button', { name: /^Midnight AllDay 17/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Next 7 Days', exact: true }).click();
    await expect(page.getByRole('heading', { name: /15\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /21\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 22/ })).toHaveCount(0);

    // --- 2. Advance BOTH server clock hook and browser clock by 10 minutes across midnight ---
    await harness.setNow(afterMidnightIso);
    await page.clock.setFixedTime(new Date(afterMidnightIso));
    await page.reload();

    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(overdueSection.getByRole('button', { name: /^Midnight AllDay 15/ })).toBeVisible();
    await expect(
      overdueSection.getByRole('button', { name: /^Midnight Timed 2358/ }),
    ).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /^Midnight AllDay 16/ })).toBeVisible();
    await expect(todaySection.getByRole('button', { name: /^Midnight Subtask 16/ })).toContainText(
      'Subtask of Midnight Parent',
    );

    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 17/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 16/ })).toHaveCount(0);

    await page.getByRole('button', { name: 'Next 7 Days', exact: true }).click();
    await expect(page.getByRole('heading', { name: /16\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: /22\/06\/2026/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 22/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Midnight AllDay 15/ })).toHaveCount(0);

    // --- 3. Subscribed device, encrypted test notification, scheduled reminder & Report ---
    await apiPostJson(
      page,
      '/api/v1/push/subscriptions',
      {
        endpoint: fakeDevice.endpoint,
        keys: { p256dh: fakeDevice.p256dh, auth: fakeDevice.auth },
        deviceLabel: 'E2E Clock Browser',
      },
      201,
      publicUrl,
    );

    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('E2E Clock Browser', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Send test notification', exact: true }).click();
    await expect(page.getByText('Attempted 1, accepted 1, failed 0, gone 0.')).toBeVisible();

    const testPayloads = await harness.getPushPayloads();
    expect(testPayloads).toHaveLength(1);
    expect(testPayloads[0]!.payload).toMatchObject({ title: 'BrinkeTask test notification' });

    // Create a task with a reminder at 00:10, advance clock to 00:10:05, run scheduler tick.
    await harness.resetPush();
    await apiPostJson(
      page,
      '/api/v1/tasks',
      {
        id: newUuidV7(),
        listId: inboxId,
        title: 'Push Reminder Task',
        dateKind: 'datetime',
        dueDate: '2026-06-16',
        dueTime: '00:10',
        timeZone: null,
        reminders: [{ id: newUuidV7(), kind: 'offset', offsetMinutes: 0 }],
      },
      201,
      publicUrl,
    );

    await harness.setNow(afterReminderIso);
    await page.clock.setFixedTime(new Date(afterReminderIso));
    await harness.runSchedulerTick();

    const reminderPayloads = await harness.getPushPayloads();
    expect(reminderPayloads).toHaveLength(1);
    expect(reminderPayloads[0]!.payload).toMatchObject({
      title: 'Push Reminder Task',
      token: expect.any(String),
    });

    // Open Notification Report in Settings and assert 100% <60 s SLA pass.
    await page.getByRole('button', { name: 'Report', exact: true }).click();
    await expect(page.getByText('Pass · 1 of 1 eligible (100%)')).toBeVisible();
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});
