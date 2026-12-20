# Review round 2 of PR #49 by Gemini

## Summary

Reviewed the round 2 delta (`05020cf..1db9a2b`, 6 commits) against the round 1 reviews (`reviews/PR49-r1-claude.md`, `reviews/PR49-r1-gemini.md`) and the round 1 fix brief. All 9 brief items and every round 1 finding from both reviewers are cleanly resolved with targeted jsdom and Playwright E2E coverage, and no regressions or new issues were found in the new commits.

---

## Resolution of Previous Findings and Fix Brief Items

1. **Brief #1 / Claude IMPORTANT 1 & Gemini IMPORTANT 1 — Keyboard focus preservation across top-level reorder, subtask reorder, and row-menu `Move to list`, plus Playwright E2E assertions** — **Resolved**
   - **Top-level `Alt+ArrowDown`/`Alt+ArrowUp` & `OrderMenu` Move up/down:** `useTaskOrder` (`apps/web/src/task-order.ts:28-36, 114-119`) captures the focused control (normalizing controls inside `<details>` to `<summary>`) and `OrderMenu` (`apps/web/src/OrderMenu.tsx:18, 56-58`) passes `<summary>` to `move()`. `TaskList` (`apps/web/src/TaskList.tsx:130-143, 313-317`) stores `moveFocus.current = () => focus` and restores focus in `useLayoutEffect` whenever `document.activeElement === document.body` after `rows` update, clearing the ref once `!busy`.
   - **Subtask `Alt+ArrowUp`/`Alt+ArrowDown` & subtask `OrderMenu`:** `TaskParts` (`apps/web/src/TaskParts.tsx:107-113, 134-136`) registers `restorePartFocus.current = () => focus.focus()` in `childOrder`'s save callback so focus returns to the same subtask control once `!busy` re-enables it.
   - **Row `OrderMenu` `Move to list`:** `TaskList` (`apps/web/src/TaskList.tsx:340-351, 755-760`) closes `<details>` onto `<summary>`, captures remaining neighbors via `focusAfterRowMove(row.id)`, and restores focus in `useLayoutEffect` to `<summary>` if the task stays visible (smart view), else the next visible row, previous visible row, `#quick-add`, or `#list-heading`. Covered in `apps/web/src/Workspace.test.tsx:2998-3046` (`Move down`/`Move up` and `next`/`previous`/`empty`/`smart` moves).
   - **Playwright real-browser assertion:** `dev/testenv/e2e/task-order.spec.ts:57-94` verifies `toBeFocused()` in Chromium after consecutive `Alt+ArrowDown` and `Alt+ArrowUp` on a top-level task, consecutive `Alt+ArrowDown` and `Alt+ArrowUp` on a subtask, and subtask `OrderMenu` `Move down`.

2. **Brief #2 / Gemini IMPORTANT 2 & Claude MINOR 6 — `onDragLeave` guard in `OrganizationNav.tsx` and `task-order.ts` + jsdom tests** — **Resolved**
   - `apps/web/src/OrganizationNav.tsx:277-284` ignores `dragleave` when `event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)` and only clears `target` when `current === row.id`.
   - `apps/web/src/task-order.ts:31, 50-56, 80-90` tracks `line` as `{ id, slot }`, guards child transitions with `event.currentTarget.contains(event.relatedTarget)`, and only clears `line` when `current?.id === id` so late `dragleave` events from an adjacent row cannot clear the active insertion line even on a shared boundary slot.
   - Covered for both task rows and sidebar lists in `apps/web/src/Workspace.test.tsx:3048-3079`.

3. **Brief #3 / Gemini IMPORTANT 3 & Claude MINOR 7 — Subtask reorder in `Detail` independent of outer list sort/view + test + report update** — **Resolved**
   - Removed the `manual` prop from `Detail` (`apps/web/src/Detail.tsx:74-99, 258-262`), `TaskList` (`apps/web/src/TaskList.tsx:839-845`), and `TaskParts` (`apps/web/src/TaskParts.tsx:96-105, 134, 276-284`), gating subtask reorder solely on `!busy`.
   - Tested reordering subtasks in `Detail` opened from both `Inbox` and `Today` in `apps/web/src/Workspace.test.tsx:2924-2961`.
   - `tasks/P1-T18-task-reorder-move-shortcuts.REPORT.md` spec coverage table updated accordingly.

4. **Brief #4 / Claude MINOR 1 & Gemini MINOR 2 — Remove `aria-pressed` from task title buttons** — **Resolved**
   - Replaced `aria-pressed` on task title buttons in `apps/web/src/TaskList.tsx:683-685` with `aria-description={marked.includes(row.id) ? t('order.marked') : undefined}` (`"Selected for move"` in `apps/web/src/i18n/locales/en.json:209`).
   - Verified no `aria-pressed` remains on task rows (`apps/web/src/Workspace.test.tsx:3119-3122`).

