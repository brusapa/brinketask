# Review round 2 of PR #50 by Gemini

## Summary

Reviewed the 6 round-1 fix commits since `215297c` (`19eaff2`, `0c74ad2`, `a70f0aa`, `7ad449d`, `21cef2e`, `8fce8e4`; 25 files, `+820/-184`) against all round-1 review findings (`reviews/PR50-r1-claude.md`, `reviews/PR50-r1-gemini.md`) and the 15 fix-brief items. Every accepted finding and brief item is resolved with matching unit/integration tests, both deferred follow-ups are recorded in the report and issue #17, and no regressions were introduced.

## Round-1 findings & brief items verification

1. **Bulk Complete omits `completeSubtasks` for recurring tasks (Claude I-1, Gemini B-1, Brief #1) — Resolved.**
   - `apps/web/src/TaskActions.tsx:157` calls `api.complete(task.id, task.version, task.rrule ? undefined : children)`.
   - Verified by `apps/web/src/Workspace.test.tsx:3477-3494` for both `Yes` (`true`) and `No` (`false`) on a mixed selection of a one-off parent with an open subtask and a daily recurring task.

2. **Completed history and mixed open/completed selections (Claude I-2, Gemini I-5, Brief #2) — Resolved.**
   - `apps/web/src/TaskActions.tsx:76-77` and `256-285` partition `openRows` (`task.status === 'open' && !completedView`) and `completedRows` (`task.status === 'completed'`). Completed view never shows `Complete` (including for live recurring entries); all-completed bulk selections show `Reopen` (`api.reopen`, with Undo calling `api.complete(task.id, reopened.version)`); mixed Search selections show `Complete open tasks` and `Reopen completed tasks` scoped to their matching rows.
   - Verified by `apps/web/src/Workspace.test.tsx:3558-3645`.

3. **All-disabled submenu (`Move to list` for Inbox-only user) and empty-menu keyboard safety (Gemini B-2, Brief #3) — Resolved.**
   - `apps/web/src/TaskActions.tsx:197-205` disables `Move to list` whenever no destination satisfies `canMoveToList` (`apps/web/src/task-order.ts:3-8`).
   - `apps/web/src/ActionMenu.tsx:52, 72, 88` adds `tabIndex={-1}` to `role="menu"`, falls back to focusing the menu container when there are no enabled buttons, guards arrow/`Home`/`End` math with `buttons.length`, and keeps `ArrowLeft`, `Escape`, and `Tab` functional.
   - Verified by `apps/web/src/ActionMenu.test.tsx:5-45` and `apps/web/src/Workspace.test.tsx:3647-3661`.

4. **Parent + subtask selected together in bulk Delete and bulk Complete (Claude M-6, Gemini I-3, Brief #4) — Resolved.**
   - `apps/web/src/TaskActions.tsx:296` filters bulk Delete targets to `!task.parentId || !selectedIds.has(task.parentId)`.
   - `apps/web/src/TaskActions.tsx:148-156` drops open subtasks whose non-recurring parent is cascading (`children === true`) and otherwise orders subtasks before parents so parents snapshot post-complete subtask versions and reversed batch Undo restores parents before subtasks.
   - Verified for `Delete`, `Yes`, and `No` with exact request and reverse-Undo assertions in `apps/web/src/Workspace.test.tsx:3496-3539`.

5. **`Escape` clearing multi-selection inside the Search dialog must not close the dialog (Gemini I-4, Brief #5) — Resolved.**
   - `apps/web/src/TaskList.tsx:385-390, 421-422, 472-476` adds `data-selection-bar` and calls `clearSelection(e)` (`preventDefault` + `stopPropagation`, moving focus to `#search-query` / `#list-heading` when invoked from the bar).
   - `apps/web/src/Workspace.tsx:27-35, 359, 369-374` tags the Search dialog with `data-search-dialog` and uses `searchOwnsInteraction()` in both `onEscapeKeyDown` and `onInteractOutside` so `Escape` from a row or the selection bar clears selection while leaving Search open.
   - Verified by `apps/web/src/Workspace.test.tsx:3663-3681`.

6. **Sidebar list/folder context menu tests and report coverage accuracy (Gemini I-6, Brief #6) — Resolved.**
   - `apps/web/src/OrganizationNav.test.tsx:372-428` covers right-click, `Shift+F10`, `ContextMenu`, `ArrowDown`/`End`/`Home`/`ArrowUp`/`Escape` navigation for both a list (`Reading`) and a folder (`Projects`), plus `"New list in folder"` opening the Create list dialog pre-bound to the folder and sending `folderId` in `POST /api/v1/lists`.
   - `tasks/P1-T19b-context-menu-multiselect.REPORT.md:49` reflects the actual tests.

7. **Focus restoration after actions that remove the trigger (Claude M-1, Brief #7) — Resolved.**
   - `apps/web/src/TaskList.tsx:391-393, 487-495, 982-990` reuses `focusAfterRowMove` for single-row actions in list/smart views and moves focus to `listFocusTarget()` (`#search-query` or `#list-heading`, with `id="list-heading"` added to `apps/web/src/Completed.tsx:95`) for bulk, Search, Completed, and Clear selection actions.
   - Verified by `apps/web/src/Workspace.test.tsx:3316` and `3704-3733`.

8. **Trigger `aria-expanded`, task-specific `aria-label`, and `aria-description` on marked rows (Claude M-2, Gemini M-8, Brief #8) — Resolved.**
   - `apps/web/src/TaskList.tsx:456-457, 481` adds `aria-label="Task actions for {title}"` (`menu.rowActions`) and `aria-expanded` on row `…` and `Selection actions` buttons.
   - `apps/web/src/Search.tsx:187` and `apps/web/src/Completed.tsx:119` add `aria-description` for marked rows (`order.marked` updated to `"Selected"` in `apps/web/src/i18n/locales/en.json:209`).
   - E2E and accessibility button locators were updated cleanly across `dev/testenv/e2e/*.spec.ts` and `apps/web/scripts/accessibility.mjs` (`21cef2e`) to anchor task title buttons (`^...` / `exact: true`) against `"Task actions for ..."`.

9. **Keyboard toggle of a single row's selection (Claude M-3, Brief #9) — Resolved.**
   - `apps/web/src/TaskList.tsx:412-420` binds `Ctrl+Space` and `Cmd+Space` (non-repeating) on `[data-task-title]` to `toggleMarked(task.id)`.
   - Verified for both modifiers in `apps/web/src/Workspace.test.tsx:3663-3672` and documented in `tasks/P1-T19b-context-menu-multiselect.REPORT.md:56`.

10. **Printable keys inside open menu do not trigger global shortcuts (Claude M-4, Brief #10) — Resolved.**
    - `apps/web/src/ActionMenu.tsx:96-99` stops propagation when `e.key.length === 1`.
    - Verified for `n`, `q`, and `/` in `apps/web/src/Workspace.test.tsx:3654-3658`.

11. **`Next week` honors `profile.weekStart` with an injected clock (Claude M-5/M-9, Gemini M-9, Brief #11) — Resolved.**
    - Extracted shared `firstWeekday` helper in `apps/web/src/view-format.ts:4-7` (used by `apps/web/src/CalendarField.tsx:35` and `apps/web/src/TaskActions.tsx:161-163`), added `clock = Temporal.Now.instant` to `TaskActions`, and pinned it in `apps/web/src/Workspace.test.tsx:3324-3359` (`2027-03-15T02:00:00Z`, `America/New_York`, `weekStart: 7`).

12. **Single-task notice uses ICU plural/select instead of `"1 succeeded, 0 failed."` (Claude M-7, Gemini M-9, Brief #12) — Resolved.**
    - `apps/web/src/i18n/locales/en.json:368` adds `menu.single` with ICU `plural` and `select`; `apps/web/src/TaskActions.tsx:82-87` selects `menu.single` when `rows.length === 1`.
    - Verified by `apps/web/src/i18n/catalog.test.ts:162-174` and `apps/web/src/Workspace.test.tsx:3394`.

13. **`Add subtask` focus scoped to the current Detail container (Gemini M-7, Brief #13) — Resolved.**
    - Replaced the document-wide query in `TaskList.tsx` with `focusChildInput()` inside `apps/web/src/Detail.tsx:168-180, 340-341` scoped to `heading.current?.closest('.detail')`.
    - Verified with a background workspace Detail open behind the Search dialog in `apps/web/src/Workspace.test.tsx:3683-3689`.

14. **Dialog Cancel buttons, key-based `ActionMenu` navigation, `Shift+click` `preventDefault`, and aligned multi-drag `accepts` (Gemini M-9, Brief #14) — Resolved.**
    - `apps/web/src/TaskActions.tsx:337-339` adds an explicit `Cancel` button to both the `Pick…` date dialog and the bulk `Complete` dialog (verified at `apps/web/src/Workspace.test.tsx:3407-3410, 3691-3702`).
    - `apps/web/src/ActionMenu.tsx:12, 27-40, 84, 118` keys submenus by `key`, resolves the stack from current `items`, and resets on `anchor` change (verified in `apps/web/src/ActionMenu.test.tsx:33-41`).
    - `apps/web/src/TaskList.tsx:425-433` calls `e.preventDefault()` on `Shift+mousedown` and modifier-clicks (verified at `apps/web/src/Workspace.test.tsx:3295-3296`).
    - `apps/web/src/task-order.ts:3-8`, `apps/web/src/TaskList.tsx:512-513, 834, 937`, and `apps/web/src/TaskActions.tsx:197-205` share `canMoveToList` and skip tasks already in the destination list (verified at `apps/web/src/Workspace.test.tsx:3735-3752`).

15. **Colored priority icons in the menu (Claude M-8, Brief #15) — Resolved.**
    - `apps/web/src/TaskActions.tsx:178-192` renders `Flag` (`aria-hidden="true"`, `size={16}`) with the existing priority color tokens (`text-muted-foreground`, `text-primary`, `text-amber-600`, `text-destructive`) matching `apps/web/src/TaskParts.tsx:222-228`.

16. **Deferred items (Gemini M-9 Completed-view menu-open refetch; Claude M-10 bounded-concurrency pool) — Recorded.**
    - Both follow-ups are documented in `tasks/P1-T19b-context-menu-multiselect.REPORT.md:8-10` with the sequential rationale and link to the issue #17 comment.

## New findings (changes since round 1)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None.

## What I verified

- Inspected `git status --short`, `git log --oneline 215297c..HEAD`, `git diff --stat 215297c..HEAD`, and read the full round-2 diff across all 25 changed files (`ActionMenu.tsx`, `ActionMenu.test.tsx`, `TaskActions.tsx`, `TaskList.tsx`, `Detail.tsx`, `Workspace.tsx`, `Completed.tsx`, `Search.tsx`, `CalendarField.tsx`, `task-order.ts`, `view-format.ts`, `en.json`, `catalog.test.ts`, `OrganizationNav.test.tsx`, `Workspace.test.tsx`, `accessibility.mjs`, all 8 updated `dev/testenv/e2e/*.spec.ts` files, and `tasks/P1-T19b-context-menu-multiselect.REPORT.md`).
- Cross-checked bulk completion, subtask ordering, and reverse-Undo snapshot semantics against `apps/server/src/tasks/service.ts:2340-2500, 3180-3320`, `nextWeek` arithmetic against `packages/core/src/quick-add/lang-en.ts:154-162`, and priority color tokens against `apps/web/src/TaskParts.tsx:220-230`.
- Audited all `getByRole('button', ...)` locators across `dev/testenv/e2e/*.spec.ts` to confirm no strict-mode conflicts remain with the new `"Task actions for {title}"` label.
- Targeted unit tests:
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/ActionMenu.test.tsx src/OrganizationNav.test.tsx src/i18n/catalog.test.ts` — **3 files, 25 passed**.
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "injected instant|versioned task endpoint|calendar and subtask|task context menu|omits the subtask option|parent and child in Today|matching Search results|completed history|global shortcuts inside the task menu|clears selection before dismissing Search|Add subtask inside Search|bulk completion prompt|returns focus to the remaining row|outside the drop destination|ranges across visible rows"` — **31 passed** (172 skipped).
- Hygiene checks:
  - `git diff --check 215297c..HEAD` — exited `0` (clean).
  - `git diff 215297c..HEAD -- apps/web/ dev/ tasks/ | grep -nE "file://|/home/|10\.80\.|new Date\(|Date\.now\(" || true` — no matches.
- Reviewed `.review-evidence.md` recording passing `nix build .#checks.x86_64-linux.quality`, full unit/integration tests, `audit:a11y`, and Playwright runs on `8fce8e4`.

VERDICT: APPROVE
