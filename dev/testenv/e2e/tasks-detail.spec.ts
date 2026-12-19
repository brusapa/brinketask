// E2E tests for task detail flows against the test environment with real OIDC login and
// a fixed Playwright clock: priorities, dates, pinned time zone, recurrence editor + skip,
// reminders (add/remove/5-cap/date-kind change), subtasks + completion prompt, checklist, 409.
import { expect, test } from '@playwright/test';
import {
  apiGetJson,
  apiPatchJson,
  apiPostJson,
  loginAsAlice,
  newUuidV7,
  uniqueLabel,
} from './helpers.js';

interface TaskResponse {
  id: string;
  listId: string;
  title: string;
  description: string;
  priority: number;
  status: string;
  dateKind: string;
  dueDate: string | null;
  dueTime: string | null;
  timeZone: string | null;
  rrule: string | null;
  repeatFrom: string | null;
  version: number;
  reminders: { id: string; kind: string; offsetMinutes: number | null }[];
  subtasks: { id: string; title: string; status: string }[];
  checklist: { id: string; text: string; checked: boolean }[];
}

test('task detail: priorities, dates, recurrence editor, reminders, subtasks, checklist and 409 conflict', async ({
  browser,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser);
  try {
    // Freeze browser clock for deterministic calendar/recurrence preview behavior.
    await page.clock.install({ time: new Date('2026-06-15T10:00:00Z') });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    // --- 1. Detail editing: description, priority, dates, pinned zone, recurrence, reminders ---
    const title = uniqueLabel('DetailTask');
    const updatedTitle = uniqueLabel('DetailTaskUpdated');
    await page.getByLabel('Add a task…').fill(title);
    await page.getByLabel('Add a task…').press('Enter');
    await expect(page.getByRole('button', { name: title })).toBeVisible();

    const inboxTasks = await apiGetJson<{ tasks: TaskResponse[] }>(
      page,
      `/api/v1/lists/${inboxId}/tasks`,
    );
    const created = inboxTasks.tasks.find((t) => t.title === title)!;
    expect(created).toBeDefined();
    cleanup.trackTask(created.id);

    await page.getByRole('button', { name: title }).click();
    const detail = page.getByRole('complementary', { name: 'Task details' });
    await expect(detail).toBeVisible();

    await detail.getByLabel('Title', { exact: true }).fill(updatedTitle);
    await detail.getByLabel('Description', { exact: true }).fill('Detailed notes for E2E');
    await detail.getByLabel('Priority').selectOption({ label: 'High' });

    const saveDetail = async () => {
      const patchRes = page.waitForResponse(
        (res) =>
          res.url().endsWith(`/api/v1/tasks/${created.id}`) &&
          res.request().method() === 'PATCH' &&
          res.status() === 200,
      );
      await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
      await patchRes;
      await expect(page.locator('.notice', { hasText: 'Changes saved' })).toBeVisible();
    };

    // Switch date type to All-day, set date, add an all-day reminder, and save first.
    await detail.getByLabel('Date type').selectOption('allday');
    await detail.getByLabel('Due date', { exact: true }).fill('31/01/2027');
    await detail.getByRole('button', { name: 'Add reminder', exact: true }).click();
    await expect(detail.getByText('Reminder 1')).toBeVisible();
    await saveDetail();

    // Switch saved all-day task to With time and verify redefine reminder notice.
    await detail.getByLabel('Date type').selectOption('datetime');
    await expect(detail.getByText('Set reminders again for the new date type.')).toBeVisible();

    await detail.getByLabel('Due time', { exact: true }).fill('09:30');
    await detail.getByLabel('Time zone').selectOption('America/New_York');

    // Recurrence editor: Monthly on a day (Day 31 clamping without drift) + preview.
    await detail.getByLabel(/^Repeat(?! from)/).selectOption('monthly_on_day');
    await expect(detail.getByText(/Every month on the 31st/)).toBeVisible();
    await expect(detail.getByText(/Upcoming dates:/)).toBeVisible();

    // Switch to Custom (interval 2, every 2 weeks on Mon+Wed, count 4) then Weekly.
    await detail.getByLabel(/^Repeat(?! from)/).selectOption('custom');
    await detail.getByLabel('Frequency').selectOption('WEEKLY');
    await detail.getByLabel('Interval', { exact: true }).fill('2');
    await detail.getByRole('button', { name: 'Mon', exact: true }).click();
    await detail.getByRole('button', { name: 'Wed', exact: true }).click();
    await detail.getByLabel('Ends').selectOption('count');
    await detail.getByLabel('Number of occurrences', { exact: true }).fill('4');
    await expect(detail.getByText(/Every 2 weeks/)).toBeVisible();
    await expect(detail.getByText(/for 4 occurrences/)).toBeVisible();

    // Add 5 datetime reminders and verify the 5-reminder cap disables "Add reminder".
    const addReminderBtn = detail.getByRole('button', { name: 'Add reminder', exact: true });
    for (let i = 0; i < 5; i += 1) {
      await addReminderBtn.click();
    }
    await expect(addReminderBtn).toBeDisabled();
    // Remove 3 reminders, leaving 2; configure the second one as 15 minutes before.
    const removeButtons = detail.getByRole('button', { name: 'Remove reminder', exact: true });
    await expect(removeButtons).toHaveCount(5);
    await removeButtons.nth(4).click();
    await removeButtons.nth(3).click();
    await removeButtons.nth(2).click();
    await expect(removeButtons).toHaveCount(2);
    await detail.getByLabel('Amount before (0 = at time)').nth(1).fill('15');

    await saveDetail();

    const saved = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`);
    expect(saved.title).toBe(updatedTitle);
    expect(saved.description).toBe('Detailed notes for E2E');
    expect(saved.priority).toBe(5);
    expect(saved.dateKind).toBe('datetime');
    expect(saved.dueDate).toBe('2027-01-31');
    expect(saved.dueTime).toBe('09:30:00');
    expect(saved.timeZone).toBe('America/New_York');
    expect(saved.rrule).toContain('FREQ=WEEKLY');
    expect(saved.rrule).toContain('INTERVAL=2');
    expect(saved.rrule).toContain('COUNT=4');
    expect(saved.reminders).toHaveLength(2);
    expect(saved.reminders.map((r) => r.offsetMinutes).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      [0, 15],
    );

    // Skip occurrence advances the recurring task without completing it.
    await detail.getByRole('button', { name: 'Skip occurrence', exact: true }).click();
    await expect(page.getByText('Occurrence skipped')).toBeVisible();
    const afterSkip = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`);
    expect(afterSkip.dueDate).not.toBe('2027-01-31');

    // Removing the due date warns and clears recurrence + reminders together.
    await detail.getByLabel('Date type').selectOption('none');
    await expect(
      detail.getByText('Saving without a date removes all reminders and recurrence.'),
    ).toBeVisible();
    await saveDetail();
    const afterClear = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`);
    expect(afterClear.dateKind).toBe('none');
    expect(afterClear.rrule).toBeNull();
    expect(afterClear.reminders).toHaveLength(0);

    // --- 2. Optimistic concurrency conflict (409) reloads authoritative version ---
    const serverSideTitle = uniqueLabel('ServerEditedTitle');
    await apiPatchJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`, {
      version: afterClear.version,
      title: serverSideTitle,
    });
    await detail.getByLabel('Title', { exact: true }).fill('Stale client title');
    await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(
      page.getByText('This task changed. Review the latest version and try again.'),
    ).toBeVisible();
    await expect(detail.getByLabel('Title', { exact: true })).toHaveValue(serverSideTitle);

    // Close details.
    await detail.getByRole('button', { name: 'Close details', exact: true }).click();
    await expect(detail).toBeHidden();

    // --- 3. Subtasks + Checklist display & non-recurring parent completion prompt ---
    const parentTitle = uniqueLabel('ParentTask');
    const subtaskTitle = uniqueLabel('ChildSubtask');
    const checkItem1 = uniqueLabel('CheckStepOne');
    const checkItem2 = uniqueLabel('CheckStepTwo');

    const parent = await apiPostJson<TaskResponse>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      title: parentTitle,
      checklist: [
        { id: newUuidV7(), text: checkItem1, checked: true },
        { id: newUuidV7(), text: checkItem2, checked: false },
      ],
    });
    cleanup.trackTask(parent.id);

    const subtask = await apiPostJson<TaskResponse>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: inboxId,
      parentId: parent.id,
      title: subtaskTitle,
    });
    cleanup.trackTask(subtask.id);

    await page.reload();
    await expect(page.getByRole('button', { name: parentTitle })).toBeVisible();
    await page.getByRole('button', { name: parentTitle }).click();
    await expect(detail.getByRole('heading', { name: 'Subtasks' })).toBeVisible();
    await expect(detail.getByText(subtaskTitle)).toBeVisible();
    await expect(detail.getByRole('heading', { name: 'Checklist' })).toBeVisible();
    await expect(detail.getByText(checkItem1)).toBeVisible();
    await expect(detail.getByText(checkItem2)).toBeVisible();
    await expect(detail.getByRole('checkbox', { name: checkItem1 })).toBeChecked();
    await expect(detail.getByRole('checkbox', { name: checkItem2 })).not.toBeChecked();

    // Completing a non-recurring parent with an open subtask asks "Complete subtasks too?".
    await page.getByRole('checkbox', { name: `Complete ${parentTitle}` }).click();
    const promptDialog = page.getByRole('dialog');
    await expect(promptDialog.getByText('Complete subtasks too?')).toBeVisible();
    // Choose "No" first -> subtask remains open.
    await promptDialog.getByRole('button', { name: 'No', exact: true }).click();
    await expect(page.getByText('Task completed')).toBeVisible();
    const subAfterNo = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${subtask.id}`);
    expect(subAfterNo.status).toBe('open');

    // Undo parent completion, then complete again with "Yes" -> subtask is completed too.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(page.getByRole('button', { name: parentTitle })).toBeVisible();
    await page.getByRole('checkbox', { name: `Complete ${parentTitle}` }).click();
    await expect(promptDialog.getByText('Complete subtasks too?')).toBeVisible();
    await promptDialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Task completed')).toBeVisible();
    const subAfterYes = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${subtask.id}`);
    expect(subAfterYes.status).toBe('completed');
  } finally {
    await cleanup.run();
    await context.close();
  }
});