5. **Brief #5 / Claude MINOR 2 — ICU pluralization for partial-move toast** — **Resolved**
   - Updated `order.partial` in `apps/web/src/i18n/locales/en.json:210` to `"Moved {count, plural, one {# task} other {# tasks}} to {name}. The remaining tasks could not be moved."`.
   - Verified by `apps/web/src/i18n/catalog.test.ts` and both singular (`1 task`) and plural (`2 tasks`) assertions in `apps/web/src/Workspace.test.tsx:3106-3163`.

6. **Brief #6 / Gemini MINOR 3 — Write real row ID into `dataTransfer` in grouped sections** — **Resolved**
   - `useTaskOrder.props` (`apps/web/src/task-order.ts:38-41, 67-71`) now takes `id` explicitly and uses it for `source.current` and `dataTransfer.setData('text/plain', id)`; callers pass `row.id` (`apps/web/src/TaskList.tsx:645`, `apps/web/src/TaskParts.tsx:198`).
   - Covered for a task in the second `Today` section in `apps/web/src/Workspace.test.tsx:3081-3104`.

7. **Brief #7 / Gemini MINOR 4 & Claude MINOR 5 — Omit `OrderMenu` when all actions are disabled + keep subtask inline rename selectable** — **Resolved**
   - `TaskList` (`apps/web/src/TaskList.tsx:741`) omits `<OrderMenu>` for subtask rows (`!row.parentId`), verified in `apps/web/src/Workspace.test.tsx:3103`.
   - `TaskParts` (`apps/web/src/TaskParts.tsx:198-215, 276-284`) moves `draggable`/`onDragStart`/`onDragEnd` onto a dedicated `<GripVertical>` handle (matching checklist items) so the inline rename `<input>` has no `[draggable=true]` ancestor (`apps/web/src/Workspace.test.tsx:2955-2957`), and omits both the handle and `<OrderMenu>` when `children.length <= 1`.

8. **Brief #8 / Gemini MINOR 5 — Stop `moveTasks` immediately on mid-batch 401 + jsdom tests for partial move/Undo, Undo 409, and `OrderMenu` actions** — **Resolved**
   - `TaskList.tsx:388-396` rethrows `ApiError('unauthenticated')` immediately out of `moveTasks`, so `run()` calls `onExpired()` without sending remaining PATCHes, without calling `invalidate()`, and without notifying a partial move.
   - Added jsdom coverage in `apps/web/src/Workspace.test.tsx` for `OrderMenu` Move up/down (`2998-3019`), `OrderMenu` Move to list (`3021-3046`), partial batch move + partial Undo (`3106-3163`), Undo `409` conflict + reload (`3165-3190`), and mid-batch `401` session expiry (`3192-3208`).

9. **Brief #9 / Claude MINOR 3 & 4, Gemini MINOR 1 — Completed-view Quick Add notice, ref lock, and confirmation + smart-view Quick Add destination confirmation** — **Resolved**
   - Extracted `CompletedQuickAdd` (`apps/web/src/QuickAdd.tsx:182-222`) wired in `apps/web/src/Workspace.tsx:433-448` with a ref-based submit lock (`lock = useRef(false)`), dedicated `<Notices>` rendered inside `<main>`, error retention for retry, and `"Added to {name}"` confirmation (`apps/web/src/i18n/locales/en.json:64`).
   - Smart-view `TaskComposer` in `apps/web/src/TaskList.tsx:590-603` displays the same destination confirmation (`"Added to Inbox"` or the explicit `^List` target).
   - Covered in `apps/web/src/Workspace.test.tsx:3210-3264`.

---

## New Findings (Delta `05020cf..1db9a2b`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None.

---

## What Was Verified

- Read the full delta `git diff 05020cf..HEAD` across all 12 changed files, plus full context for `TaskList.tsx`, `TaskParts.tsx`, `QuickAdd.tsx`, `Workspace.tsx`, `Completed.tsx`, `Notices.tsx`, `OrderMenu.tsx`, `OrganizationNav.tsx`, `task-order.ts`, `dev/testenv/e2e/task-order.spec.ts`, and `tasks/P1-T18-task-reorder-move-shortcuts.REPORT.md`.
- Reviewed `.review-evidence.md` confirming `nix build .#checks.x86_64-linux.quality` passed on head `1db9a2b` and hygiene greps clean; per review policy, did not re-run the full test suite, `nix flake check`, or the test-env pod.
- Ran targeted Vitest tests inside `nix develop` covering the i18n catalog and all new/modified round 2 tests:
  - `src/i18n/catalog.test.ts` and filtered `src/Workspace.test.tsx`: **21 passed (151 skipped), 0 failed**.
- Checked `git diff --check 05020cf..HEAD`, hygiene pattern grep on the delta, and `git status --short`: **clean** (no tracked files modified).

VERDICT: APPROVE
