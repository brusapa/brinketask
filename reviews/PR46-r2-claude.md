# Review round 2 of PR #46 by Claude Opus 5.5

## Summary

This round reviewed the five commits after the last review commit (`4799e03..65b1699`): `7616070`, `d02574e`, `3f1f2f0`, `58d6da0` and `65b1699`. Every item in the fix brief is resolved, and so is every IMPORTANT finding from both round-1 reviews. The new code is small, consistent with the existing patterns, and covered by targeted jsdom tests that pass. I found no regressions. I have two MINOR notes on edge cases in the new focus and blur handling, and neither blocks the merge.

## Status of previous findings and brief items

| # | Source | Item | Status | Evidence |
|---|---|---|---|---|
| 1 | Claude IMP-2, Gemini IMP-1, brief 1 | A child or item 404 evicted the live parent | **Resolved** | `changeParts` and its Undo callback now call `run(..., 'task')` (`apps/web/src/TaskList.tsx:727-763`). A 404 now reloads the parent with `api.get(id)` instead of evicting it. The 404 cleanup path also removes the missing child from cached `row.subtasks`, removes it from `linkedTask`, and clears `linkedId` (`TaskList.tsx:292-301`). Three new tests cover list view, a stale selected subtask, and Undo in Today after following a breadcrumb (`Workspace.test.tsx:2636-2689`). |
| 2 | Claude IMP-1, Gemini IMP-2, brief 11 | The `/reopen` endpoint is missing on this branch | **Resolved by process** | The REPORT now says "Merge PR #45 (T19a) before PR #46". The coverage row reads "Done in this PR (client); requires PR #45 (T19a) merged first". `.review-evidence.md` records the same merge order. No client workaround was added, as the brief required. |
| 3 | Gemini IMP-3, brief 2 | Escape on mobile closed the Sheet | **Resolved** | Inline editing now sets `data-inline-editing` (`TaskParts.tsx:67`). Escape now calls `preventDefault` and `stopPropagation` (`:76`, `:427`). The Sheet's Escape guard now also skips `[data-inline-editing]` and `details[open]` (`Detail.tsx:309-312`). A mobile `matchMedia` test checks that Escape cancels the rename and closes the menu while the Sheet stays open. It also checks that a plain Escape still closes the Sheet (`Workspace.test.tsx:2704-2737`). |
| 4 | Gemini IMP-4a, brief 3 | Focus was lost on delete; the menu didn't close on blur | **Resolved** | `focusAfterDelete` moves focus to the next item, else the previous item, else the add input (`TaskParts.tsx:115-123`). It runs from the layout effect once `busy` clears. `onBlur` closes the `<details>` menu (`:419-421`). Parametrized tests cover deleting the middle, last and only item, for both subtasks and checklist items (`Workspace.test.tsx:2739-2786`). |
| 5 | Claude MIN-1, Gemini IMP-4c, brief 4 | Drag handle was a 16 px target | **Resolved** | The handle is now `inline-grid size-6 shrink-0 place-items-center` and the icon has `aria-hidden="true"` (`TaskParts.tsx:391-401`). The browser audit now also measures `[draggable=true]` elements (`scripts/accessibility.mjs:66`). |
| 6 | Gemini IMP-4b, brief 5 | The a11y audit fixture had no subtasks or checklist items | **Resolved** | The fixture now has a dated High-priority child with a reminder and two checklist items, one checked (`audit-fixture.test-data.ts:48-101`). Both `accessibility.test.tsx` and `accessibility.mjs` now audit the open options menu and the child view with its parent breadcrumb. The jsdom audit adds a "mobile detail" case in both themes. |
| 7 | Claude MIN-2, brief 6 | Checklist Undo reused a stale `sortKey` | **Resolved** | Undo now reads the current task and leaves out `sortKey` if another item already uses it (`TaskParts.tsx:463-475`). The server then appends the item: `input.sortKey ?? nextChecklistSortKey` in `service.ts:2890`. The test asserts that the POST body has no `sortKey` and sends the fresh `taskVersion` (`Workspace.test.tsx:2788-2818`). |
| 8 | Claude MIN-3, brief 7 | The client's 55 s undo window was a hidden constant | **Resolved** | `UNDO_WINDOW_SECONDS` now lives in `packages/core/src/task-schemas.ts:381`. The server re-exports it (`clock.ts:1,6`), and the existing server test still asserts 60. The client uses `UNDO_WINDOW_SECONDS - 5` with a comment (`TaskParts.tsx:205-206`). |
| 9 | Gemini MIN-2, brief 8 | `createId` kept the ID after a 4xx | **Resolved** | `isDefinitiveCreateFailure` is now shared between `TaskList` and `TaskParts` (`api/tasks.ts:47-51`, `TaskParts.tsx:165-174`). The test covers 409 (new ID on retry) and 408/500 (same ID on retry) (`Workspace.test.tsx:2820-2840`). |
| 10 | Gemini MIN-3, brief 9 | `<time dateTime>` had no time for timed subtasks | **Resolved** | It now uses `dueAt`, else `dueDate + 'T' + dueTime`, else `dueDate` (`TaskParts.tsx:252-257`). The browser audit asserts `2027-02-09T09:30:00`. |
| 11 | Gemini MIN-1, brief 10 | Screenshots were stale | **Resolved** | I inspected `task-parts-light.png`. It shows the date pill as `09/02/2027, 09:30` and the High-priority checkbox with a red border. The screenshots are now produced from the audit run when `PARTS_SCREENSHOTS` is set. |
| 12 | Claude MIN-4 | The checklist menu doesn't use `DropdownMenu` | **Not addressed (acceptable)** | This was not in the brief. Keyboard, Escape and blur behaviour now work correctly. It is fine to defer this to P1-T19b. |
| 13 | Gemini MIN-4 | `linkedId` stays set after the panel is closed | **Partially addressed (acceptable)** | `linkedId` is now cleared on a 404, but not when the panel is closed. This was not in the brief and only costs an extra GET, so it's not a correctness issue. |

