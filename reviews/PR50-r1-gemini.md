# Review of PR #50 by Gemini

## Summary

PR #50 (`p1/context-menu-multiselect`, 8 commits, 18 files, +996/-59) implements task context menus (`ActionMenu.tsx`, `TaskActions.tsx`), sidebar list/folder context menus (`OrganizationNav.tsx`), multi-selection with a selection bar and bulk actions (`TaskList.tsx`, `Search.tsx`, `Completed.tsx`), deep-link copying via `/tasks/:id`, reuse of the `POST /tasks/:id/reopen` and `POST /tasks/:id/duplicate` endpoints, i18n catalog entries, jsdom tests, a11y audit checks, Playwright E2E coverage, and light/dark screenshots.

The overall architecture is clean and reuses existing endpoints, Temporal calendar helpers, and task-ordering primitives well, and hygiene/catalog checks are clean. However, there are **2 blocking** and **4 important** defects in bulk completion/deletion semantics, keyboard focus handling, Search dialog `Escape` handling, Completed view bulk actions, and missing test coverage for the sidebar context menu.

## Findings

### BLOCKING

1. **Bulk Complete fails recurring tasks with `400 complete_subtasks_not_allowed` in mixed selections**
   - **Location:** `apps/web/src/TaskActions.tsx:127-132`, `apps/web/src/TaskActions.tsx:222-226`
   - **Details:** When a multi-selection contains both a non-recurring parent with open subtasks and a recurring task (e.g., via `Ctrl+A` in Today or a project list), `rows.some((task) => !task.rrule && task.subtasks.some((child) => child.status === 'open'))` opens the `"Complete subtasks too?"` dialog and calls `completeBatch(true)` or `completeBatch(false)`. `completeBatch` passes `children` unconditionally to `api.complete(task.id, task.version, children)` for every task in `rows`, including recurring tasks. The server rejects any recurring task where `completeSubtasks !== undefined` with `400 complete_subtasks_not_allowed` (`apps/server/src/tasks/service.ts:2356-2358`, `SPEC-MVP.md §5.2`).
   - **Fix:** Pass `completeSubtasks` only for non-recurring tasks:
     ```ts
     const result = await api.complete(task.id, task.version, task.rrule ? undefined : children);
     ```
     Add a jsdom test in `apps/web/src/Workspace.test.tsx` verifying bulk completion of a mixed selection (a recurring task plus a non-recurring parent with open subtasks).

2. **Keyboard focus trap when opening an all-disabled submenu (`Move to list` with only Inbox)**
   - **Location:** `apps/web/src/ActionMenu.tsx:38-40`, `apps/web/src/ActionMenu.tsx:56-85`, `apps/web/src/TaskActions.tsx:155-165`
   - **Details:** `Move to list` is only disabled when a subtask is selected (`rows.some((task) => task.parentId !== null)`), not when every destination list option is disabled (the default state for a fresh user who only has Inbox, or whenever all selected tasks belong to the only list). Opening `Move to list` renders only disabled buttons; `ActionMenu`'s `useLayoutEffect` finds zero enabled buttons (`buttons.length === 0`), so focus falls to `document.body`. Because `<div role="menu">` has no `tabIndex={-1}` and only handles keyboard events on its own `onKeyDown`, `Escape`, `ArrowLeft`, and `Tab` stop working, trapping the submenu open for keyboard users.
   - **Fix:**
     1. In `apps/web/src/TaskActions.tsx:157`, disable `Move to list` when no destination list is enabled:
        ```ts
        disabled:
          rows.some((task) => task.parentId !== null) ||
          lists.every((list) => rows.every((task) => task.listId === list.id)),
        ```
     2. In `apps/web/src/ActionMenu.tsx`, add `tabIndex={-1}` to the `<div role="menu">` container, focus `menu` as a fallback when `buttons.length === 0`, and guard `buttons.length > 0` before computing arrow-key indices.

### IMPORTANT

3. **Bulk Delete and Bulk Complete fail or break Undo when both a parent and its subtask are selected**
   - **Location:** `apps/web/src/TaskActions.tsx:127-132`, `apps/web/src/TaskActions.tsx:230-237`
   - **Details:** In cross-list views where subtasks render as independent rows alongside parents (Today, Tomorrow, Next 7 Days, Tag view, Search, Completed), `Ctrl+A` or `Shift+click` can include both a parent and its child subtask:
     - **Bulk Delete:** If the parent is deleted first, the server cascade-deletes the subtask in the same transaction; the subsequent `DELETE /tasks/<subtask>` fails with `404 not_found` and reports a false partial failure (`"1 succeeded, 1 failed."`).
     - **Bulk Complete (`Yes`):** Completing the parent with `completeSubtasks: true` completes the subtask and bumps its version, causing the subsequent `POST /tasks/<subtask>/complete` to fail with a false `409 version_conflict`.
     - **Bulk Complete (`No`) + Undo:** If the parent is completed before the subtask, completing the subtask bumps `subtask.version` after the parent's completion snapshot was taken. Clicking **Undo** reverses the order (undoing the subtask first, which monotonically bumps `subtask.version` again), so undoing the parent fails with `409 cannot_undo` (`apps/server/src/tasks/service.ts:3227-3230`).
   - **Fix:**
     - In bulk Delete, filter out subtasks whose `parentId` is already present in `rows` (the server cascade-deletes and `delete_batch_id`-restores them atomically with the parent).
     - In bulk Complete, when `children === true`, filter out open subtasks whose non-recurring parent is in `rows`; otherwise order subtasks before parents so parents snapshot post-complete subtask versions and reversed Undo restores parents before subtasks.

