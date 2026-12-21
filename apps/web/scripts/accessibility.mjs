/* global window, document, getComputedStyle */
// Run from the repository root with nix develop -c pnpm --filter @brinketask/web audit:a11y
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { preview } from 'vite';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { auditInstant, auditResponse } from '../src/audit-fixture.test-data.ts';

const dist = join(import.meta.dirname, '../dist');

const axe = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const browser = await chromium.launch();
const failures = [];
let server;
try {
  server = await preview({
    configFile: false,
    root: join(dist, '..'),
    build: { outDir: dist },
    preview: { port: 0 },
  });
  const origin = server.resolvedUrls.local[0];
  for (const width of [1280, 390])
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        colorScheme: theme,
        timezoneId: 'Europe/Madrid',
        serviceWorkers: 'block',
      });
      await page.clock.setFixedTime(auditInstant);
      await page.addInitScript((instant) => {
        if (globalThis.Temporal)
          globalThis.Temporal.Now.instant = () => globalThis.Temporal.Instant.from(instant);
      }, auditInstant);
      let state = 'ready';
      await page.route('**/*', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.startsWith('/api/')) {
          let response = auditResponse(path, state);
          if (path.endsWith('/me') && route.request().method() === 'PATCH')
            response = Response.json({
              ...(await response.json()),
              ...route.request().postDataJSON(),
            });
          return route.fulfill({
            status: response.status,
            contentType: 'application/json',
            body: await response.text(),
          });
        }
        if (new URL(route.request().url()).origin === new URL(origin).origin)
          return route.continue();
        return route.abort();
      });
      const button = (name) => page.getByRole('button', { name, exact: true });
      const nav = async () => {
        if (width === 390 && !(await button('Today').isVisible())) await button('My lists').click();
      };
      async function audit(view) {
        const result = await page.evaluate(async () => {
          const { violations, passes } = await window.axe.run(document);
          if (
            !passes.some((rule) => rule.id === 'color-contrast') &&
            !violations.some((rule) => rule.id === 'color-contrast')
          )
            throw new Error('No evaluated color contrast checks');
          const sizes = [
            ...document.querySelectorAll(
              'button,a[href],input:not([type=hidden]),select,textarea,summary,[draggable=true],[role=menuitem],[role=checkbox]',
            ),
          ]
            .filter((el) => el.checkVisibility() && !el.closest('[inert],[aria-hidden=true]'))
            .flatMap((el) => {
              const { width, height } = el.getBoundingClientRect();
              return width < 24 || height < 24 ? [[el.outerHTML.slice(0, 120), width, height]] : [];
            });
          return [
            ...violations
              .filter((v) => ['serious', 'critical'].includes(v.impact))
              .map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
            ...sizes,
          ];
        });
        if (result.length) failures.push({ width, theme, view, result });
      }
      async function load() {
        await page.goto(origin);
        await page.addScriptTag({ path: axe });
        assert.equal(
          await page.locator('html').evaluate((el) => el.classList.contains('dark')),
          theme === 'dark',
        );
      }
      await load();
      const row = page.getByRole('button', { name: /^Review draft/ });
      await expect(row).toBeVisible();
      await audit('Inbox');
      await row.click({ button: 'right' });
      await expect(page.getByRole('menu')).toBeVisible();
      await audit('Task context menu');
      if (process.env.MENU_SCREENSHOTS && width === 1280)
        await page.screenshot({
          path: join(
            import.meta.dirname,
            '../../../design/shots/impl/context-menu-' + theme + '.png',
          ),
        });
      await page.keyboard.press('Escape');
      const orderOptions = page.getByLabel('Task actions for Review draft', { exact: true });
      await orderOptions.click();
      await expect(page.getByRole('menuitem', { name: 'Move down' })).toBeVisible();
      await audit('Task order options');
      await page.keyboard.press('Escape');
      await page.getByRole('checkbox', { name: 'Complete Review draft' }).focus();
      await page.keyboard.press('Tab');
      await expect(row).toBeFocused();
      assert.ok(
        await row.evaluate(
          (el) =>
            el.matches(':focus-visible') &&
            (getComputedStyle(el).boxShadow !== 'none' ||
              getComputedStyle(el).outlineStyle !== 'none'),
        ),
      );
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('button', { name: /^Second draft/ })).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(row).toBeFocused();
      if (width === 390) {
        await nav();
        await button('Today').focus();
        await page.keyboard.press('Escape');
        await expect(button('My lists')).toBeFocused();
      }
      await row.click();
      const parts = page.locator('.detail');
      const itemOptions = parts.getByLabel('Options for Send notes');
      await expect(parts.getByRole('checkbox', { name: 'Review outline' })).toBeVisible();
      await expect(parts.locator('time')).toHaveAttribute('datetime', '2026-01-02T14:30:00');
      if (process.env.PARTS_SCREENSHOTS && width === 1280)
        await parts.screenshot({
          path: join(
            import.meta.dirname,
            '../../../design/shots/impl/task-parts-' + theme + '.png',
          ),
        });
      await itemOptions.click();
      await expect(
        parts.locator('details[open]').getByRole('button', { name: 'Delete' }),
      ).toBeVisible();
      await audit('Checklist options');
      await page.keyboard.press('Escape');
      await expect(itemOptions).toBeFocused();
      await button('Open Review outline').click();
      const back = button('Back to Review draft');
      await expect(back).toBeVisible();
      await audit('Subtask with parent breadcrumb');
      await back.click();
      await button('Add reminder').click();
      // The recurrence fieldset leaves the least width for the seven day columns.
      await page.setViewportSize({ width: width === 390 ? 320 : 761, height: 900 });
      await page.getByRole('combobox', { name: /^Repeat\b(?! from)/ }).selectOption('daily');
      await page.getByRole('combobox', { name: /^Ends\b/ }).selectOption('until');
      const calendar = button('Choose End date');
      await calendar.click();
      const grid = page.locator('[data-calendar-open] .grid-cols-7');
      assert.ok(
        await grid.evaluate((el) => {
          const bounds = el.getBoundingClientRect();
          const panel = el.closest('.detail').getBoundingClientRect();
          return (
            bounds.left >= panel.left &&
            bounds.right <= panel.right &&
            el.contains(document.activeElement) &&
            [...el.querySelectorAll('button')].every((day) => {
              const rect = day.getBoundingClientRect();
              return (
                rect.width >= 24 &&
                rect.height >= 24 &&
                rect.left >= bounds.left - 1 &&
                rect.right <= bounds.right + 1 &&
                rect.width <= bounds.width / 7 + 1
              );
            })
          );
        }),
      );
      await audit('Task details with calendar open');
      await page.keyboard.press('Escape');
      await expect(calendar).toBeFocused();
      if (width === 1280) {
        const input = page.getByLabel('End date', { exact: true });
        await input.focus();
        await page.setViewportSize({ width: 390, height: 900 });
        await expect(
          page.getByRole('dialog').getByLabel('End date', { exact: true }),
        ).toBeFocused();
        await page.setViewportSize({ width, height: 900 });
        await expect(
          page.locator('aside.detail').getByLabel('End date', { exact: true }),
        ).toBeFocused();
      } else {
        await page.setViewportSize({ width, height: 900 });
      }
      await page.keyboard.press('Escape');
      await expect(row).toBeFocused();
      await page.keyboard.press('/');
      const search = page.getByRole('searchbox');
      await expect(search).toBeFocused();
      await search.fill('draft');
      const match = page.getByRole('dialog').getByRole('button', { name: /Review draft Inbox/ });
      await expect(match).toBeVisible();
      await audit('Search results');
      await match.press('Shift+F10');
      await expect(page.getByRole('menuitem', { name: 'Due date' })).toBeFocused();
      await audit('Search result context menu');
      await page.keyboard.press('Escape');
      await expect(match).toBeFocused();
      if (process.env.SEARCH_SCREENSHOTS && (width !== 390 || theme === 'light')) {
        const name = width === 390 ? 'mobile' : 'desktop-' + theme;
        await page.screenshot({
          path: join(import.meta.dirname, '../../../design/shots/impl/search-' + name + '.png'),
        });
      }
      await match.focus();
      await page.keyboard.press('Enter');
      await expect(button('Add reminder')).toBeVisible();
      await audit('Search detail');
      await page.keyboard.press('Escape');
      await expect(match).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(row).toBeFocused();
      for (const kind of ['folder', 'list', 'tag']) {
        await nav();
        const opener = button('Create ' + kind);
        await opener.click();
        await audit('Create ' + kind);
        await page.keyboard.press('Escape');
        await expect(opener).toBeFocused();
      }
      await nav();
      const options = page.getByLabel('Options for Roadmap');
      await options.focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await expect(button('Edit')).toBeFocused();
      await audit('List options');
      await page.keyboard.press('Escape');
      await expect(options).toBeFocused();
      for (const action of ['Edit', 'Delete']) {
        await options.click();
        await button(action).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await audit(action + ' list');
        await page.keyboard.press('Escape');
        await expect(options).toBeFocused();
      }
      const searchField = page.getByRole('textbox', { name: 'Search tasks' });
      assert.equal(
        await searchField.evaluate((el) => getComputedStyle(el).textAlign === 'center'),
        false,
      );
      const settings = button('Settings');
      assert.ok(
        await settings.evaluate(
          (el) => el.querySelector('svg') && el.parentElement.querySelector('small'),
        ),
      );
      if (width === 1280) {
        const edges = await settings.evaluate((gear) => {
          const footer = gear.closest('footer');
          const right = (el) => el.getBoundingClientRect().right;
          return {
            sidebar: right(footer.closest('.sidebar')),
            controls: [footer, ...footer.querySelectorAll('button')].map(right),
          };
        });
        for (const edge of edges.controls)
          assert.ok(
            edge <= edges.sidebar,
            `Footer edge ${edge} exceeds sidebar edge ${edges.sidebar}`,
          );
      }
      const appearance = page.getByRole('group', { name: 'Appearance' });
      const opposite = theme === 'dark' ? 'light' : 'dark';
      await appearance.getByRole('button', { name: opposite, exact: false }).click();
      assert.equal(
        await page.locator('html').evaluate((el) => el.classList.contains('dark')),
        opposite === 'dark',
      );
      await appearance.getByRole('button', { name: 'System' }).click();
      assert.equal(
        await page.locator('html').evaluate((el) => el.classList.contains('dark')),
        theme === 'dark',
      );
      for (const [view, marker] of [
        ['Today', 'Overdue'],
        ['Tomorrow', 'Tomorrow draft'],
        ['Next 7 Days', 'Friday, 02/01/2026'],
        ['Completed', 'Proofread draft'],
        ['Roadmap', 'No open tasks in this list.'],
        ['Planning', 'Planning'],
        ['Settings', 'Subscribed devices'],
      ]) {
        await nav();
        await button(view).click();
        await expect(
          view === 'Next 7 Days' || view === 'Today'
            ? page.getByRole('heading', { name: new RegExp(marker) })
            : view === 'Tomorrow'
              ? page.getByRole('checkbox', { name: 'Complete ' + marker })
              : page.getByRole('main').getByText(marker, { exact: true }),
        ).toBeVisible();
        if (view === 'Today') {
          const rows = page.locator('.task-list li');
          await expect(rows).toHaveCount(3);
          await expect(
            rows.getByRole('button', { name: 'Review outline', exact: true }),
          ).toHaveAccessibleDescription(/Reminders Today, 14:30/);
          const columns = await rows.evaluateAll((items) =>
            items.map((item) => {
              const actions = item.querySelectorAll('[aria-haspopup=menu],summary');
              const date = item.querySelector('time').getBoundingClientRect();
              return {
                buttons: actions.length,
                menu: actions[0].getBoundingClientRect().right,
                date: date.right,
              };
            }),
          );
          for (const column of columns) {
            assert.equal(column.buttons, 1);
            assert.equal(column.menu, columns[0].menu);
            if (width === 1280) assert.equal(column.date, columns[0].date);
          }
          if (process.env.LISTS_SCREENSHOTS && (width === 1280 || theme === 'light')) {
            if (width === 1280) {
              await row.click();
              await expect(parts.getByLabel('Title', { exact: true })).toHaveValue('Review draft');
            }
            await page.screenshot({
              path: join(
                import.meta.dirname,
                '../../../design/shots/impl/lists-after-' +
                  (width === 1280 ? theme : 'mobile') +
                  '.png',
              ),
            });
            if (width === 1280) await page.keyboard.press('Escape');
          }
        }
        if (view === 'Planning') await expect(row).toBeVisible();
        await audit(view);
        if (view === 'Settings' && width === 1280 && process.env.PREFS_SCREENSHOTS)
          await page.screenshot({
            path: join(
              import.meta.dirname,
              '../../../design/shots/impl/preferences-' + theme + '.png',
            ),
          });
      }
      for (state of ['empty', 'error']) {
        await load();
        await expect(
          page.getByText(state === 'empty' ? 'No open tasks in this list.' : 'Try again', {
            exact: true,
          }),
        ).toBeVisible();
        await audit(state);
      }
      await page.close();
    }
} finally {
  try {
    await browser.close();
  } finally {
    await server?.close();
  }
}
assert.deepEqual(failures, []);
console.log('Accessibility, contrast and target checks passed in both themes and viewports.');
