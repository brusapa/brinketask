# Review of PR #50 by Claude Opus 5.5

## Summary

PR #50 adds a task action menu (`ActionMenu` / `TaskActions`). It opens on right click, from the per-row `…` button, and with `Shift+F10` or the ContextMenu key, in project lists, smart lists, tag views, search results and Completed history. It also adds the same right-click and Shift+F10 entry points to the existing list and folder options in the sidebar, plus a "New list in folder" action. Multi-select supports Ctrl/Cmd+click, Shift+click ranges, Esc and Ctrl/Cmd+A. A selection bar runs bulk actions one task at a time, shows one summary toast with a batch Undo, and keeps going past 409 conflicts.

Most of the work is sound:
- The Date, Priority, Move, Tags, Delete and Undo paths send versioned writes, and Undo uses the version each write returned.
- Duplicate uses a client-generated UUIDv7 and reuses `POST /tasks/:id/duplicate`. Reopen reuses `POST /tasks/:id/reopen`. Copy link targets the existing `/tasks/:id` route.
- The menu keyboard pattern (arrows, Home/End, Enter, Esc, ArrowLeft/Right for submenus, Tab) works and focus goes back to the trigger.
- Viewport clamping is in place. Every new string is in the catalog.
- The jsdom tests, a11y audit and E2E cover the requested flows.

One real bug blocks approval. Bulk Complete sends `completeSubtasks` to recurring tasks, and the server rejects that with a 400. I reproduced it. A second problem is that Complete is offered for already completed tasks in the Completed history, where it always fails. There are also several minor a11y and UX issues.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Bulk Complete fails for every recurring task when the selection also contains a one-off parent with open subtasks.** `apps/web/src/TaskActions.tsx:125-130` and `:226-231`
   - **Cause:** If any selected non-recurring task has open subtasks, the code shows the Yes/No dialog and then calls `completeBatch(value)`. That sends `completeSubtasks: true/false` to *every* selected task. For a task with `rrule`, the server returns `400 complete_subtasks_not_allowed` for either value (`apps/server/src/tasks/service.ts:2357-2359`, documented in `docs/api.md` for `/complete`).
   - **Reproduction:** I added a throwaway untracked copy of `Workspace.test.tsx` with one extra case: a one-off parent with an open child plus a daily recurring task, then Ctrl+A → Selection actions → Complete → No. The second request was `POST …/complete {"version":1,"completeSubtasks":false}` for the recurring task, which the real server rejects. The user sees "1 succeeded, 1 failed." with no explanation.
   - **Fix:** In `completeBatch`, pass `children` only when `!task.rrule`, for example `api.complete(task.id, task.version, task.rrule ? undefined : children)`. Add a jsdom test for a mixed recurring/non-recurring bulk completion.

2. **In Completed history, bulk Complete always fails, and the single-row Complete completes the live recurring series.** `apps/web/src/TaskActions.tsx:216-232` and `apps/web/src/TaskList.tsx:679-697`
   - **Cause:** This PR adds selection and the selection bar to Completed history, but the bulk menu label is always `report.complete`. Every completed non-recurring row then returns `409 already_completed`, so the result is "0 succeeded, N failed."
   - **Single-row case:** For a recurring history entry, `api.get` returns the open series, so the menu shows "Complete". Choosing it completes the *current* occurrence and advances the series. That is surprising from a history row.
   - **Fix:**
     - In bulk mode, offer Reopen when every row is completed, or disable Complete when any row is not `open`.
     - In the Completed view, hide or disable Complete for recurring entries (the server can reopen only one-off or series-ended tasks).
     - Cover both cases with a test.

### MINOR

1. **Focus is lost after actions that remove the trigger.** `apps/web/src/ActionMenu.tsx:100-103` and `apps/web/src/TaskList.tsx:955-960`
   - Bulk actions call `setMarked([])`, which unmounts the selection bar button the menu was anchored to.
   - Delete, Complete and Move from a row menu remove that row.
   - In both cases focus falls back to `<body>`.
   - **Fix:** After `changed()`, reuse `focusAfterRowMove`, or focus the list heading, the way the existing move flow does.

2. **The menu triggers have no `aria-expanded`.** `apps/web/src/TaskList.tsx:430-443` and `:458-464`
   - The `…` and "Selection actions" buttons set `aria-haspopup="menu"` but never set `aria-expanded`, which the WAI-ARIA menu button pattern expects.
   - **Fix:** Set `aria-expanded={menu?.anchor.trigger === el}`, or derive it from the menu state.

3. **You can't toggle a single row's selection from the keyboard.** `apps/web/src/TaskList.tsx:388-427`
   - Only Ctrl/Cmd+A and Esc work from the keyboard. Adding or removing one row depends on a modifier-click, and nothing tests a keyboard-generated Ctrl+Enter click.
   - **Fix:** Add an explicit key binding in `onKeyDownCapture`, for example Ctrl/Cmd+Space or Shift+Space on a row, and test it.

4. **Global shortcuts fire while the menu is open.** `apps/web/src/ActionMenu.tsx:64-85` and `apps/web/src/Workspace.tsx:130-157`
   - Pressing `n`, `q` or `/` inside the menu bubbles up to the global shortcut handler, which moves focus to Quick Add or opens search. The menu stays open with focus somewhere else.
   - **Fix:** Stop propagation of printable keys in the menu (or use them for type-ahead), or close the menu on `focusout`.

