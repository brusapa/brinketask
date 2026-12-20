# Review of PR #49 by Gemini

## Summary

PR #49 implements fractional task/subtask reordering (pointer drag with insertion line, `Alt+↑`/`Alt+↓`, and row/subtask `OrderMenu` Move up/down), single- and multi-task drag/menu moves to sidebar lists (including Inbox) with versioned Undo restoring original list and `sortKey`, and `N`/`Q` Quick Add focus shortcuts with input/dialog guards.

Spec coverage against `SPEC-MVP.md` §5.1/§5.2/§5.7, `tasks/P1-T18-task-reorder-move-shortcuts.md`, and `design/proposals/gemini-a-v2/NOTES.md` item 5 is largely complete, and the deferrals in `tasks/P1-T18-task-reorder-move-shortcuts.REPORT.md` for prototype items 4 and 6 accurately match the planned `P1-T19b` scope under issue #41. Concurrency handling (versioned `PATCH` writes, tied-key spreading in `reorderPlan`, conflict reload, and version-preserving Undo) is solid.

However, targeted verification in Chromium and code inspection found three **IMPORTANT** issues in focus management, drag-leave handling, and subtask reordering outside manually sorted list views, plus several minor issues.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Focus is lost to `document.body` after subtask keyboard reorder (`Alt+↑`/`Alt+↓`) and row-menu `Move to list`**
   - **Locations:** `apps/web/src/TaskParts.tsx:137-152, 206, 250, 260, 299` (`InlineText` at `apps/web/src/TaskParts.tsx:45`), `apps/web/src/TaskList.tsx:323-381, 748-768`
   - **Problem:**
     - In `TaskParts`, subtask controls (`Checkbox`, `Rename`, `Open`, `Delete`) become `disabled={busy}` while the reorder `PATCH` is in flight. When a keyboard user presses `Alt+ArrowUp` or `Alt+ArrowDown` on a focused subtask control, disabling it immediately blurs focus to `document.body`, and unlike checklist reorder (`TaskParts.tsx:113-118, 159-169`), `childOrder` never registers a callback in `restorePartFocus`. Verified in Chromium: pressing `Alt+ArrowDown` or `Alt+ArrowUp` on a subtask button drops `document.activeElement` to `BODY`, preventing repeated keyboard reordering.
     - In `TaskList`, choosing a destination list from the row `OrderMenu`'s `<NativeSelect>` closes `<details>` (unmounting the focused `<select>`) and removes the moved `<li>` from a normal list without moving focus to a sensible control (unlike `Detail`'s `move` handler at `TaskList.tsx:830-836`). Verified in Chromium: `document.activeElement` drops to `BODY`.
   - **Concrete fix:**
     - In `TaskParts.tsx`, pass the focused element (or a stable row/control locator from `useTaskOrder`'s `onKeyDown` target) into `restorePartFocus.current` inside `childOrder`'s save callback so focus is restored once `!busy` (matching checklist `reorder`).
     - In `TaskList.tsx`, when moving via row `OrderMenu`, capture the next remaining visible row (or previous row, `#quick-add`, or `#list-heading`) when moved tasks leave the current list—or the row's `<summary>` if the task remains visible in a smart view—and restore focus after the state update commits.

2. **Unguarded `onDragLeave` clears the sidebar drop highlight and list insertion line when crossing child elements or adjacent rows**
   - **Locations:** `apps/web/src/OrganizationNav.tsx:272`, `apps/web/src/task-order.ts:75-77`
   - **Problem:** HTML5 `dragleave` bubbles from child elements (`<Button>`, `<span>`, icons, `<Checkbox>`, `<OrderMenu>`). Because both handlers unconditionally reset `target` / `line` without checking `event.currentTarget.contains(event.relatedTarget)` or verifying that the leaving element owns the active highlight, moving the pointer across a child inside a row or list immediately clears the visual drop affordance, and a late `dragleave` from a previous row can erase the highlight set by `dragover` on the next row. Verified in Chromium: dispatching `dragleave` with `relatedTarget` inside the same row/list clears both the sidebar ring highlight and the task insertion line (`boxShadow`).
   - **Concrete fix:**
     - In `apps/web/src/OrganizationNav.tsx:272`:
       ```ts
       onDragLeave={(e) => {
         if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
         setTarget((current) => (current === row.id ? undefined : current));
       }}
       ```
     - In `apps/web/src/task-order.ts:75-77`:
       ```ts
       onDragLeave(event) {
         if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
           return;
         setLine((current) =>
           current === index || current === index + 1 ? undefined : current,
         );
       },
       ```

3. **Subtask reordering in `Detail` is disabled in smart views, Search, and date/priority-sorted lists with no explanation**
   - **Locations:** `apps/web/src/TaskList.tsx:295, 821`, `apps/web/src/Detail.tsx:77, 98, 263`, `apps/web/src/TaskParts.tsx:100, 137, 269`
   - **Problem:** The server always hydrates `task.subtasks` in manual `sortKey` order (`apps/server/src/tasks/service.ts:350`: `.orderBy(asc(tasks.sortKey), asc(tasks.id))`), independent of the outer list's sort mode or view. However, `TaskList` passes `manual = !view && !search && sort === 'manual'` to `Detail` -> `TaskParts`, disabling subtask drag, `Alt+↑`/`Alt+↓`, and both `OrderMenu` buttons whenever a parent task is opened from Today, Tomorrow, Next 7 Days, Tag view, Search, or a date/priority-sorted list—even though checklist items directly underneath remain reorderable and there is no explanation in `Detail` (or anywhere in the Search dialog) for why subtask reordering is disabled.
   - **Concrete fix:** Remove the `manual` prop from `Detail` and `TaskParts`, and gate `childOrder` and subtask `OrderMenu` solely on `!busy` (consistent with checklist reordering in `TaskParts.tsx`). Add a unit test covering subtask reorder when opened from a smart view or date-sorted list.

### MINOR

1. **Quick Add in `Completed` view reports errors to the sidebar footer, lacks a ref submit lock, and gives no success feedback**
   - **Location:** `apps/web/src/Workspace.tsx:340, 445-470`
   - **Problem:** Quick Add in `Completed` writes errors via `setPreferenceError`, which only renders inside the sidebar footer (`Workspace.tsx:340`)—hidden off-screen on mobile (`<= 760px`) when the drawer is closed and unrelated to preferences. It also guards submission with React state (`if (saving) return;`) rather than a ref lock (unlike `TaskList`'s `lock.current`), allowing two rapid submits in the same tick to send duplicate concurrent `POST`s, and `created={() => setPreferenceError('')}` gives no confirmation when a task is created in Inbox from Completed.
   - **Concrete fix:** Give `Completed`'s Quick Add a dedicated status/alert notice rendered inside `<main>` (or `Notices`), guard `run` with a ref lock, and announce creation (e.g., `"Added to Inbox"` or `shell.saved`).

2. **`aria-pressed` on task title buttons misrepresents non-toggle buttons**
   - **Location:** `apps/web/src/TaskList.tsx:704`
   - **Problem:** Setting `aria-pressed={row.parentId ? undefined : marked.includes(row.id)}` exposes every parent task row button to screen readers as a toggle button (`not pressed`), even though normal activation (`Enter`/`Space`/click) opens the detail panel (`aria-current`) rather than toggling `aria-pressed` (which only changes on `Ctrl`/`Cmd`+click).
   - **Concrete fix:** Omit `aria-pressed` unless the button actually toggles on normal activation, or only expose multi-select state when selection mode is active / through dedicated selection semantics in `P1-T19b`.

3. **`dataTransfer` receives the wrong task ID when dragging from non-first sections in `Today` / `Next 7 Days`**
   - **Locations:** `apps/web/src/TaskList.tsx:296, 664-674`, `apps/web/src/task-order.ts:67`
   - **Problem:** `useTaskOrder` is bound to the flattened `visibleRows`, but `order.props(index, ...)` is called with the per-group `index` (`0..tasks.length - 1`). Dragging a task from the second or later section writes an earlier section's task ID into `dataTransfer.setData('text/plain', rows[index]!.id)`. Currently masked because `OrganizationNav` reads `TaskDrag` context instead of `dataTransfer`.
   - **Concrete fix:** Pass the row's ID (or its index in `visibleRows`) into `order.props`, or pass `row.id` explicitly to `setData`.

4. **Subtask rows in smart views show an `OrderMenu` containing only two permanently disabled buttons**
   - **Location:** `apps/web/src/TaskList.tsx:741-769`
   - **Problem:** For a dated subtask rendered in `Today`, `Tomorrow`, `Next 7 Days`, or a tag view, `!row.parentId` omits `Move to list` while `!manual` disables both `Move up` and `Move down`, leaving a menu button with no enabled actions.
   - **Concrete fix:** Omit `<OrderMenu>` when `row.parentId && !manual` (until `P1-T19b` adds non-order row actions).

5. **Minor cleanup & test gaps in batch move**
   - **Locations:** `apps/web/src/TaskList.tsx:362-365`, `apps/web/src/Workspace.test.tsx:2841-2971`
   - **Problem:** In `moveTasks`, a mid-batch `401 unauthenticated` calls `onExpired()` and then continues to `invalidate()` and `notify(...)` instead of returning early. Additionally, `Workspace.test.tsx` does not yet have unit tests for partial batch move failure + partial Undo (`order.partial`), batch Undo conflict (`409`), or `OrderMenu`'s `Move up`/`Move down`/`Move to list` controls.
   - **Concrete fix:** Return immediately after `onExpired()` on mid-batch `401`, and add jsdom tests for partial batch move + Undo, failed Undo, and `OrderMenu` controls.

---

## What Was Verified

- Reviewed `.review-evidence.md` (confirmed `nix build .#checks.x86_64-linux.quality -L` passed on head `9ff40d7` and hygiene greps clean).
- Reviewed full diff against `origin/main`, `tasks/P1-T18-task-reorder-move-shortcuts.md`, `tasks/P1-T18-task-reorder-move-shortcuts.REPORT.md`, `tasks/P1-T19b-context-menu-multiselect.md`, `SPEC-MVP.md` §5.1/§5.2/§5.7, `design/proposals/gemini-a-v2/NOTES.md`, `docs/CONVENTIONS.md`, `docs/api.md`, and both light/dark screenshots.
- `git diff --check origin/main...HEAD` and hygiene pattern scan (`file://`, absolute home paths, private IPs): **passed (clean)**.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "reorders by keyboard|moves a selection|focuses Quick Add|reorders children|reloads a conflicted|makes space"`: **7 passed (149 skipped)**.
- Targeted Playwright/Chromium reproduction script against the Vite dev server verifying focus and `dragleave` behavior:
  - Top-level task `Alt+ArrowDown`/`Alt+ArrowUp` and `OrderMenu` Move up/down: kept focus in Chromium.
  - Subtask `Alt+ArrowDown` and `Alt+ArrowUp` on `Rename Sub A`: **confirmed focus dropped to `BODY`**.
  - Row `OrderMenu` `Move to list`: **confirmed focus dropped to `BODY`**.
  - Child `dragleave` on sidebar list (`OrganizationNav`) and task row (`TaskList`): **confirmed highlight (`ring-2`) and insertion line (`boxShadow`) cleared immediately**.

VERDICT: CHANGES_REQUESTED