## New findings (delta since `4799e03`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Closing the menu on blur can drop pointer clicks when `relatedTarget` is null**: `apps/web/src/TaskParts.tsx:419-421`.
   - **Problem:** Safari, and Firefox on macOS, don't focus buttons when they are clicked. If focus is already inside the open menu (for example, the user reached the summary with the keyboard) and they then click "Move up" or "Delete" with the mouse, `focusout` fires with `relatedTarget === null`. The menu closes on mousedown and the click never reaches the button.
   - **Context:** This copies the existing pattern in `OrganizationNav.tsx:312`, so it isn't unique to this PR. The CI audits use Chromium and won't catch it.
   - **Fix:** Close only when focus really moves elsewhere: `if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;`. Pointer dismissal is already handled by the document `pointerdown` listener at `:125-131`.

2. **A pending focus restore can fire on an unrelated update**: `apps/web/src/TaskParts.tsx:115-123`, `:276-277`, `:458-459`.
   - **Problem:** `focusAfterDelete` arms `restorePartFocus` before calling `change()`. `run()` returns without doing anything while `refreshing` is true, and the `busy` prop doesn't include `refreshing` (`TaskList.tsx:766`). So a Delete click during a view refresh does nothing, but the restore stays armed. On the next `task` change while not busy, focus jumps to some item's checkbox.
   - **Fix:** Arm the restore only when the action actually starts. For example, have `change`/`run` report whether it started, or clear `restorePartFocus` when `run` bails out. Another option is to disable the part controls while `refreshing`.

## What I verified

- **Delta reviewed:** read `git log` and `git diff 4799e03..HEAD` for all 14 changed files. That covers `TaskList.tsx` (`run`, `changeParts`, create retries), `TaskParts.tsx`, `Detail.tsx`, `api/tasks.ts`, the core/server constant move, the a11y script, jsdom audit and fixture, the new Workspace tests, and the REPORT.
- **Missing-item handling:** traced `run()` with `refreshMissing: 'task'`. A child or item 404 now leads to `replace(api.get(parent))` and a "no longer available" notice. It no longer removes the parent from the list or deselects it.
- **Checklist Undo on the server:** POST without `sortKey` appends the item (`service.ts:2890`).
- **Undo constant:** the server still uses the shared constant in `isWithinUndoWindow`, and its test still asserts 60.
- **Targeted tests:** `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx` passed: 1 file, 149 tests.
- **Screenshot:** looked at the regenerated light screenshot and found it matches the current component.
- **Hygiene:** `git diff --check 4799e03..HEAD` is clean. Grepping the added lines for `file://`, home paths, private IPs and emails found nothing.
- **Not run, per the verification policy:** the full suite, `nix flake check`, smoke, e2e and the test pod. `.review-evidence.md` records a quality check PASS at `65b1699` and the merge order PR #45 → PR #46.

VERDICT: APPROVE
