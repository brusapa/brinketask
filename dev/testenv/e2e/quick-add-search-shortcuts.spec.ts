// E2E tests for Quick Add with chips (fixed Playwright clock), Search (title, description,
// checklist) and keyboard shortcuts (/, Esc, ArrowDown/ArrowUp).
import { expect } from '@playwright/test';
import { apiGetJson, apiPostJson, loginAsAlice, newUuidV7, test, uniqueLabel } from './helpers.js';

// Disable retained browser artifacts so the imported live session cookie is never captured.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

interface TaskRow {
  id: string;
  listId: string;
  title: string;
  priority: number;
  dateKind: string;
  dueDate: string | null;
  dueTime: string | null;
  tagIds: string[];
}

test('quick add chips with fixed clock, search across title/description/checklist, and keyboard shortcuts', async ({
  browser,
  aliceSessionCookie,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser, aliceSessionCookie);
  try {
    // Freeze browser clock to Monday 2026-06-15 12:00 Europe/Madrid (10:00Z).
    await page.clock.install({ time: new Date('2026-06-15T10:00:00Z') });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Inbox' })).toBeVisible();

    const listsRes = await apiGetJson<{ lists: { id: string; kind: string }[] }>(
      page,
      '/api/v1/lists',
    );
    const inboxId = listsRes.lists.find((l) => l.kind === 'inbox')!.id;

    // Seed a dedicated list and tag for Quick Add shortcut resolution.
    const targetListName = `Sprint${newUuidV7().slice(-4)}`;
    const tagName = `Urgent${newUuidV7().slice(-4)}`;
    const targetList = await apiPostJson<{ id: string; name: string }>(page, '/api/v1/lists', {
      id: newUuidV7(),
      name: targetListName,
      color: '#2563eb',
    });
    cleanup.trackList(targetList.id);
    const tag = await apiPostJson<{ id: string; name: string }>(page, '/api/v1/tags', {
      id: newUuidV7(),
      name: tagName,
      color: '#c2410c',
    });
    cleanup.trackTag(tag.id);

    await page.reload();
    await expect(page.getByRole('button', { name: targetListName, exact: true })).toBeVisible();

    // --- 1. Quick Add with chips (#tag, !high, ^List, tomorrow 14:30) ---
    const quickAdd = page.getByLabel('Add a task…');
    const baseTitle = uniqueLabel('ShipNotes');
    await quickAdd.fill(`${baseTitle} #${tagName} !high ^${targetListName} tomorrow 14:30`);

    const tagChip = page.getByRole('button', { name: `Remove tag ${tagName}` });
    const prioChip = page.getByRole('button', { name: 'Remove priority High' });
    const listChip = page.getByRole('button', { name: `Remove list ${targetListName}` });
    const dateChip = page.getByRole('button', { name: 'Remove due date 16/06/2026, 14:30' });

    await expect(tagChip).toBeVisible();
    await expect(prioChip).toBeVisible();
    await expect(listChip).toBeVisible();
    await expect(dateChip).toBeVisible();

    // Dismissing the priority chip restores "!high" into the title and returns focus to quick add.
    await prioChip.click();
    await expect(prioChip).toBeHidden();
    await expect(quickAdd).toBeFocused();

    await quickAdd.press('Enter');
    await expect(quickAdd).toHaveValue('');

    // Verify task was created in targetList (list override) with exact parsed fields.
    const sprintTasks = await apiGetJson<{ tasks: TaskRow[] }>(
      page,
      `/api/v1/lists/${targetList.id}/tasks`,
    );
    const quickTask = sprintTasks.tasks.find((t) => t.title.includes(baseTitle));
    expect(quickTask).toBeDefined();
    cleanup.trackTask(quickTask!.id);
    expect(quickTask!.title).toBe(`${baseTitle} !high`);
    expect(quickTask!.priority).toBe(0);
    expect(quickTask!.tagIds).toEqual([tag.id]);
    expect(quickTask!.dateKind).toBe('datetime');
    expect(quickTask!.dueDate).toBe('2026-06-16');
    expect(quickTask!.dueTime).toBe('14:30:00');

    // Unknown #tag and ^List stay as plain text with zero chips.
    const unknownTitle = `${uniqueLabel('Plain')} #nosuchtag ^NoSuchList`;
    await quickAdd.fill(unknownTitle);
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0);
    await quickAdd.press('Enter');
    await expect(page.getByRole('button', { name: unknownTitle, exact: true })).toBeVisible();

    const inboxTasks = await apiGetJson<{ tasks: TaskRow[] }>(
      page,
      `/api/v1/lists/${inboxId}/tasks`,
    );
    const plainTask = inboxTasks.tasks.find((t) => t.title === unknownTitle)!;
    expect(plainTask).toBeDefined();
    cleanup.trackTask(plainTask.id);

    // --- 2. Keyboard navigation (ArrowDown / ArrowUp / Esc) on task rows ---
    const secondTitle = uniqueLabel('NavSecond');
    await quickAdd.fill(secondTitle);
    await quickAdd.press('Enter');
    await expect(page.getByRole('button', { name: new RegExp('^' + secondTitle) })).toBeVisible();
    const inboxTasks2 = await apiGetJson<{ tasks: TaskRow[] }>(
      page,
      `/api/v1/lists/${inboxId}/tasks`,
    );
    const secondTask = inboxTasks2.tasks.find((t) => t.title === secondTitle)!;
    cleanup.trackTask(secondTask.id);

    const firstRow = page.locator(`#task-${plainTask.id}`);
    const secondRow = page.locator(`#task-${secondTask.id}`);
    await firstRow.focus();
    await expect(firstRow).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(secondRow).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(firstRow).toBeFocused();

    // Enter opens detail panel; Esc closes detail panel and restores focus to row.
    await page.keyboard.press('Enter');
    const detail = page.getByRole('complementary', { name: 'Task details' });
    await expect(detail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(firstRow).toBeFocused();

    // --- 3. Search across title, description and checklist + `/` and `Esc` shortcuts ---
    const descToken = `descmatch${newUuidV7().slice(-6)}`;
    const checkToken = `checkmatch${newUuidV7().slice(-6)}`;
    const searchTargetTitle = uniqueLabel('SearchRichTask');
    const searchTask = await apiPostJson<TaskRow>(page, '/api/v1/tasks', {
      id: newUuidV7(),
      listId: targetList.id,
      title: searchTargetTitle,
      description: `Contains unique ${descToken} phrase`,
      dateKind: 'allday',
      dueDate: '2026-06-20',
      checklist: [{ id: newUuidV7(), text: `Verify ${checkToken} step`, checked: false }],
    });
    cleanup.trackTask(searchTask.id);

    // Typing `/` inside an input must NOT open search.
    await quickAdd.focus();
    await page.keyboard.press('/');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await quickAdd.fill('');

    // Pressing `/` outside inputs opens Search and focuses `#search-query`.
    await firstRow.focus();
    await page.keyboard.press('/');
    const searchDialog = page.getByRole('dialog');
    await expect(searchDialog).toBeVisible();
    const searchInput = searchDialog.getByLabel('Search query', { exact: true });
    await expect(searchInput).toBeFocused();

    // Match by title.
    await searchInput.fill(searchTargetTitle);
    await expect(
      searchDialog.getByRole('button', { name: new RegExp('^' + searchTargetTitle) }),
    ).toBeVisible();
    await expect(searchDialog.getByText(targetListName)).toBeVisible();
    await expect(searchDialog.getByText('20/06/2026')).toBeVisible();

    // Match by description.
    await searchInput.fill(descToken);
    await expect(
      searchDialog.getByRole('button', { name: new RegExp('^' + searchTargetTitle) }),
    ).toBeVisible();

    // Match by checklist item.
    await searchInput.fill(checkToken);
    const resultBtn = searchDialog.getByRole('button', {
      name: new RegExp('^' + searchTargetTitle),
    });
    await expect(resultBtn).toBeVisible();

    // Opening result shows Detail inside Search; first Esc closes Detail, second Esc closes Search.
    await resultBtn.click();
    const searchDetail = searchDialog.getByRole('complementary', { name: 'Task details' });
    await expect(searchDetail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(searchDetail).toBeHidden();
    await expect(searchDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(searchDialog).toBeHidden();
  } finally {
    try {
      await cleanup.run();
    } finally {
      await context.close();
    }
  }
});