4. **Pressing `Escape` to clear multi-selection inside the Search dialog closes the entire Search dialog**
   - **Location:** `apps/web/src/Workspace.tsx:358-361`, `apps/web/src/TaskList.tsx:406-409`, `apps/web/src/TaskList.tsx:456-461`
   - **Details:** `TaskList.tsx:407` only calls React's synthetic `e.stopPropagation()` (which does not stop the native `keydown` event from reaching Radix Dialog's `document`-level `Escape` listener), and `selectionBar`'s `onKeyDown` (`TaskList.tsx:458-460`) does not stop propagation at all. `Workspace.tsx:359` only prevents Radix dismissal when `event.target.closest('.detail,[role=menu]')`. As a result, pressing `Escape` on a selected search row or inside the selection bar closes the entire Search dialog instead of only clearing the selection.
   - **Fix:** Mark the selection bar (e.g., `data-selection-bar`) and extend `Workspace.tsx:359` to call `event.preventDefault()` when a selection is active inside the search dialog (e.g., `event.target.closest('.detail,[role=menu],[data-marked],[data-selection-bar]')` or checking for `[data-selection-bar]` inside the dialog), and add a jsdom test verifying `Escape` clears search selection without closing the dialog.

5. **Bulk actions in Completed view (and on completed Search results) offer `Complete` instead of `Reopen`**
   - **Location:** `apps/web/src/TaskActions.tsx:213-227`
   - **Details:** `TaskActions.tsx:214` sets `label: t(!bulk && row.status === 'completed' ? 'menu.reopen' : 'report.complete')`. Multi-selecting completed tasks in Completed history (or Search) and opening `Selection actions` displays `Complete`, which calls `POST /tasks/:id/complete` on already-completed tasks and fails every item with `409 already_completed`.
   - **Fix:** When `rows.every((task) => task.status === 'completed')`, show `Reopen` in bulk mode and run `api.reopen(task.id, task.version)` (with Undo calling `api.complete(task.id, reopened.version)`). For mixed open/completed selections (possible in Search), either only apply `Complete` to open rows or expose both `Complete` and `Reopen` scoped to matching rows.

6. **Sidebar list/folder context menu changes have zero automated tests while `REPORT.md` claims coverage**
   - **Location:** `apps/web/src/OrganizationNav.tsx:246-251`, `apps/web/src/OrganizationNav.tsx:270-280`, `apps/web/src/OrganizationNav.tsx:355-373`, `apps/web/src/OrganizationNav.tsx:406-420`, `tasks/P1-T19b-context-menu-multiselect.REPORT.md:49`
   - **Details:** Neither `OrganizationNav.test.tsx` (unchanged in this PR), `Workspace.test.tsx`, `accessibility.mjs`, nor `dev/testenv/e2e/task-order.spec.ts` tests any of the new sidebar context-menu behavior (right-click, `Shift+F10`/`ContextMenu`, arrow/`Home`/`End` keyboard navigation, or `"New list in folder"`). Yet `tasks/P1-T19b-context-menu-multiselect.REPORT.md:49` lists `OrganizationNav tests and browser audit` as test coverage for Prototype 4 list/folder context menu management, overstating what is tested (`docs/CONVENTIONS.md §12`).
   - **Fix:** Add unit tests in `apps/web/src/OrganizationNav.test.tsx` covering right-click and `Shift+F10`/`ContextMenu` opening list/folder options, arrow/`Home`/`End`/`Escape` navigation, and `"New list in folder"` opening the list creation dialog pre-bound to that folder.

### MINOR

7. **`Add subtask` from Search result context menu can focus the background workspace's input**
   - **Location:** `apps/web/src/TaskList.tsx:120-128`
   - **Details:** `document.querySelector<HTMLInputElement>('[data-add-child]')` matches the first `[data-add-child]` in document order. If the main workspace already has a task open in its Detail panel behind the Search dialog portal, `Add subtask` from Search resolves the inert background input instead of the Search dialog's Detail panel.
   - **Fix:** Scope the query to the current `TaskList` / Detail container via a ref (or pass a focus flag into `Detail`/`TaskParts`).

