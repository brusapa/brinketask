import { chromium, expect } from '@playwright/test';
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
  title: 'Review weekly outline',
  description: '',
  priority: 0,
  status: 'open',
  completedAt: null,
  completedBy: null,
  sortKey: 'a0',
  dateKind: 'allday',
  dueDate: '2026-01-01',
  dueTime: null,
  timeZone: null,
  dueAt: null,
  rrule: 'FREQ=WEEKLY',
  repeatFrom: 'due',
  seriesStart: '2026-01-01',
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
const browser = await chromium.launch({ channel: 'chromium' });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 840 },
    serviceWorkers: 'block',
  });
  const origin = 'https://app.example.com';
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

      const row = { ...task, parent: null };
      if (kind === 'tags') json = child === 'tasks' ? { tasks: [row] } : { tags };
      if (kind === 'lists') json = child === 'tasks' ? { tasks: [task] } : { lists };
      if (kind === 'views') {
        if (id === 'today') json = { overdue: task.version === 1 ? [row] : [], today: [] };
        if (id === 'tomorrow')
          json = { tasks: [{ ...row, title: 'Gather references', dueDate: '2026-01-03' }] };
        if (id === 'next7')
          json = {
            days: Array.from({ length: 7 }, (_, i) => ({
              date: '2026-01-0' + (i + 2),
              tasks: i === 1 ? [{ ...row, title: 'Gather references', dueDate: '2026-01-03' }] : [],
            })),
          };
        if (id === 'completed') {
          const more = new URL(route.request().url()).searchParams.has('cursor');
          json = {
            items: [
              {
                id: more ? listId : eventId,
                completionId: eventId,
                taskId,
                listId,
                listName: 'Inbox',
                listColor: null,
                parentId: null,
                parent: null,
                title: more ? 'Archive notes' : 'Review weekly outline',
                priority: 0,
                isRecurring: !more,
                occurrenceDate: '2026-01-01',
                occurrenceTime: null,
                completedAt: more ? '2025-12-31T12:00:00Z' : stamp,
                completedBy: listId,
                tagIds: [],
              },
            ],
            nextCursor: more ? null : 'older',
          };
        }
      }
    } else if (child === 'complete') {
      assert.deepEqual(route.request().postDataJSON(), { version: 1 });
      Object.assign(task, { version: 2, dueDate: '2026-01-08' });
      json = {
        task,
        completion: {
          id: eventId,
          taskId,
          kind: 'completed',
          occurrenceDate: '2026-01-01',
          occurrenceTime: null,
          completedAt: stamp,
          completedBy: listId,
          revertsId: null,
        },
        seriesEnded: false,
      };
    }
    assert.ok(json);
    return route.fulfill({ json });
  });
  await page.goto(origin);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shot = (suffix) =>
    page.screenshot({
      path: 'design/shots/impl/smart-lists-' + suffix + '.png',
      animations: 'disabled',
    });
  await expect(page.getByRole('checkbox', { name: 'Complete ' + task.title })).toBeVisible();
  await button('Today').click();
  await expect(page.getByRole('heading', { name: 'Overdue' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Complete ' + task.title })).toBeVisible();
  await shot('desktop-light');
  await page.getByRole('checkbox', { name: 'Complete ' + task.title }).click();
  await expect(page.getByText('Next: Jan 8, 2026')).toBeVisible();
  await expect(button('Undo')).toBeEnabled();
  await button('Tomorrow').click();
  await expect(page.getByText('Gather references')).toBeVisible();
  await button('Planning').click();
  await expect(page.getByRole('checkbox', { name: 'Complete ' + task.title })).toBeVisible();
  await button('Completed').click();
  await button('Load more').click();
  await expect(button('Archive notes')).toBeVisible();
  await page.getByLabel('Appearance').selectOption('dark');
  await shot('desktop-dark');
  await page.getByLabel('Appearance').selectOption('light');
  await page.setViewportSize({ width: 390, height: 844 });
  await button('My lists').click();
  await button('Next 7 Days').click();
  await expect(page.getByText('Nothing planned')).toHaveCount(6);
  await expect(page.getByText('Gather references')).toBeVisible();
  await shot('mobile');
  console.log('Passed all six views, recurring feedback, pagination and three captures.');
} finally {
  await browser.close();
}
