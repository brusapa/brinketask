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
      const parentId = newUuidV7();
      for (const [index, title] of titles.entries())
        await apiPostJson(
          page,
          '/api/v1/tasks',
          { id: index === 0 ? parentId : newUuidV7(), title, listId: list.id },
          201,
          harness.info.publicUrl,
        );
      for (const title of ['Read introduction', 'Read conclusion'])
        await apiPostJson(
          page,
          '/api/v1/tasks',
          { id: newUuidV7(), title, parentId },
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
      await test.step('Keep focus through consecutive keyboard reorders', async () => {
        const parent = button(titles[0]!);
        await parent.focus();
        for (const [key, index] of [
          ['ArrowDown', 1],
          ['ArrowUp', 0],
        ] as const) {
          await page.keyboard.press('Alt+' + key);
          await expect(rows.nth(index)).toContainText(titles[0]!);
          await expect(
            page.getByText('Moved ' + titles[0] + ' to position ' + (index + 1)),
          ).toBeVisible();
          await expect(parent).toBeFocused();
        }

        await parent.click();
        const rename = button('Rename Read introduction');
        await rename.focus();
        for (const [key, index] of [
          ['ArrowDown', 1],
          ['ArrowUp', 0],
        ] as const) {
          await page.keyboard.press('Alt+' + key);
          await expect(page.getByRole('button', { name: /^Rename Read / }).nth(index)).toHaveText(
            'Read introduction',
          );
          await expect(
            page.getByText('Moved Read introduction to position ' + (index + 1)),
          ).toBeVisible();
          await expect(rename).toBeFocused();
        }
        const summary = page.getByLabel('Options for Read introduction');
        await summary.click();
        await button('Move down').click();
        await expect(page.getByText('Moved Read introduction to position 2')).toBeVisible();
        await expect(summary).toBeFocused();
        await button('Close details').click();
      });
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
      await button(titles[0]!).click({ button: 'right' });
      await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeVisible();
      await page.keyboard.press('Escape');
      for (const action of ['Move to list', 'Complete', 'Delete']) {
        await button(titles[0]!).click({ modifiers: ['Control'] });
        await button(titles[1]!).click({ modifiers: ['Shift'] });
        await button('Selection actions').click();
        await page.getByRole('menuitem', { name: action, exact: true }).click();
        if (action === 'Move to list') await page.getByRole('menuitem', { name: 'Inbox' }).click();
        if (action === 'Complete') await button('No').click();
        await expect(rows).toHaveCount(0);
        await button('Undo').click();
        await expect(rows).toHaveCount(2);
      }
      await button(titles[1]!).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Duplicate' }).click();
      await expect(button(titles[1]!)).toHaveCount(2);
      await button(titles[1]!).last().press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Complete', exact: true }).click();
      await expect(button(titles[1]!)).toHaveCount(1);
      await button('Completed').click();
      await button(titles[1]!).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Reopen' }).click();
      await expect(button(titles[1]!)).toHaveCount(0);
      await button('Reading').click();
      await expect(button(titles[1]!)).toHaveCount(2);
      if (process.env.TASK_ORDER_SCREENSHOTS) {
        await page.getByLabel('Task actions for Check references').first().click();
        await expect(page.getByRole('menuitem', { name: 'Move down' })).toBeVisible();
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
