import { expect, test } from '@playwright/test';
import { ClockHarness, signInViaFakeOidc } from './clock-harness.js';
import { apiGetJson, apiPostJson, newUuidV7 } from './helpers.js';

test('reorders with the pointer, moves to Inbox, restores position and focuses Quick Add', async ({
  browser,
}) => {
  const time = '2026-06-15T10:00:00Z';
  const harness = await ClockHarness.start(time);
  try {
    const context = await browser.newContext({
      baseURL: harness.info.publicUrl,
      viewport: { width: 1280, height: 840 },
    });
    try {
      const page = await context.newPage();
      expect(await signInViaFakeOidc(page, harness, 'alice')).toBe(302);
      await page.clock.install({ time: new Date(time) });
      const list = await apiPostJson<{ id: string }>(
        page,
        '/api/v1/lists',
        {
          id: newUuidV7(),
          name: 'Reading',
        },
        201,
        harness.info.publicUrl,
      );
      const titles = ['Review the outline', 'Check references'];
      for (const title of titles)
        await apiPostJson(
          page,
          '/api/v1/tasks',
          { id: newUuidV7(), title, listId: list.id },
          201,
          harness.info.publicUrl,
        );
      await page.goto('/');
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Reading').click();
      const input = page.getByLabel('Add a task…');
      for (const key of ['n', 'q']) {
        await button('Reading').focus();
        await page.keyboard.press(key);
        await expect(input).toBeFocused();
      }
      const rows = page.locator('.task-list li');
      const original = await apiGetJson<{ tasks: { id: string; sortKey: string }[] }>(
        page,
        '/api/v1/lists/' + list.id + '/tasks',
      );
      await rows.nth(1).dragTo(rows.first(), { targetPosition: { x: 10, y: 2 } });
      await expect(rows.first()).toContainText(titles[1]!);
      const persisted = () =>
        apiGetJson<{ tasks: { id: string; sortKey: string }[] }>(
          page,
          '/api/v1/lists/' + list.id + '/tasks',
        );
      await expect
        .poll(async () => (await persisted()).tasks.map((t) => t.id))
        .toEqual(original.tasks.map((t) => t.id).reverse());
      const ordered = await persisted();
      await rows.first().dragTo(button('Inbox'));
      await expect(page.locator('.notice').filter({ hasText: 'Moved to Inbox' })).toBeVisible();
      await expect(rows).toHaveCount(1);
      await button('Undo').click();
      await expect(rows.first()).toContainText(titles[1]!);
      expect((await persisted()).tasks.map(({ id, sortKey }) => ({ id, sortKey }))).toEqual(
        ordered.tasks.map(({ id, sortKey }) => ({ id, sortKey })),
      );
      if (process.env.TASK_ORDER_SCREENSHOTS) {
        await page.getByLabel('Options for Check references').click();
        await expect(button('Move down')).toBeVisible();
        for (const theme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: theme });
          await expect
            .poll(() => page.locator('html').evaluate((el) => el.classList.contains('dark')))
            .toBe(theme === 'dark');
          await page.locator('.task-list').screenshot({
            path: process.env.TASK_ORDER_SCREENSHOTS + '/task-order-' + theme + '.png',
          });
        }
      }
    } finally {
      await context.close();
    }
  } finally {
    await harness.stop();
  }
});
