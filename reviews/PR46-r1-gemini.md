# Review of PR #46 by Gemini

## Summary

PR #46 (`p1/subtasks-checklist-ui`) adds subtask and checklist editing to the task detail panel (`apps/web/src/TaskParts.tsx`, `apps/web/src/Detail.tsx`, `apps/web/src/TaskList.tsx`), adds `taskVersion` optimistic-concurrency checking to `PATCH /api/v1/tasks/:id/checklist/:itemId` (`packages/core/src/task-schemas.ts`, `apps/server/src/tasks/service.ts`, `docs/api.md`, `apps/server/src/tasks/tasks.integration.test.ts`), and adds jsdom + fixed-clock Playwright E2E coverage plus i18n catalog strings.

Overall, the architecture is clean and well-scoped (~660 non-test lines): checklist operations send `taskVersion` and roll back optimistically on failure/409, the server validates `taskVersion` under the existing task lock after membership checks (preserving 404 isolation and global lock order), all UI strings are localized in `en.json`, the subtask-vs-checklist distinction matches the approved prototype (`design/proposals/gemini-a-v2/NOTES.md` item 1), and the REPORT coverage table accounts for SPEC §5.2, §5.4, and prototype items 1 and 4–6 (with sidebar drag and context-menu/multi-select items explicitly mapped to `P1-T18` and `P1-T19b` under issue #41).

However, four **IMPORTANT** issues need to be addressed before merge: a `404` handling bug in `changeParts` that evicts the live parent task from the list, a hard dependency on the unmerged P1-T19a `/reopen` endpoint, mobile `Sheet` dismissal when pressing `Escape` inside inline rename or checklist menus, and focus/accessibility audit gaps (focus loss on item deletion, a 16×16 px drag handle, and `audit:a11y` fixtures containing zero subtasks or checklist items).

## Findings

### BLOCKING

None.

### IMPORTANT

1. **`changeParts` evicts the live parent task and closes the detail panel on any child/item `404 not_found`**
   - **Location:** `apps/web/src/TaskList.tsx:719-747` and `apps/web/src/TaskList.tsx:250-291`
   - **Issue:** `changeParts` calls `run(..., active.id)` (line 720) and `run(..., fresh.id)` in its Undo callback (line 740) without passing `'task'` as the `refreshMissing` parameter (unlike `save` at line 755). When a subtask is concurrently deleted in another tab, the parent task is still alive and its version has not changed; mutating that subtask returns `404 not_found`. Because `refreshMissing` is `undefined`, `run()` skips `api.get(active.id)` and executes lines 281–285 with `id = active.id`, removing the live parent task from `rows` and closing its detail panel. This also triggers on this branch whenever a user tries to reopen a subtask via `/reopen` (see Finding 2). Additionally, when `active` is itself a subtask (`active.parentId !== null`) and genuinely returns `404` on refresh in a normal list view (where `invalidate()` is not called), line 283 only filters top-level `rows` and leaves the deleted subtask cached inside its parent's `subtasks` array.
   - **Fix:** Pass `'task'` as the third argument to `run(..., active.id, 'task')` and `run(..., fresh.id, 'task')` in `changeParts`, so `run()` fetches `api.get(id)` first and only evicts `id` if the parent itself is gone. In the `404` cleanup path (`apps/web/src/TaskList.tsx:281-285`), also prune `id` from `row.subtasks` on remaining rows (and `linkedTask`). Add a regression test in `apps/web/src/Workspace.test.tsx` where a subtask mutation returns `404` while `GET /api/v1/tasks/:parentId` returns the live parent without that subtask, asserting that the parent remains in the list and open in the detail panel.

2. **Reopening a completed subtask after reload, task switch, or >55 s calls an endpoint (`POST /api/v1/tasks/:id/reopen`) that does not exist on this branch or `origin/main`**
   - **Location:** `apps/web/src/api/tasks.ts:151-152`, `apps/web/src/TaskParts.tsx:187-195`, `apps/server/src/tasks/routes.ts`, `tasks/P1-T17-subtasks-checklist-ui.REPORT.md:10,27`
   - **Issue:** Deliverable 1 of `tasks/P1-T17-subtasks-checklist-ui.md` requires "complete/reopen with the checkbox". `TaskParts.tsx:187-195` uses `api.undo` only for completions performed in the current component mount within 55 s, and otherwise calls `api.reopen(row.id, row.version)` (`POST /api/v1/tasks/:id/reopen`). That route is neither implemented in `apps/server/src/tasks/routes.ts` nor documented in `docs/api.md` on this branch or `origin/main` (it belongs to `P1-T19a`). As a result, merging PR #46 before P1-T19a leaves reopening any previously completed subtask after reload, navigation, or 55 s broken with a `404` (and currently evicts the parent via Finding 1), and the in-branch E2E (`dev/testenv/e2e/tasks-detail.spec.ts:276-279`) only exercises the immediate `/undo` path.
   - **Fix:** Either merge/rebase P1-T19a (`POST /api/v1/tasks/:id/reopen`) onto `main` before merging PR #46 and include the reload-then-reopen assertion directly in `dev/testenv/e2e/tasks-detail.spec.ts`, or explicitly gate PR #46 on P1-T19a and record the issue/PR dependency in the REPORT coverage table status column per `PROCESS.md`.

3. **Pressing `Escape` during inline rename or inside an open checklist options menu dismisses the entire Task Details `Sheet` on mobile**
   - **Location:** `apps/web/src/Detail.tsx:307-310`, `apps/web/src/TaskParts.tsx:68-71`, `apps/web/src/TaskParts.tsx:389-395`
   - **Issue:** On desktop, `Detail.tsx:327-329` handles `Escape` via React `onKeyDown` on `<aside>`, so `e.stopPropagation()` in `InlineText` and `<details>` keeps the detail panel open. On mobile (`<= 760px`), `Detail.tsx:299-319` renders inside a Radix `Sheet`/`Dialog` whose `DismissableLayer` listens on `document` outside React's synthetic event tree. `Detail.tsx:307-310` only calls `event.preventDefault()` when `event.target.closest('[data-calendar-open]')` matches, so pressing `Escape` to cancel renaming a subtask/checklist item or to close a checklist `<details open>` menu closes the entire mobile detail sheet.
   - **Fix:** Mark the inline-rename `<Input>` when `editing` is true (e.g., `data-inline-editing={editing || undefined}`), call `e.preventDefault()` alongside `e.stopPropagation()` on `Escape` in `apps/web/src/TaskParts.tsx:68-71,389-395`, and update `Detail.tsx:308-310` to check `event.target.closest('[data-calendar-open],[data-inline-editing],details[open]')`. Add a mobile-viewport test in `apps/web/src/Workspace.test.tsx` verifying `Escape` cancels rename / closes the checklist menu without closing the sheet.

4. **Focus drops to `document.body` on subtask/checklist deletion, and `audit:a11y` / `accessibility.test.tsx` do not audit any subtasks or checklist items (plus 16×16 px drag handle)**
   - **Location:** `apps/web/src/TaskParts.tsx:221-235,355-367,383-395,417-438`, `apps/web/src/audit-fixture.test-data.ts:39-42`, `apps/web/scripts/accessibility.mjs`, `apps/web/src/accessibility.test.tsx`
   - **Issue:**
     - Deleting a subtask (`TaskParts.tsx:221-235`) or checklist item (`TaskParts.tsx:417-438`) immediately unmounts the focused Delete button via optimistic state without moving focus, dropping keyboard focus to `document.body` (unlike `TaskList.tsx:373-387` and `TaskParts.tsx:100-106`). Also, unlike `OrganizationNav.tsx:310-312`, the checklist `<details>` menu has no `onBlur` handler, so Tabbing past `Delete` leaves the floating menu open over subsequent rows.
     - `apps/web/src/audit-fixture.test-data.ts:39-42` sets `checklist: []` and `subtasks: []` on `Review draft`, so neither `pnpm --filter @brinketask/web audit:a11y` nor `apps/web/src/accessibility.test.tsx` ever runs axe-core, contrast, or 24 px target-size checks on subtask cards, priority-colored checkboxes, metadata pills, the parent breadcrumb, checklist rows, `<progress>`, or the checklist options menu.
     - The checklist drag handle `<span draggable={!busy} className="cursor-grab"><GripVertical size={16} /></span>` (`TaskParts.tsx:355-367`) is only 16×16 px (< 24 px per SPEC §5.8 / WCAG 2.5.8) and lacks `aria-hidden="true"` on the icon.
   - **Fix:** Move focus to the next/previous item's control (or the corresponding "Add subtask" / "Add checklist item" input when the last item is deleted) on delete; close `<details>` on `onBlur` when `!e.currentTarget.contains(e.relatedTarget)`; give the drag handle at least a 24×24 px hit target (e.g., `inline-grid size-6 place-items-center cursor-grab`) with `aria-hidden="true"` on `GripVertical`; and add representative subtasks (dated, prioritized, with reminder) and checklist items to `apps/web/src/audit-fixture.test-data.ts` so both `accessibility.test.tsx` and `scripts/accessibility.mjs` audit `TaskParts` (including an open checklist menu and a navigated subtask detail with breadcrumb) in light/dark themes and both viewports.

### MINOR

1. **Committed UI screenshots are stale relative to the final `TaskParts.tsx`**
   - **Location:** `design/shots/impl/task-parts-light.png`, `design/shots/impl/task-parts-dark.png`
   - **Issue:** Both screenshots show the subtask due-date pill as raw ISO `2027-02-09` (instead of `09/02/2027` formatted via `dueLabel` to match the user's `dd/MM/yyyy` preference shown right above it) and show a neutral border on the High-priority subtask checkbox rather than `border-destructive`, indicating they were captured before the final `TaskParts.tsx` changes.
   - **Fix:** Regenerate `design/shots/impl/task-parts-light.png` and `design/shots/impl/task-parts-dark.png` from the current build.

2. **`createId` retains a colliding UUIDv7 after 4xx errors**
   - **Location:** `apps/web/src/TaskParts.tsx:135-141,300-303,466-469`
   - **Issue:** Unlike `TaskList.tsx:302-304`, `createId` only clears `addIds` on success (`done()`). If a subtask or checklist `POST` fails with a non-408 4xx error (such as `409 id_conflict`), retrying with the same text reuses the same ID until remount.
   - **Fix:** Clear the cached key in a `catch` block on `ApiError` with `status >= 400 && status < 500 && status !== 408`, matching `TaskList.tsx:302-304`.

3. **Subtask `<time dateTime>` omits time/instant for timed subtasks**
   - **Location:** `apps/web/src/TaskParts.tsx:212-214`
   - **Issue:** `<time dateTime={row.dueDate}>` only sets the date even when `row.dueTime` or `row.dueAt` is present (while `dueLabel` renders the full date and time).
   - **Fix:** Match `apps/web/src/TaskList.tsx:572-576` (`row.dueAt ?? (row.dueTime ? row.dueDate + 'T' + row.dueTime : row.dueDate)`).

4. **`linkedId` continues fetching a breadcrumb-opened parent after the user closes it or selects another task**
   - **Location:** `apps/web/src/TaskList.tsx:87,702-718`
   - **Issue:** Opening a parent via breadcrumb in a smart view sets `linkedId.current = parent.id`, which is never cleared when closing the detail panel or selecting another task in `rows`. Subsequent visibility refreshes or sort changes keep issuing `GET /api/v1/tasks/:parentId` unnecessarily.
   - **Fix:** Clear `linkedId.current` and `linkedTask` when closing Detail or selecting an unrelated row in `rows`.

## What I Verified

- **Diff & history inspection:** `git status && git log --oneline origin/main..HEAD && git diff --stat origin/main...HEAD` — 8 commits, 15 files changed (`+1063 / -47`, ~660 non-test lines); `research/` and `spikes/` untouched.
- **Diff whitespace & secret/path hygiene:** `git diff --check origin/main...HEAD` and regex scan over the text diff for `file://`, home paths, internal IPs, and personal emails — exit 0, zero matches.
- **Targeted web tests:** `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx src/i18n/catalog.test.ts` — **PASS** (`2 passed`, `139 passed` tests: 1 catalog test + 138 workspace tests in 11.11s).
- **Evidence checked:** `.review-evidence.md` confirms clean `git diff --check`, clean leakage greps, and `nix build .#checks.x86_64-linux.quality` PASS at `bbc0417`.
- **Visual inspection:** Reviewed `design/shots/impl/task-parts-light.png` and `design/shots/impl/task-parts-dark.png` against `apps/web/src/TaskParts.tsx` and `design/proposals/gemini-a-v2/NOTES.md`.

VERDICT: CHANGES_REQUESTED
