// E2E tests for task detail flows:
//   1. Live Podman pod with real OIDC login and fixed Playwright clock: priorities, dates, pinned
//      time zone, recurrence editor (Monthly day 31 + Custom interval/weekdays/count), reminders
//      (add/remove/5-cap/date-kind change/clear), optimistic-concurrency 409 reload, subtasks +
//      completion prompt, and checklist display.
//   2. Fixed server clock harness (`createApp({ nowInstant })`): Skip occurrence on a custom
//      4-occurrence series with exact next occurrence, open status, and saved weekdays (no
//      dependence on the real system date).
import { expect, type Page } from '@playwright/test';
import { ClockHarness, signInViaFakeOidc } from './clock-harness.js';
import {
  apiGetJson,
  apiPatchJson,
  apiPostJson,
  loginAsAlice,
  newUuidV7,
  test,
  uniqueLabel,
} from './helpers.js';

// Disable retained browser artifacts so the imported live session cookie is never captured.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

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
  occurrenceCount: number;
  version: number;
  reminders: { id: string; kind: string; offsetMinutes: number | null }[];
  subtasks: { id: string; title: string; status: string }[];
  checklist: { id: string; text: string; checked: boolean }[];
}

test('task detail: priorities, dates, recurrence editor, reminders, subtasks, checklist and 409 conflict', async ({
  browser,
  aliceSessionCookie,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser, aliceSessionCookie);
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
    await expect(page.getByRole('button', { name: new RegExp('^' + title) })).toBeVisible();

    const inboxTasks = await apiGetJson<{ tasks: TaskResponse[] }>(
      page,
      `/api/v1/lists/${inboxId}/tasks`,
    );
    const created = inboxTasks.tasks.find((t) => t.title === title)!;
    expect(created).toBeDefined();
    cleanup.trackTask(created.id);

    await page.getByRole('button', { name: new RegExp('^' + title) }).click();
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

    // Switch to Custom (interval 2, every 2 weeks on Mon+Wed, count 4).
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
    expect(saved.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4');
    expect(saved.reminders).toHaveLength(2);
    expect(saved.reminders.map((r) => r.offsetMinutes).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual(
      [0, 15],
    );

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
      page.getByText('This task changed elsewhere. Review the latest version and try again.'),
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
    await expect(page.getByRole('button', { name: new RegExp('^' + parentTitle) })).toBeVisible();
    await page.getByRole('button', { name: new RegExp('^' + parentTitle) }).click();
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
    await expect(page.getByRole('button', { name: new RegExp('^' + parentTitle) })).toBeVisible();
    await page.getByRole('checkbox', { name: `Complete ${parentTitle}` }).click();
    await expect(promptDialog.getByText('Complete subtasks too?')).toBeVisible();
    await promptDialog.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(page.getByText('Task completed')).toBeVisible();
    const subAfterYes = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${subtask.id}`);
    expect(subAfterYes.status).toBe('completed');
  } finally {
    try {
      await cleanup.run();
    } finally {
      await context.close();
    }
  }
});

async function exerciseTaskParts(page: Page, parentTitle: string) {
  const panel = page.getByRole('complementary', { name: 'Task details' });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const enter = async (label: string, value: string) => {
    const field = panel.getByRole('textbox', { name: label, exact: true });
    await expect(field).toBeEditable();
    await field.fill(value);
    await field.press('Enter');
  };
  await enter('Add subtask', 'Prepare outline');
  await expect(page.getByText('Added Prepare outline')).toBeVisible();
  await expect(panel.getByLabel('Add subtask')).toBeFocused();
  await button('Rename Prepare outline').click();
  await enter('Rename Prepare outline', 'Review outline');
  await button('Open Review outline').click();
  await expect(panel.getByLabel('Title', { exact: true })).toHaveValue('Review outline');
  await panel.getByLabel('Date type').selectOption('allday');
  await panel.getByLabel('Due date', { exact: true }).fill('09/02/2027');
  await expect(panel.getByLabel('Repeat', { exact: true })).toHaveCount(0);
  await panel.getByLabel('Priority').selectOption({ label: 'High' });
  await button('Add reminder').click();
  await button('Save changes').click();
  await button('Back to ' + parentTitle).click();
  const child = panel.getByRole('checkbox', { name: 'Review outline', exact: true });
  await child.click();
  await expect(child).toBeChecked();
  await child.click();
  await expect(child).not.toBeChecked();
  await button('Delete Review outline').click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(child).toBeEnabled();
  await enter('Add checklist item', 'Draft notes');
  await enter('Add checklist item', 'Proofread');
  await button('Rename Draft notes').click();
  await enter('Rename Draft notes', 'Send notes');
  const step = panel.getByRole('checkbox', { name: 'Send notes' });
  await step.click();
  await expect(step).toBeChecked();
  await expect(step).toBeEnabled();
  await step.press('Alt+ArrowDown');
  await expect(page.getByText('Moved Send notes to position 2')).toBeVisible();
  await expect(step).toBeFocused();
  const handle = panel.locator('[draggable=true]').nth(1);
  await handle.dragTo(panel.locator('[draggable=true]').first(), {
    targetPosition: { x: 2, y: 1 },
  });
  await expect(page.getByText('Moved Send notes to position 1')).toBeVisible();
  await panel.getByLabel('Options for Send notes').click();
  await button('Move down').click();
  await expect(page.getByText('Moved Send notes to position 2')).toBeVisible();
  await expect(panel.getByLabel('Options for Send notes')).toBeFocused();
  await panel.getByLabel('Options for Send notes').click();
  await button('Move up').click();
  await expect(page.getByText('Moved Send notes to position 1')).toBeVisible();
  await panel.getByLabel('Options for Send notes').click();
  await panel.locator('details[open]').getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(step).toBeEnabled();
  await page.reload();
  await page
    .getByRole('button', { name: new RegExp('^' + parentTitle) })
    .first()
    .click();
  await expect(step).toBeChecked();
  await expect(panel.getByText('High', { exact: true }).last()).toBeVisible();
  if (process.env.PARTS_SCREENSHOTS) {
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await panel.getByLabel('Add checklist item').scrollIntoViewIfNeeded();
      await panel.screenshot({ path: 'design/shots/impl/task-parts-' + theme + '.png' });
    }
  }
}

test('task detail recurrence Skip with injected server clock advances to exact next occurrence', async ({
  browser,
}) => {
  const fixedNowIso = '2026-06-15T10:00:00Z';
  const harness = await ClockHarness.start(fixedNowIso);
  const { publicUrl } = harness.info;
  const context = await browser.newContext({
    baseURL: publicUrl,
    viewport: { width: 1280, height: 840 },
    timezoneId: 'Europe/Madrid',
  });

  try {
    const page = await context.newPage();
    expect(await signInViaFakeOidc(page, harness, 'alice')).toBe(302);
    await page.waitForURL(`${publicUrl}/`);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    await page.clock.install({ time: new Date(fixedNowIso) });
    await page.goto(publicUrl);
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    const title = 'FixedClockSkipTask';
    const created = await apiPostJson<TaskResponse>(
      page,
      '/api/v1/tasks',
      { id: newUuidV7(), listId: inboxId, title },
      201,
      publicUrl,
    );

    await page.reload();
    await page.getByRole('button', { name: new RegExp('^' + title) }).click();
    const detail = page.getByRole('complementary', { name: 'Task details' });
    await expect(detail).toBeVisible();

    // Configure datetime task on Sunday 2027-01-31 09:30 America/New_York, repeating every 2 weeks
    // on Mon + Wed for 4 occurrences.
    await detail.getByLabel('Date type').selectOption('datetime');
    await detail.getByLabel('Due date', { exact: true }).fill('31/01/2027');
    await detail.getByLabel('Due time', { exact: true }).fill('09:30');
    await detail.getByLabel('Time zone').selectOption('America/New_York');
    await detail.getByLabel(/^Repeat(?! from)/).selectOption('custom');
    await detail.getByLabel('Frequency').selectOption('WEEKLY');
    await detail.getByLabel('Interval', { exact: true }).fill('2');
    await detail.getByRole('button', { name: 'Mon', exact: true }).click();
    await detail.getByRole('button', { name: 'Wed', exact: true }).click();
    await detail.getByLabel('Ends').selectOption('count');
    await detail.getByLabel('Number of occurrences', { exact: true }).fill('4');

    const savePatch = page.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/v1/tasks/${created.id}`) &&
        res.request().method() === 'PATCH' &&
        res.status() === 200,
    );
    await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
    await savePatch;

    const saved = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`);
    expect(saved.status).toBe('open');
    expect(saved.dueDate).toBe('2027-01-31');
    expect(saved.dueTime).toBe('09:30:00');
    expect(saved.timeZone).toBe('America/New_York');
    expect(saved.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4');
    expect(saved.occurrenceCount).toBe(0);

    // Skip occurrence against the injected 2026-06-15T10:00:00Z server clock: Sunday 2027-01-31
    // (week of 2027-01-25) advances by 2 weeks to Monday 2027-02-08 while staying open.
    const skipRes = page.waitForResponse(
      (res) =>
        res.url().endsWith(`/api/v1/tasks/${created.id}/skip`) &&
        res.request().method() === 'POST' &&
        res.status() === 200,
    );
    await detail.getByRole('button', { name: 'Skip occurrence', exact: true }).click();
    await skipRes;
    await expect(page.getByText('Occurrence skipped')).toBeVisible();

    const afterSkip = await apiGetJson<TaskResponse>(page, `/api/v1/tasks/${created.id}`);
    expect(afterSkip.status).toBe('open');
    expect(afterSkip.dueDate).toBe('2027-02-08');
    expect(afterSkip.dueTime).toBe('09:30:00');
    expect(afterSkip.timeZone).toBe('America/New_York');
    expect(afterSkip.rrule).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4');
    expect(afterSkip.occurrenceCount).toBe(1);
    await expect(detail.getByLabel('Due date', { exact: true })).toHaveValue('08/02/2027');
    await exerciseTaskParts(page, title);
  } finally {
    try {
      await context.close();
    } finally {
      await harness.stop();
    }
  }
});