8. **Duplicate row ellipsis buttons, non-distinct `aria-label="Task actions"`, and missing `aria-description` on marked rows in Search and Completed**
   - **Location:** `apps/web/src/TaskList.tsx:436-451`, `apps/web/src/TaskList.tsx:888-890`, `apps/web/src/Search.tsx:193-198`, `apps/web/src/Completed.tsx:106-114`
   - **Details:** Every task row renders `<Button aria-label="Task actions">…</Button>` without the task title, immediately beside `OrderMenu`'s `•••` button (`Options for <title>`) in project lists (visible in `design/shots/impl/context-menu-light.png` and `context-menu-dark.png`). Screen reader users get repeated identical `"Task actions"` button names, and touch users see two adjacent ellipsis icons. Also, `Search.tsx` and `Completed.tsx` apply `data-marked` visually but omit the `aria-description={marked.includes(...) ? t('order.marked') : undefined}` attribute present in `TaskList.tsx:840-842`.
   - **Fix:** Include the task title in the menu button label (e.g., `Task actions for {title}`), consider consolidating or visually distinguishing the two row ellipsis controls, and add `aria-description` to marked row buttons in `Search.tsx` and `Completed.tsx`.

9. **Menu, dialog, and batch UX/edge-case polish**
   - **Locations:**
     - `apps/web/src/TaskActions.tsx:255-276`: Neither the `Pick…` date dialog nor the bulk `Complete` dialog renders a `Cancel` button, and `DialogContent` has no built-in close button (`apps/web/src/components/ui/dialog.tsx`), leaving touch/pointer users without an explicit cancel control (compare `TaskList.tsx:928` and `OrganizationNav.tsx:582`).
     - `apps/web/src/ActionMenu.tsx:27-28, 98`: `stack` stores `MenuItem` object references instead of submenu path keys resolved against the latest `items` prop (and does not reset when `anchor` changes), risking stale `version` closures if props refresh while a submenu is open; pointer/touch users also lack a Back button inside submenus.
     - `apps/web/src/TaskActions.tsx:141-143`: `Next week` hardcodes Monday (`today.add({ days: 8 - today.dayOfWeek })`) instead of honoring `profile.weekStart` like `QuickAdd` (`packages/core/src/quick-add/lang-en.ts:157-160`) and `CalendarField.tsx:35-38`.
     - `apps/web/src/TaskActions.tsx:72-76`: Single-task context-menu actions (`Delete`, `Move to list`, `Priority`, `Due date`, `Tags`) route through `batch()` and display `"1 succeeded, 0 failed."` instead of a single-task notice.
     - `apps/web/src/TaskList.tsx:382-386`: Opening a task menu in `Completed` view uses `run(...)`, which triggers `invalidate()` (`TaskList.tsx:365`) and refetches completed history before any action is chosen.
     - `apps/web/src/TaskList.tsx:413-414`: `Shift+click` does not call `e.preventDefault()`, triggering native browser text highlighting across task titles.
     - `apps/web/src/TaskList.tsx:810-811`: Multi-selection sidebar drag `accepts` requires `tasks.every((r) => !r.parentId && r.listId !== dest.id)`, rejecting drops in smart/tag views when one selected task is already in the destination list (whereas `TaskActions.tsx:160` only disables a destination when *all* selected tasks are already in it).
   - **Fix:** Add `Cancel` buttons to both `TaskActions` dialogs; key `ActionMenu`'s `stack` by submenu label resolved from `items` (and reset on `anchor` change); compute `Next week` using `profile.weekStart`; format single-task notices separately from bulk summaries; fetch Completed task metadata outside `run()`'s invalidation path; call `e.preventDefault()` on modifier-clicks; and align sidebar multi-drag `accepts` with `TaskActions`'s list check (skipping tasks already in `dest`).

## What I Verified

- Inspected `git status`, `git log --oneline origin/main..HEAD`, `git diff --stat origin/main...HEAD`, full PR diff across all modified/added source, test, audit, E2E, i18n, and report files, plus both light and dark screenshots (`design/shots/impl/context-menu-light.png`, `design/shots/impl/context-menu-dark.png`), and cross-checked against `SPEC-MVP.md`, `docs/api.md`, `docs/CONVENTIONS.md`, `design/proposals/gemini-a-v2/NOTES.md`, `tasks/P1-T19b-context-menu-multiselect.md`, `packages/core/src/task-schemas.ts`, and `apps/server/src/tasks/service.ts`.
- `git diff --check origin/main...HEAD` — exited `0` (clean).
- `git diff origin/main...HEAD -- apps/web/ dev/ tasks/ | grep -nE "file://|/home/|10\.80\.|new Date\(|Date\.now\(" || true` — exited `0` (no matches).
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "task menu|ranges across|versioned task endpoint|deep link|uses the task context menu"` — exited `0` (`16 passed | 171 skipped`).
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/i18n/catalog.test.ts` — exited `0` (`1 passed`).
- `grep -rn "New list in folder\|menu.newList\|organization-options" apps/web/src/ apps/web/scripts/ dev/testenv/e2e/` — confirmed zero test or audit references to the new sidebar context menu actions.
- Reviewed `.review-evidence.md` for full-suite / `nix build .#checks.x86_64-linux.quality -L` evidence.

VERDICT: CHANGES_REQUESTED
