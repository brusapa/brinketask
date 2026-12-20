# Review of PR #49 by Claude Opus 5.5

## Summary

PR #49 delivers most of what P1-T18 asks for:
- **Fractional sibling reorder.** `reorderPlan` in `apps/web/src/task-order.ts` uses `generateNKeysBetween` from core and spreads keys over tied neighbours.
- **Reorder controls.** Pointer drag shows an insertion line. `Alt+↑`/`Alt+↓` and Move up/down in the row and subtask `…` menus are the alternatives. All of these are disabled in smart views and in date/priority sort, and a note explains why.
- **Move to the sidebar.** One or more tasks can be dragged onto any sidebar list, including Inbox. The target is highlighted, same-list targets and subtasks are rejected, and Undo restores both `listId` and the original `sortKey` using each PATCH response's version.
- **`N`/`Q` shortcuts.** They are ignored in editors, during IME composition, with modifiers held, and while a dialog is open.
- **Stale state.** Versions are refreshed from each PATCH response. When a multi-key reorder or a batch move fails partway through, the list is reloaded so stale versions are not kept. A 409 conflict reloads the authoritative row.
- **Tests and report.** The jsdom and E2E tests cover the flows the brief requires, and the REPORT has the spec coverage table with light and dark screenshots.

One finding is IMPORTANT. Keyboard reorder downwards (`Alt+↓`, and "Move down" from the `…` menu) loses keyboard focus in real browsers. This breaks the focus-management expectation that comes with the WCAG 2.5.7 keyboard alternative. The jsdom tests can't catch it: jsdom doesn't apply focus fixup when React moves a DOM node, and nothing asserts focus after a reorder.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **`Alt+↓` / "Move down" sends keyboard focus to `<body>` in real browsers** (`apps/web/src/task-order.ts:105`, `apps/web/src/OrderMenu.tsx:57`, also the subtask list via `apps/web/src/TaskParts.tsx:205`)
   - **Cause:** After a reorder, `replace()` re-sorts the rows (`apps/web/src/TaskList.tsx:253-257`). When a row moves down by one, React's keyed reconciliation keeps the other row in place and moves the focused row's `<li>` with `insertBefore`. Moving a node that contains the focused element runs the browser's focus fixup, so `document.activeElement` becomes `<body>`.
   - **Effect:** A keyboard user who presses `Alt+↓` once can't press it again. They have to Tab back from the top of the document. The OrderMenu "Move down" path has the same problem: it focuses the `<summary>` inside the row that is about to move, then calls `move()`. Moving up by one leaves the focused row in place, so only "down" is affected. The detail panel's subtask list has the same bug.
   - **Evidence:** I confirmed the browser behaviour with a small Chromium repro. Moving a focused `<li>` with `insertBefore` leaves `activeElement === BODY`. The same scenario in jsdom keeps focus, which is why the PR's keyboard test (`Workspace.test.tsx`, "reorders by keyboard at both ends…") passes. That test checks DOM order but never checks focus.
   - **Fix:**
     - Record the moved task id, and refocus `#task-<id>` (or the row's `summary` when the move came from the menu) in a `useLayoutEffect` after the rows update. This works the same way as the existing `moveFocus` ref used for the organization reorder.
     - Do the same for subtasks: focus `Rename <title>` or the subtask options summary.
     - Add an E2E step to `dev/testenv/e2e/task-order.spec.ts` that presses `Alt+ArrowDown` on a row and asserts the same row is still focused. Playwright runs real Chromium, so it will catch this where jsdom can't.

### MINOR

1. **Task row buttons now announce as toggle buttons** (`apps/web/src/TaskList.tsx:668`)
   - **Cause:** `aria-pressed={marked.includes(row.id)}` is set on every top-level task button. The button's real action (click, Enter or Space) opens the detail pane and clears the marks. Only Ctrl/Cmd+click toggles the mark. I checked that Ctrl+Enter produces `ctrlKey: true` in Chromium; Ctrl+Space does not.
   - **Effect:** Screen readers announce "toggle button, not pressed" for every task, which doesn't match what the button does (WCAG 4.1.2).
   - **Fix:** Drop `aria-pressed`. Expose the marked state some other way, for example `aria-description` or a visually hidden "selected for move" text, until P1-T19b adds a proper selection model.

2. **Partial-move toast is not pluralised** (`apps/web/src/i18n/locales/en.json:208`)
   - **Cause:** `"Moved {count} to {name}…"` doesn't use the ICU plural form.
   - **Effect:** The toast reads "Moved 1 to Roadmap. The remaining tasks could not be moved."
   - **Fix:** Use `{count, plural, one {Moved # task} other {Moved # tasks}} to {name}…`.

3. **Quick Add in Today/Tomorrow/Next 7 Days creates an undated Inbox task** (`apps/web/src/TaskList.tsx:577`)
   - **Cause:** Quick Add now appears in smart views, which §5.7 "at the top of each view" supports. But a task added from Today gets no date unless the user types one.
   - **Effect:** The new task immediately disappears from the view after the invalidate.
   - **Fix:** Either default the draft date to the view's day, as TickTick does, or confirm with a toast such as "Added to Inbox".

4. **Quick Add errors in the Completed view use the preference-error slot** (`apps/web/src/Workspace.tsx:436`)
   - **Cause:** The Completed-view `TaskComposer` reports errors through `setPreferenceError`, and a successful create gives no feedback.
   - **Fix:** Use a dedicated notice, ideally the same `Notices` pattern used elsewhere.

5. **Draggable subtask rows contain an inline-edit input** (`apps/web/src/TaskParts.tsx:205`)
   - **Cause:** In manual mode the subtask `<div>` is `draggable`, and the inline rename input is inside it.
   - **Effect:** In some browsers, Firefox in particular, selecting text with the mouse inside an input that has a draggable ancestor starts a drag instead.
   - **Fix:** Set `draggable` only while the row is not being edited, or start drags from a dedicated handle.

6. **The sidebar drop highlight flickers** (`apps/web/src/OrganizationNav.tsx:277`)
   - **Cause:** `onDragLeave` fires whenever the pointer moves from the row `<div>` onto its child `<Button>`. The next `dragover` restores the highlight, so it flickers.
   - **Fix:** Ignore `dragleave` when `e.currentTarget.contains(e.relatedTarget)`.

7. **No explanation for disabled subtask reordering in the detail panel** (`apps/web/src/Detail.tsx`, `TaskParts`)
   - **Cause:** Subtask Move up/down is disabled whenever the parent view isn't manual, which includes every smart view. The explanatory note only appears in the list column.
   - **Fix:** Show the `order.manual` hint in the subtasks section too. Subtask order is sibling-scoped and doesn't depend on the list's sort mode, so it could also simply stay enabled.

## Spec / brief coverage check

| Requirement | Result |
| --- | --- |
| §5.1 fractional task order with drag and a keyboard/"Move up/down" alternative (WCAG 2.5.7) | Implemented. Keyboard focus is lost when moving down (IMPORTANT 1). |
| Disabled with an explanation in smart views and date/priority sort | Done in the list column. Subtasks in the detail panel have no hint (MINOR 7). |
| Optimistic update, rollback, 409 handling, no stale versions | Done. Each PATCH response replaces the row, multi-key and partial failures call `invalidate()`, and a 409 refetches. |
| Subtasks reorder among siblings only | Done. Children have a separate `useTaskOrder`, and parent and child drags are isolated by per-hook `source` refs. |
| §5.2 / prototype item 5: drag one or many tasks to a sidebar list (incl. Inbox), highlight, "Moved to X" toast, Undo to original list and position | Done. Undo restores `listId` and `sortKey` using the version from each PATCH response. |
| Invalid targets (same list, subtask alone) show no drop affordance | Done and tested. |
| Keyboard alternative: Move to list in the row menu, plus the existing detail selector | Done. |
| §5.7 `N`/`Q` focus Quick Add, guarded in editors and dialogs | Done and tested. There is no shortcuts help to update. |
| Tests: jsdom (edge keys, keyboard, drop rules, Undo, guards) and E2E (pointer reorder, drag to sidebar, N/Q) with a fixed clock | Present. None of them asserts focus after a reorder. |
| Prototype item 6 (extended menu and bulk actions) | Explicitly assigned to P1-T19b under issue #41. Acceptable per the brief. |

## What I verified

- Read `git diff origin/main...HEAD` in full, plus the surrounding `TaskList.tsx` code: `run`, `replace`, `changeParts` and the view loading.
- Read the brief, the REPORT, SPEC §5.1/§5.2/§5.7, prototype items 5–6, and the `PATCH /tasks/:id` semantics in `docs/api.md` (a cross-list move cascades to subtasks; `sortKey` is reset when omitted).
- `.review-evidence.md`: the orchestrator's `nix build .#checks.x86_64-linux.quality` passed, and the hygiene greps were clean. Per policy I did not re-run the full suite.
- `pnpm install --frozen-lockfile --offline` inside `nix develop`: OK.
- `pnpm exec vitest run src/Workspace.test.tsx -t "reorders|moves a selection|focuses Quick Add|conflicted row|tied neighbors"`: 7 passed.
- Temporary untracked jsdom test using `useTaskOrder` (deleted afterwards): focus is kept after Alt+↓ and Alt+↑. So jsdom does not reproduce the focus loss.
- Temporary Playwright/Chromium repro (deleted afterwards):
  - Moving a focused `<li>` with `insertBefore` gives `activeElement = BODY`, which confirms IMPORTANT 1.
  - Ctrl+Enter on a button yields `click.ctrlKey === true` and Ctrl+Space yields no click, which informs MINOR 1.
- Reasoned through React keyed reconciliation for `[A,B] → [B,A]`: A, the row moving down, gets the Placement, so it is the node that moves.
- No tracked files were modified (`git status` shows only the pre-existing untracked `.review-evidence.md`).

VERDICT: CHANGES_REQUESTED
