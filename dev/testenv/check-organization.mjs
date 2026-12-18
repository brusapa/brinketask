import { chromium, expect } from '@playwright/test';
import { networkInterfaces } from 'node:os';
import assert from 'node:assert/strict';
const listId = '0193b5a0-0000-7000-8000-000000000001';
const taskId = '0193b5a0-0000-7000-8000-000000000002';
const eventId = '0193b5a0-0000-7000-8000-000000000003';
const stamp = '2026-01-01T00:00:00Z';
const task = {
  id: taskId,
  listId,
  parentId: null,
  createdBy: listId,
  title: 'Review project outline',
  description: '',
  priority: 0,
  status: 'open',
  completedAt: null,
  completedBy: null,
  sortKey: 'a0',
  dateKind: 'none',
  dueDate: null,
  dueTime: null,
  timeZone: null,
  dueAt: null,
  rrule: null,
  repeatFrom: null,
  seriesStart: null,
  occurrenceCount: 0,
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  checklist: [],
  reminders: [],
  tagIds: [],
  subtasks: [],
};
const base = {
  id: listId,
  name: 'Inbox',
  sortKey: 'a0',
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
};
const lists = [{ ...base, kind: 'inbox', color: null, folderId: null }];
const folders = [];
const tags = [{ ...base, id: eventId, name: 'Planning', color: '#2563eb' }];
const writes = [];
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    serviceWorkers: 'block',
  });
  const origin =
    'https://' +
    Object.values(networkInterfaces())
      .flat()
      .find((a) => a.internal && a.family === 'IPv4').address;
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (!path.startsWith('/api/'))
      return route.fulfill({ path: 'apps/web/dist' + (path === '/' ? '/index.html' : path) });
    const [, , , kind, id, child] = path.split('/');
    const method = route.request().method();
    let json;
    if (method === 'GET') {
      if (kind === 'me')
        json = {
          id: listId,
          email: null,
          displayName: null,
          timeZone: 'UTC',
          locale: 'en',
          weekStart: 1,
          dateFormat: 'dd/MM/yyyy',
          timeFormat24h: true,
          defaultAlldayReminderTime: '06:00',
          theme: 'system',
          version: 1,
        };
      if (kind === 'folders') json = { folders };
      if (kind === 'tags') json = { tags };
      if (kind === 'lists')
        json = child === 'tasks' ? { tasks: id === task.listId ? [task] : [] } : { lists };
    } else {
      const body = route.request().postDataJSON();
      writes.push([kind, method, body]);
      if (method === 'POST') {
        const collection = kind === 'folders' ? folders : lists;
        json = {
          ...base,
          ...body,
          sortKey: 'a' + (kind === 'lists' ? collection.length - 1 : collection.length),
          ...(kind === 'lists' ? { kind: 'normal' } : {}),
        };
        collection.push(json);
      } else if (method === 'PATCH') {
        const row = kind === 'tasks' ? task : lists.find((l) => l.id === id);
        assert.equal(body.version, row.version);
        Object.assign(row, body, { version: row.version + 1 });
        lists.sort(
          (a, b) =>
            Number(b.kind === 'inbox') - Number(a.kind === 'inbox') ||
            compare(a.sortKey, b.sortKey) ||
            compare(a.id, b.id),
        );
        json = row;
      }
    }
    assert.ok(json);
    return route.fulfill({ json });
  });
  await page.goto(origin);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const create = async (kind, name) => {
    const trigger = button('Create ' + kind);
    await trigger.click();
    await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
    await page.getByLabel('Name', { exact: true }).fill(name);
    if (kind === 'list')
      await page.getByLabel('Folder', { exact: true }).selectOption({ label: 'Projects' });
    await button('Save changes').click();
    await expect(trigger).toBeFocused();
  };
  await button('Create folder').click();
  await page.keyboard.press('Shift+Tab');
  await expect(button('Save changes')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button('Create folder')).toBeFocused();
  await create('folder', 'Projects');
  await create('list', 'Reference');
  await create('list', 'Roadmap');
  await button(task.title).click();
  await page.getByLabel('Move to list').selectOption({ label: 'Roadmap' });
  assert.equal(writes.length, 3);
  await button('Move').click();
  await expect(page.getByRole('heading', { name: 'Inbox' })).toBeFocused();
  await button('Roadmap').click();
  await expect(button(task.title)).toBeVisible();
  const options = page.getByLabel('Options for Roadmap');
  await options.press('Enter');
  await button('Move up').press('Enter');
  await expect(options).toBeFocused();
  await expect.poll(() => lists.filter((l) => l.kind === 'normal')[0].name).toBe('Roadmap');
  assert.equal(lists[0].kind, 'inbox');
  assert.equal(lists[1].sortKey, 'Zz');
  assert.deepEqual(
    writes.map(([kind, method]) => [kind, method]),
    [
      ['folders', 'POST'],
      ['lists', 'POST'],
      ['lists', 'POST'],
      ['tasks', 'PATCH'],
      ['lists', 'PATCH'],
    ],
  );
  await button(task.title).click();
  const shot = (suffix) =>
    page.screenshot({
      path: 'design/shots/impl/organization-' + suffix + '.png',
      animations: 'disabled',
    });
  await shot('desktop-light');
  await page.getByLabel('Appearance').selectOption('dark');
  await shot('desktop-dark');
  await page.getByLabel('Appearance').selectOption('light');
  await button('Close details').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('My lists').click();
  await expect(button('Roadmap')).toBeVisible();
  await shot('mobile');
  await button('Roadmap').dragTo(button('Reference'));
  await expect.poll(() => lists.filter((l) => l.kind === 'normal')[0].name).toBe('Reference');
  assert.equal(writes.length, 6);
  assert.deepEqual(writes.at(-1).slice(0, 2), ['lists', 'PATCH']);
  console.log(
    'Passed organization flow, focus checks, six writes including pointer reorder and three captures.',
  );
} finally {
  await browser.close();
}
