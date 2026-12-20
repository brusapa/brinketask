// E2E tests for Smart Lists (Today with Overdue, Tomorrow, Next 7 Days, sort modes, dated
// subtasks with parent references) against the live Podman pod with real OIDC login, verifying
// civil midnight rollover across a profile time zone transition.
import { expect } from '@playwright/test';
import {
  addCivilDays,
  apiGetJson,
  apiPatchJson,
  apiPostJson,
  findMidnightZonePair,
  loginAsAlice,
  newUuidV7,
  test,
  uniqueLabel,
  type MeProfile,
} from './helpers.js';

// Disable retained browser artifacts so the imported live session cookie is never captured.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('smart lists (Today, Tomorrow, Next 7 Days, sort, dated subtask) roll across civil midnight', async ({
  browser,
  aliceSessionCookie,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser, aliceSessionCookie);
  try {
    await cleanup.trackPreferences();

    const { beforeZone, afterZone, beforeDate, afterDate } = findMidnightZonePair(Date.now());
    const dayAfterNext = addCivilDays(afterDate, 1);

    // Start in beforeZone (civil date = beforeDate).
    const me = await apiGetJson<MeProfile>(page, '/api/v1/me');
    const updatedBefore = await apiPatchJson<MeProfile>(page, '/api/v1/me', {
      version: me.version,
      timeZone: beforeZone,
    });

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    const todayLowTitle = uniqueLabel('SmartTodayLow');
    const todayHighTitle = uniqueLabel('SmartTodayHigh');
    const tomorrowTitle = uniqueLabel('SmartTomorrow');
    const parentTitle = uniqueLabel('SmartParent');
    const subtaskTitle = uniqueLabel('SmartSubtask');
    const thirdDayTitle = uniqueLabel('SmartThirdDay');

    const tLow = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: todayLowTitle,
      priority: 1,
      dateKind: 'allday',
      dueDate: beforeDate,
    });
    cleanup.trackTask(tLow.id);

    const tHigh = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: todayHighTitle,
      priority: 5,
      dateKind: 'allday',
      dueDate: beforeDate,
    });
    cleanup.trackTask(tHigh.id);

    const tTomorrow = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: tomorrowTitle,
      dateKind: 'allday',
      dueDate: afterDate,
    });
    cleanup.trackTask(tTomorrow.id);

    const parent = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: parentTitle,
    });
    cleanup.trackTask(parent.id);

    const subtask = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      parentId: parent.id,
      title: subtaskTitle,
      dateKind: 'allday',
      dueDate: afterDate,
    });
    cleanup.trackTask(subtask.id);

    const tThird = await apiPostJson<{ id: string }>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: thirdDayTitle,
      dateKind: 'allday',
      dueDate: dayAfterNext,
    });
    cleanup.trackTask(tThird.id);

    await page.reload();

    // --- Before midnight (beforeZone, civil date = beforeDate) ---
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
    const todaySection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Today', level: 2 }),
    });
    const overdueSection = page.locator('section', {
      has: page.getByRole('heading', { name: 'Overdue', level: 2 }),
    });
    await expect(
      todaySection.getByRole('button', { name: new RegExp('^' + todayLowTitle) }),
    ).toBeVisible();
    await expect(
      todaySection.getByRole('button', { name: new RegExp('^' + todayHighTitle) }),
    ).toBeVisible();
    await expect(
      overdueSection.getByRole('button', { name: new RegExp('^' + todayLowTitle) }),
    ).toHaveCount(0);

    // Sort by Priority puts High priority before Low priority.
    await page.getByLabel('Sort by').selectOption('priority');
    await expect
      .poll(async () => {
        const titles = await todaySection.locator('ul button').allTextContents();
        const highIdx = titles.findIndex((text) => text.includes(todayHighTitle));
        const lowIdx = titles.findIndex((text) => text.includes(todayLowTitle));
        return highIdx >= 0 && lowIdx >= 0 && highIdx < lowIdx;
      })
      .toBe(true);

    // Tomorrow shows tomorrowTitle and the dated subtask with its parent reference.
    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + tomorrowTitle) })).toBeVisible();
    const subtaskRow = page.getByRole('button', { name: new RegExp('^' + subtaskTitle) });
    await expect(subtaskRow).toBeVisible();
    await expect(subtaskRow).toContainText(`Subtask of ${parentTitle}`);

    // Next 7 Days groups into 7 daily sections including today, tomorrow and third day.
    await page.getByRole('button', { name: 'Next 7 Days', exact: true }).click();
    await expect(page.locator('main section')).toHaveCount(7);
    await expect(
      page.getByRole('button', { name: new RegExp('^' + todayHighTitle) }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + tomorrowTitle) })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + thirdDayTitle) })).toBeVisible();

    // --- Cross midnight into afterZone (civil date = afterDate) ---
    await apiPatchJson<MeProfile>(page, '/api/v1/me', {
      version: updatedBefore.version,
      timeZone: afterZone,
    });
    await page.reload();

    // Today now places beforeDate tasks in Overdue and afterDate tasks + subtask in Today.
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(
      overdueSection.getByRole('button', { name: new RegExp('^' + todayLowTitle) }),
    ).toBeVisible();
    await expect(
      overdueSection.getByRole('button', { name: new RegExp('^' + todayHighTitle) }),
    ).toBeVisible();
    await expect(
      todaySection.getByRole('button', { name: new RegExp('^' + tomorrowTitle) }),
    ).toBeVisible();
    const todaySubtaskRow = todaySection.getByRole('button', {
      name: new RegExp('^' + subtaskTitle),
    });
    await expect(todaySubtaskRow).toBeVisible();
    await expect(todaySubtaskRow).toContainText(`Subtask of ${parentTitle}`);

    // Tomorrow now shows dayAfterNext (and no longer tomorrowTitle).
    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + thirdDayTitle) })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + tomorrowTitle) })).toHaveCount(
      0,
    );
  } finally {
    try {
      await cleanup.run();
    } finally {
      await context.close();
    }
  }
});
