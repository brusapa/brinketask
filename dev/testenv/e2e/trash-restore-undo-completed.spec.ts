// E2E tests for completion Undo (non-recurring and recurring), Completed view,
// and soft-delete (trash) + restore via Undo toast.
import { expect } from '@playwright/test';
import {
  addCivilDays,
  apiGetJson,
  apiPostJson,
  formatCivilInZone,
  loginAsAlice,
  newUuidV7,
  test,
  uniqueLabel,
} from './helpers.js';

// Disable retained browser artifacts so the imported live session cookie is never captured.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

interface TaskRow {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
}

function formatDmy(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  return `${d}/${m}/${y}`;
}

test('undo complete, recurring undo, Completed view, soft-delete and restore', async ({
  browser,
  aliceSessionCookie,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser, aliceSessionCookie);
  try {
    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    // Pick a civil date strictly in the future relative to the live server so a weekly
    // due-based recurrence advances by exactly 7 days instead of skipping overdue occurrences.
    const serverToday = formatCivilInZone(Date.now(), 'Europe/Madrid').date;
    const startDueDate = addCivilDays(serverToday, 10);
    const expectedNextDueDate = addCivilDays(startDueDate, 7);

    const oneOffTitle = uniqueLabel('OneOffDone');
    const recurringTitle = uniqueLabel('WeeklyDone');
    const trashTitle = uniqueLabel('TrashMe');

    const oneOff = await apiPostJson<TaskRow>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: oneOffTitle,
    });
    cleanup.trackTask(oneOff.id);

    const recurring = await apiPostJson<TaskRow>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: recurringTitle,
      dateKind: 'allday',
      dueDate: startDueDate,
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
    });
    cleanup.trackTask(recurring.id);

    const trashTask = await apiPostJson<TaskRow>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: trashTitle,
    });
    cleanup.trackTask(trashTask.id);

    await page.reload();
    await expect(page.getByRole('button', { name: new RegExp('^' + oneOffTitle) })).toBeVisible();
    await expect(
      page.getByRole('button', { name: new RegExp('^' + recurringTitle) }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + trashTitle) })).toBeVisible();

    // --- 1. Complete non-recurring task -> Undo restores it ---
    await page.getByRole('checkbox', { name: `Complete ${oneOffTitle}` }).click();
    await expect(page.getByText('Task completed')).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + oneOffTitle) })).toBeHidden();
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + oneOffTitle) })).toBeVisible();

    // Complete again for Completed view verification.
    await page.getByRole('checkbox', { name: `Complete ${oneOffTitle}` }).click();
    await expect(page.getByText('Task completed')).toBeVisible();

    // --- 2. Complete recurring task -> "Next: <date>" toast -> Undo restores previous occurrence ---
    await page.getByRole('checkbox', { name: `Complete ${recurringTitle}` }).click();
    await expect(page.getByText(`Next: ${formatDmy(expectedNextDueDate)}`)).toBeVisible();
    const undoResponse = page.waitForResponse(
      (res) => res.url().endsWith(`/api/v1/tasks/${recurring.id}/undo`) && res.status() === 200,
    );
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await undoResponse;
    const restoredRecurring = await apiGetJson<TaskRow>(page, `/api/v1/tasks/${recurring.id}`);
    expect(restoredRecurring.dueDate).toBe(startDueDate);

    // Complete recurring task again so its occurrence appears in Completed view.
    await page.getByRole('checkbox', { name: `Complete ${recurringTitle}` }).click();
    await expect(page.getByText(`Next: ${formatDmy(expectedNextDueDate)}`)).toBeVisible();

    // --- 3. Completed view lists both one-off and recurring completion entries ---
    await page.getByRole('button', { name: 'Completed', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Completed' })).toBeVisible();
    const oneOffCompletedBtn = page.getByRole('button', { name: oneOffTitle, exact: true });
    const recurringCompletedBtn = page.getByRole('button', { name: recurringTitle, exact: true });
    await expect(oneOffCompletedBtn).toBeVisible();
    await expect(recurringCompletedBtn).toBeVisible();
    await expect(page.getByText('Recurring').first()).toBeVisible();

    // Clicking a completed item opens its task detail panel.
    await recurringCompletedBtn.click();
    const detail = page.getByRole('complementary', { name: 'Task details' });
    await expect(detail).toBeVisible();
    await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(recurringTitle);
    await detail.getByRole('button', { name: 'Close details', exact: true }).click();

    // --- 4. Soft-delete (trash) + Restore via Undo toast ---
    await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    await page.getByRole('button', { name: new RegExp('^' + trashTitle) }).click();
    await detail.getByRole('button', { name: 'Delete task', exact: true }).click();
    await expect(page.getByText('Task deleted')).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + trashTitle) })).toBeHidden();

    // While soft-deleted, GET returns 404.
    expect((await page.request.get(`/api/v1/tasks/${trashTask.id}`)).status()).toBe(404);

    // Undo restores the soft-deleted task via POST /tasks/:id/restore.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + trashTitle) })).toBeVisible();
    expect((await page.request.get(`/api/v1/tasks/${trashTask.id}`)).status()).toBe(200);

    // Delete again without undoing -> deep link shows "Task not found." and task stays absent.
    await page.getByRole('button', { name: new RegExp('^' + trashTitle) }).click();
    cleanup.allowAlreadyDeleted('task', trashTask.id);
    await detail.getByRole('button', { name: 'Delete task', exact: true }).click();
    await expect(page.getByText('Task deleted')).toBeVisible();
    await page.goto(`/tasks/${trashTask.id}`);
    await expect(page.getByRole('heading', { name: 'Task not found.' })).toBeVisible();
  } finally {
    try {
      await cleanup.run();
    } finally {
      await context.close();
    }
  }
});