5. **"Next week" ignores `profile.weekStart`.** `apps/web/src/TaskActions.tsx:141-143`
   - `today.add({ days: 8 - today.dayOfWeek })` always lands on Monday.
   - **Fix:** Compute `((profile.weekStart - today.dayOfWeek + 7) % 7) || 7` days ahead.

6. **Selecting a parent and its subtask together produces false failures.** `apps/web/src/TaskActions.tsx:66-93`
   - Bulk Complete with "Yes", or bulk Delete, of a parent plus its child processes the child after the parent has already changed it. The child returns a 409 or 404, so the toast reports failures, possibly with the version-conflict text.
   - **Fix:** Drop rows whose `parentId` is also selected before running, or count those results as successes.

7. **The summary toast reads oddly for single-task actions.** `apps/web/src/i18n/locales/en.json` (`menu.summary`)
   - A one-row priority change shows "1 succeeded, 0 failed."
   - **Fix:** Use an ICU `select`/`plural`, or a separate message when `failed === 0` (for example "Updated {count, plural, one {# task} other {# tasks}}").

8. **Priority items have no visual cue.** `apps/web/src/TaskActions.tsx:146-152`
   - The approved prototype (item 6) has four colored priority icons; this PR shows text only.
   - **Fix:** Reuse the existing priority color tokens and icon from `TaskParts`/`Detail`.

9. **The date logic is tied to the real clock.** `apps/web/src/TaskActions.tsx:133` and `apps/web/src/Workspace.test.tsx` (the quick-date `it.each`)
   - Both the code and the test call `Temporal.Now`, so the test can flake at midnight. `docs/CONVENTIONS.md` §6 asks for injected fixed clocks, as `QuickAdd`'s `clock` prop already does.
   - **Fix:** Add a `clock` prop and pin it in the test.

10. **The brief's "bounded concurrency" is implemented as strictly sequential requests.** `apps/web/src/TaskActions.tsx:15-29`
    - That is a valid bound and is justified for parent/child ordering, and the REPORT says so.
    - Large selections will be slow. Consider a small pool for rows that have no parent/child relationship, or leave it and record the decision.

## Spec / brief coverage check

| Item | Result |
| --- | --- |
| Context menu: right click, `…` button (hover/focus, always visible on touch), Shift+F10 and ContextMenu key | OK |
| Quick dates (Today, Tomorrow, Next week, No date, Pick… using the existing CalendarField) | OK; weekStart issue (MINOR 5) |
| Priority (4), Move to (submenu, disabled for subtasks), Tags (checkbox items, add/remove in bulk) | OK |
| Add subtask, Duplicate (reuses endpoint, client ID), Copy link (existing `/tasks/:id`), Complete/Reopen (reuses endpoint), Delete (red, Undo) | OK; Completed-view issue (IMPORTANT 2) |
| Menu keyboard: arrows, Home/End, Enter, Esc, focus return, clamping; works in smart lists, search and tag view | OK; MINOR 1, 2, 4 |
| List/folder right click and Shift+F10 open the existing options with arrow and Home/End navigation, plus "New list in folder" | OK |
| Multi-select gestures, Esc, Ctrl/Cmd+A, selection bar with count | OK; MINOR 3 |
| Bulk Complete / Date / Priority / Move / Tags / Delete | Complete is broken for mixed recurring selections (IMPORTANT 1) |
| One summary toast, batch Undo in reverse order, partial failure with 409 kept | OK (tested with a mid-batch conflict) |
| Dragging a multi-selection onto the sidebar (T18 reuse) | OK; partial-failure handling improved, Undo only offered when something moved |
| Tests: jsdom keyboard, each action, selection, conflict + Undo; a11y with menu open; E2E for menu and bulk move/complete/delete + Undo | Present |
| REPORT with coverage table and light/dark screenshots | Present |

## What I verified

- `git diff origin/main...HEAD` (18 files, +996/−59): read every source and test change in full, including `ActionMenu.tsx`, `TaskActions.tsx`, `TaskList.tsx`, `Search.tsx`, `Completed.tsx`, `OrganizationNav.tsx`, `CalendarField.tsx`, `Workspace.tsx`, the catalog, the a11y script and the E2E spec.
- Checked the server contracts the client relies on:
  - `apps/server/src/tasks/service.ts:2351-2362`: `complete_subtasks_not_allowed` and `already_completed`.
  - `docs/api.md` for `/complete`, `/reopen`, `/undo` (60 s, version check) and `/duplicate`.
  - `completeSubtasks` is `z.boolean().optional()` in `packages/core/src/task-schemas.ts:367`, so an explicit `false` reaches the server.
- `nix develop -c pnpm exec vitest run src/Workspace.test.tsx -t "task menu|around a conflict|versioned task endpoint|deep link|task context menu"` → **16 passed**.
- Reproduced IMPORTANT 1 with a temporary untracked copy of `Workspace.test.tsx` plus one case (mixed bulk complete, answer "No"). The recorded request was `POST /api/v1/tasks/<recurring-id>/complete {"completeSubtasks":false,"version":1}`. I deleted the temporary file afterwards; `git status` shows only the pre-existing untracked `.review-evidence.md`.
- The full suite, `nix flake check`, the a11y audit and E2E were not re-run, per the verification policy. `.review-evidence.md` records a passing `quality` check on this head.

VERDICT: CHANGES_REQUESTED
