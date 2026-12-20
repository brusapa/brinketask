# Review round 2 of PR #50 by Claude Opus 5.5

## Scope

This round covers the 6 fix commits from `215297c` (the PR 50 round-1 reviews commit) to `8fce8e4`: 25 files, +820/−184. Code that did not change since round 1 was not reviewed again.

## (1) Status of earlier findings and brief items

All 15 brief items are resolved. The table maps each one to the round-1 findings it covers.

| # | Brief item (r1 source) | Status | Evidence |
|---|---|---|---|
| 1 | Bulk Complete sends `completeSubtasks` to recurring tasks (Claude I-1, Gemini B-1) | **Resolved** | `TaskActions.tsx` `completeBatch` now calls `api.complete(task.id, task.version, task.rrule ? undefined : children)`. The test `omits the subtask option for recurring tasks when the answer is true/false` checks the exact request bodies; the recurring call sends `{version:1}` only. |
| 2 | Completed history and completed rows offer Complete (Claude I-2, Gemini I-5) | **Resolved** | `openRows` (open rows, never in `completedView`) and `completedRows` drive separate "Complete" / "Complete open tasks" and "Reopen" / "Reopen completed tasks" items. Each acts only on its matching rows. Reopen's Undo is `api.complete(id, reopened.version)`. In the Completed view, Complete is never offered, so a live series cannot be advanced from its history. Tests: `limits %s to matching Search results and undoes it` and `offers Reopen for completed history and never advances a live series…`. |
| 3 | Empty Move submenu traps keyboard focus (Gemini B-2) | **Resolved** | "Move to list" is disabled when `!lists.some(canMoveToList)`. `role=menu` has `tabIndex={-1}`, focus falls back to the menu container, and arrow/Home/End handling is guarded with `buttons.length`. Esc, ArrowLeft and Tab still work. Tests: `ActionMenu.test.tsx` (empty submenu) and the Workspace Inbox-only test. |
| 4 | Parent and its own subtask selected together (Claude m-6, Gemini I-3) | **Resolved** | Delete drops rows whose parent is also selected. On "Yes", Complete drops subtasks whose one-off parent is selected. On "No", children are ordered before parents. I checked the server side: completing a subtask does not bump the parent's version. Parent undo only bumps subtasks that the parent's own completion changed (`service.ts` undo step 4), so a reversed Undo leaves the child's `versionAfter` intact. Test `handles a selected parent and child in Today for Delete/Yes/No…` asserts the exact request and Undo sequence. |
| 5 | Escape in Search closes the dialog instead of clearing the selection (Gemini I-4) | **Resolved** | `data-selection-bar` and `data-search-dialog` were added, and `searchOwnsInteraction` is used in `onEscapeKeyDown`. This works because Radix listens in the capture phase, so checking the target there is the correct approach. Test `toggles a Search row… clears selection before dismissing Search` covers Escape from a row and from the bar, then a final Escape that closes Search. |
| 6 | Sidebar context menu has no tests (Gemini I-6) | **Resolved** | `OrganizationNav.test.tsx` covers right-click, Shift+F10, the ContextMenu key, arrows, Home/End and Esc with focus return, and "New list in folder" posting with `folderId`. The REPORT row was corrected. |
| 7 | Focus drops to body when the trigger is removed (Claude m-1) | **Resolved** | In `changed()`: bulk, Search and Completed actions go to the list heading or search query; row actions use `focusAfterRowMove`. Test `returns focus to the remaining row after Delete/Move/Complete`. |
| 8 | `aria-expanded`, per-task labels, `aria-description` (Claude m-2, Gemini m-8) | **Resolved** | Row and selection-bar triggers have `aria-expanded`, the row label is `menu.rowActions` ("Task actions for {title}"), and `aria-description` was added to rows in `Search.tsx` and `Completed.tsx`. `order.marked` now reads "Selected". |
| 9 | No keyboard toggle for one row (Claude m-3) | **Resolved** | Ctrl/Cmd+Space on a title toggles it (`e.repeat` is ignored). Tested and documented in the REPORT. See new MINOR N-2. |
| 10 | Global shortcuts fire inside the open menu (Claude m-4) | **Resolved** | Printable keys stop propagating inside the menu. Test checks `n`, `q` and `/`. |
| 11 | "Next week" ignores `weekStart`; real clock in code and test (both) | **Resolved** | `(firstWeekday(weekStart) - dayOfWeek + 7) % 7 \|\| 7`, with an injected `clock` prop. The test is pinned to an instant at the US DST boundary with `weekStart: 7`. I checked the expected dates by hand: 2027-03-14 is a Sunday, so next week is 03-21. |
| 12 | "1 succeeded, 0 failed" for single-task actions (both) | **Resolved** | `menu.single` is an ICU plural/select message. The catalog test covers all 4 outcomes. |
| 13 | Add subtask focuses the wrong input from Search (Gemini m-7) | **Resolved** | The global `document.querySelector` was replaced by `Detail.focusChildInput`, scoped to `heading.closest('.detail')`. Both the desktop and Sheet variants carry the `detail` class. Tested with a background detail open. |
| 14 | Cancel buttons, menu stack, Shift+click, drag `accepts` (Gemini m-9) | **Resolved** | Cancel was added to the Pick… and bulk-complete dialogs. The menu stack is now a key path resolved against current `items` and reset when the anchor changes, with `key` made mandatory on submenus by the type. Shift+mousedown/click calls `preventDefault`. A shared `canMoveToList` is used by the menu, the drag `accepts` and the move select, and `moveTasks` skips rows already in the destination. Tests cover all of these. |
| 15 | No priority icons (Claude m-8) | **Resolved** | Colored `Flag` icons use the existing tokens. |
| Deferred | Completed-menu refetch; concurrency pool (Claude m-10) | **Recorded** | The REPORT states the sequential-request rationale and links issue #17. |

