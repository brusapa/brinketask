// E2E tests for organization flows against the test environment with real OIDC login:
// folders, lists, tags CRUD, Inbox immutability, keyboard + drag reordering, and moving tasks.
import { expect } from '@playwright/test';
import { apiGetJson, loginAsAlice, test, uniqueLabel } from './helpers.js';

// Disable retained browser artifacts so the imported live session cookie is never captured.
test.use({ trace: 'off', screenshot: 'off', video: 'off' });

interface OrgResponse {
  folders?: { id: string; name: string; sortKey: string }[];
  lists?: { id: string; name: string; kind: string; folderId: string | null; sortKey: string }[];
  tags?: { id: string; name: string; color: string | null }[];
}

test('folder, list and tag CRUD, reorder (buttons + drag), move task and Inbox protection', async ({
  browser,
  aliceSessionCookie,
}) => {
  const { context, page, cleanup } = await loginAsAlice(browser, aliceSessionCookie);
  try {
    const folderA = uniqueLabel('FolderA');
    const folderB = uniqueLabel('FolderB');
    const folderBRenamed = uniqueLabel('FolderBRenamed');
    const listAlpha = uniqueLabel('ListAlpha');
    const listBeta = uniqueLabel('ListBeta');
    const listBetaRenamed = uniqueLabel('ListBetaRenamed');
    const tagWork = uniqueLabel('TagWork');
    const tagWorkRenamed = uniqueLabel('TagWorkRenamed');
    const taskTitle = uniqueLabel('OrgTask');
    const listTaskTitle = uniqueLabel('DeleteWithListTask');

    // Inbox must never expose an options/delete menu.
    await expect(page.getByLabel('Options for Inbox')).toHaveCount(0);

    // --- Folder CRUD + reorder (Move up + pointer drag) ---
    const createFolder = async (name: string) => {
      await page.getByRole('button', { name: 'Create folder', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name', { exact: true }).fill(name);
      await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    };

    await createFolder(folderA);
    await createFolder(folderB);

    const foldersAfterCreate = await apiGetJson<OrgResponse>(page, '/api/v1/folders');
    const rowFolderA = foldersAfterCreate.folders?.find((f) => f.name === folderA);
    const rowFolderB = foldersAfterCreate.folders?.find((f) => f.name === folderB);
    expect(rowFolderA).toBeDefined();
    expect(rowFolderB).toBeDefined();
    cleanup.trackFolder(rowFolderA!.id);
    cleanup.trackFolder(rowFolderB!.id);

    // Rename folder B.
    await page.getByLabel(`Options for ${folderB}`).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editFolderDialog = page.getByRole('dialog');
    await editFolderDialog.getByLabel('Name', { exact: true }).fill(folderBRenamed);
    await editFolderDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(editFolderDialog).toBeHidden();
    await expect(page.getByRole('button', { name: folderBRenamed, exact: true })).toBeVisible();

    // Move folder B up via keyboard/button menu (WCAG 2.5.7).
    await page.getByLabel(`Options for ${folderBRenamed}`).click();
    await page.getByRole('button', { name: 'Move up', exact: true }).click();
    await expect
      .poll(async () => {
        const res = await apiGetJson<OrgResponse>(page, '/api/v1/folders');
        const names = (res.folders ?? [])
          .filter((f) => f.id === rowFolderA!.id || f.id === rowFolderB!.id)
          .map((f) => f.name);
        return names;
      })
      .toEqual([folderBRenamed, folderA]);

    // Drag folder A above renamed folder B.
    await page
      .getByRole('button', { name: folderA, exact: true })
      .dragTo(page.getByRole('button', { name: folderBRenamed, exact: true }));
    await expect
      .poll(async () => {
        const res = await apiGetJson<OrgResponse>(page, '/api/v1/folders');
        return (res.folders ?? [])
          .filter((f) => f.id === rowFolderA!.id || f.id === rowFolderB!.id)
          .map((f) => f.name);
      })
      .toEqual([folderA, folderBRenamed]);

    // --- List CRUD inside folder A + reorder (Move up + pointer drag) ---
    const createList = async (name: string, color: string, folderLabel: string) => {
      await page.getByRole('button', { name: 'Create list', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Name', { exact: true }).fill(name);
      await dialog.getByLabel('Color', { exact: true }).selectOption({ label: color });
      await dialog.getByLabel('Folder', { exact: true }).selectOption({ label: folderLabel });
      await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    };

    await createList(listAlpha, 'Blue', folderA);
    await createList(listBeta, 'Green', folderA);

    const listsAfterCreate = await apiGetJson<OrgResponse>(page, '/api/v1/lists');
    const rowListAlpha = listsAfterCreate.lists?.find((l) => l.name === listAlpha);
    const rowListBeta = listsAfterCreate.lists?.find((l) => l.name === listBeta);
    expect(rowListAlpha).toBeDefined();
    expect(rowListBeta).toBeDefined();
    cleanup.trackList(rowListAlpha!.id);
    cleanup.trackList(rowListBeta!.id);

    // Collapse and re-expand folder A.
    const folderAButton = page.getByRole('button', { name: folderA, exact: true });
    await folderAButton.click();
    await expect(page.getByRole('button', { name: listAlpha, exact: true })).toBeHidden();
    await folderAButton.click();
    await expect(page.getByRole('button', { name: listAlpha, exact: true })).toBeVisible();

    // Edit list Beta (rename + change color).
    await page.getByLabel(`Options for ${listBeta}`).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editListDialog = page.getByRole('dialog');
    await editListDialog.getByLabel('Name', { exact: true }).fill(listBetaRenamed);
    await editListDialog.getByLabel('Color', { exact: true }).selectOption({ label: 'Purple' });
    await editListDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(editListDialog).toBeHidden();
    await expect(page.getByRole('button', { name: listBetaRenamed, exact: true })).toBeVisible();

    // Reorder lists inside folder A via Move up, then drag back.
    await page.getByLabel(`Options for ${listBetaRenamed}`).click();
    await page.getByRole('button', { name: 'Move up', exact: true }).click();
    await expect
      .poll(async () => {
        const res = await apiGetJson<OrgResponse>(page, '/api/v1/lists');
        return (res.lists ?? []).filter((l) => l.folderId === rowFolderA!.id).map((l) => l.name);
      })
      .toEqual([listBetaRenamed, listAlpha]);

    await page
      .getByRole('button', { name: listAlpha, exact: true })
      .dragTo(page.getByRole('button', { name: listBetaRenamed, exact: true }));
    await expect
      .poll(async () => {
        const res = await apiGetJson<OrgResponse>(page, '/api/v1/lists');
        return (res.lists ?? []).filter((l) => l.folderId === rowFolderA!.id).map((l) => l.name);
      })
      .toEqual([listAlpha, listBetaRenamed]);

    // --- Tag CRUD + Tag view ---
    await page.getByRole('button', { name: 'Create tag', exact: true }).click();
    const createTagDialog = page.getByRole('dialog');
    await createTagDialog.getByLabel('Name', { exact: true }).fill(tagWork);
    await createTagDialog.getByLabel('Color', { exact: true }).selectOption({ label: 'Orange' });
    await createTagDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(createTagDialog).toBeHidden();
    await expect(page.getByRole('button', { name: tagWork, exact: true })).toBeVisible();

    const tagsAfterCreate = await apiGetJson<OrgResponse>(page, '/api/v1/tags');
    const rowTag = tagsAfterCreate.tags?.find((t) => t.name === tagWork);
    expect(rowTag).toBeDefined();
    cleanup.trackTag(rowTag!.id);

    await page.getByLabel(`Options for ${tagWork}`).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const editTagDialog = page.getByRole('dialog');
    await editTagDialog.getByLabel('Name', { exact: true }).fill(tagWorkRenamed);
    await editTagDialog.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(editTagDialog).toBeHidden();
    await expect(page.getByRole('button', { name: tagWorkRenamed, exact: true })).toBeVisible();

    // --- Create a task in Inbox, tag it, view in Tag view, then move it to listAlpha ---
    await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    const quickAdd = page.getByLabel('Add a task…');
    await quickAdd.fill(taskTitle);
    await quickAdd.press('Enter');
    await expect(page.getByRole('button', { name: new RegExp('^' + taskTitle) })).toBeVisible();

    const inboxTasks = await apiGetJson<{ tasks: { id: string; title: string }[] }>(
      page,
      `/api/v1/lists/${listsAfterCreate.lists!.find((l) => l.kind === 'inbox')!.id}/tasks`,
    );
    const createdTask = inboxTasks.tasks.find((t) => t.title === taskTitle);
    expect(createdTask).toBeDefined();
    cleanup.trackTask(createdTask!.id);

    await page.getByRole('button', { name: new RegExp('^' + taskTitle) }).click();
    const detail = page.getByRole('complementary', { name: 'Task details' });
    await detail.getByLabel(tagWorkRenamed, { exact: true }).click();
    await detail.getByRole('button', { name: 'Save changes', exact: true }).click();
    await expect(page.locator('.notice', { hasText: 'Changes saved' })).toBeVisible();

    // Tag view shows the tagged task.
    await page.getByRole('button', { name: tagWorkRenamed, exact: true }).click();
    await expect(page.getByRole('heading', { name: tagWorkRenamed })).toBeVisible();
    await expect(page.getByRole('button', { name: new RegExp('^' + taskTitle) })).toBeVisible();

    // Move task from Inbox to listAlpha via detail panel.
    await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    await page.getByRole('button', { name: new RegExp('^' + taskTitle) }).click();
    await detail.getByLabel('Move to list').selectOption({ label: listAlpha });
    await detail.getByRole('button', { name: 'Move', exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + taskTitle) })).toBeHidden();

    await page.getByRole('button', { name: listAlpha, exact: true }).click();
    await expect(page.getByRole('button', { name: new RegExp('^' + taskTitle) })).toBeVisible();

    // --- Delete folder A -> its lists stay without a folder ---
    await page.getByLabel(`Options for ${folderA}`).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteFolderDialog = page.getByRole('dialog');
    await expect(deleteFolderDialog).toContainText('Its lists stay without a folder.');
    cleanup.allowAlreadyDeleted('folder', rowFolderA!.id);
    await deleteFolderDialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(deleteFolderDialog).toBeHidden();
    await expect(page.getByRole('button', { name: folderA, exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: listAlpha, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: listBetaRenamed, exact: true })).toBeVisible();

    const listsAfterFolderDelete = await apiGetJson<OrgResponse>(page, '/api/v1/lists');
    expect(listsAfterFolderDelete.lists?.find((l) => l.id === rowListAlpha!.id)?.folderId).toBe(
      null,
    );

    // --- Delete listBetaRenamed -> its tasks are soft-deleted ---
    await page.getByRole('button', { name: listBetaRenamed, exact: true }).click();
    await page.getByLabel('Add a task…').fill(listTaskTitle);
    await page.getByLabel('Add a task…').press('Enter');
    await expect(page.getByRole('button', { name: new RegExp('^' + listTaskTitle) })).toBeVisible();
    const betaTasks = await apiGetJson<{ tasks: { id: string; title: string }[] }>(
      page,
      `/api/v1/lists/${rowListBeta!.id}/tasks`,
    );
    const betaTask = betaTasks.tasks.find((t) => t.title === listTaskTitle);
    expect(betaTask).toBeDefined();

    await page.getByLabel(`Options for ${listBetaRenamed}`).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteListDialog = page.getByRole('dialog');
    await expect(deleteListDialog).toContainText(
      'Its tasks are deleted and their reminders are cancelled.',
    );
    cleanup.allowAlreadyDeleted('list', rowListBeta!.id);
    await deleteListDialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(deleteListDialog).toBeHidden();
    await expect(page.getByRole('button', { name: listBetaRenamed, exact: true })).toBeHidden();

    // Soft-deleted task in deleted list must return 404.
    const deletedTaskRes = await page.request.get(`/api/v1/tasks/${betaTask!.id}`);
    expect(deletedTaskRes.status()).toBe(404);

    // --- Delete tag -> disappears from sidebar and task ---
    await page.getByLabel(`Options for ${tagWorkRenamed}`).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteTagDialog = page.getByRole('dialog');
    cleanup.allowAlreadyDeleted('tag', rowTag!.id);
    await deleteTagDialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(deleteTagDialog).toBeHidden();
    await expect(page.getByRole('button', { name: tagWorkRenamed, exact: true })).toBeHidden();

    const taskAfterTagDelete = await apiGetJson<{ tagIds: string[] }>(
      page,
      `/api/v1/tasks/${createdTask!.id}`,
    );
    expect(taskAfterTagDelete.tagIds).not.toContain(rowTag!.id);
  } finally {
    try {
      await cleanup.run();
    } finally {
      await context.close();
    }
  }
});