## (2) New findings in the fix commits

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**N-1. The `onInteractOutside` guard in `apps/web/src/Workspace.tsx:372-374` never fires.**
- Radix only calls it when the pointer target is outside `DialogContent`. `searchOwnsInteraction` returns `false` for anything not inside `[data-search-dialog]`, so `preventDefault` never runs.
- `ActionMenu` portals into the closest `[role=dialog]`, so menu clicks are already inside.
- **Fix:** Remove the handler, or add a comment explaining which case it is meant to cover.

**N-2. Cmd+Space is usually taken by the operating system (`apps/web/src/TaskList.tsx:412-420`).**
- On macOS, Cmd+Space opens Spotlight and Ctrl+Space switches input sources. Mac keyboard users may effectively have no single-row toggle.
- **Fix:** Also accept Shift+Space on a focused title (the brief allowed it), test it, and document it in the coverage table.

**N-3. Bulk summary counts and labels don't match the selection (`apps/web/src/TaskActions.tsx:327-332` and Reopen at `:469-479`).**
- When targets are filtered, the toast counts writes, not selected tasks:
  - children dropped on "Yes";
  - children folded into the parent's cascade on Delete;
  - rows already in the destination list on Move.
- Selecting 2 rows (parent and child) and deleting shows "1 succeeded, 0 failed."
- In the Completed view, selected entries whose live series is still open are skipped silently, while the item still reads "Reopen" (not "Reopen completed tasks").
- **Fix:** Count the folded children as successes, or word the toast in terms of tasks ("Updated N tasks"). Use the `reopenCompleted` label whenever `completedRows.length < rows.length`.

**N-4. Detail can keep retrying focus indefinitely (`apps/web/src/Detail.tsx:168-180`).**
- `focusChildInput` runs in a dependency-less `useLayoutEffect` on every render, and only clears `focusChildRef` once it succeeds.
- If the add-child input never appears for that task (for example, it is converted into a subtask while pending), later renders of that task's Detail would grab focus unexpectedly.
- **Fix:** Clear the ref when `task.id` changes or after the first mount attempt, whether or not it succeeds.

## What I verified

- Read the full diff `215297c..HEAD` for all source, test, a11y, E2E and REPORT changes. Read the round-1 reviews and the fix brief.
- Checked the server contracts the new ordering relies on (`apps/server/src/tasks/service.ts`):
  - the `complete_subtasks_not_allowed` guard;
  - which subtasks undo bumps, and the `versionAfter` check;
  - completing a subtask does not touch the parent's version;
  - reopen semantics (`docs/api.md`).
- Confirmed `ActionMenu` portals into the enclosing dialog, so `[role=menu]` sits inside `[data-search-dialog]` and the Escape guard covers it.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/ActionMenu.test.tsx src/OrganizationNav.test.tsx src/i18n/catalog.test.ts src/Workspace.test.tsx` → 4 files, **228 passed**.
- `git diff --check 215297c..HEAD` is clean. The diff contains no `file://` links, absolute home paths, `new Date(` or `Date.now(` calls.
- Following the verification policy, I did not re-run the full suite, the flake check, the a11y audit, E2E or the smoke test. `.review-evidence.md` records a passing `quality` check on head `8fce8e4`.

VERDICT: APPROVE
