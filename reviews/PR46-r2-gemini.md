# Review round 2 of PR #46 by Gemini

## Summary

Round 2 covers the five fix commits since the round 1 review commits (`4799e03..65b1699`: `7616070`, `d02574e`, `3f1f2f0`, `58d6da0`, `65b1699`). All **BLOCKING** / **IMPORTANT** findings from both round 1 reviews and all 11 items from the round 1 fix brief are resolved with focused implementation changes, targeted regression tests, updated accessibility audits, regenerated screenshots, and explicit merge-order documentation (`PR #45 (T19a)` before `PR #46`). No regressions or new issues were found in the delta.

## Resolution of Previous Findings and Fix Brief Items

### Round 1 Fix Brief Items (1–11)

1. **`changeParts` `refreshMissing: 'task'` (including Undo) and pruning cached `row.subtasks` / `linkedTask` + tests** — **Resolved**
   - `apps/web/src/TaskList.tsx:726-763` passes `'task'` as `refreshMissing` to `run()` in both `changeParts` (`line 762`) and its `undo` callback (`line 756`), so a `404` on a child or checklist item refreshes the parent via `api.get(id)` instead of evicting it.
   - `apps/web/src/TaskList.tsx:294-300` adds `pruneChild`, removing a genuinely missing child from cached `row.subtasks` and `linkedTask` (and clearing `linkedId.current` when it matches `id`).
   - Covered by three jsdom regression tests in `apps/web/src/Workspace.test.tsx:2636-2690` (live parent preserved on child mutation 404, missing selected subtask pruned from cached list parent, and breadcrumb parent kept open in Today when Undo hits a deleted child).
2. **Mobile `Sheet` `Escape` guard for inline rename and open checklist `<details>` + mobile test** — **Resolved**
   - `apps/web/src/TaskParts.tsx:67,76,427` marks active inline rename inputs with `data-inline-editing={editing || undefined}` and calls `e.preventDefault()` alongside `e.stopPropagation()` on `Escape` in both `InlineText` and checklist `<details>`.
   - `apps/web/src/Detail.tsx:309-313` extends `SheetContent`'s `onEscapeKeyDown` guard to `event.target.closest('[data-calendar-open],[data-inline-editing],details[open]')`.
   - Covered by mobile-viewport test `apps/web/src/Workspace.test.tsx:2706-2738` (testing subtask rename, checklist rename, open checklist menu, blur dismissal, and Escape closing the sheet from the non-editing Add input) and mobile Playwright audit `apps/web/scripts/accessibility.mjs:128-135`.
3. **Focus management after deleting subtask/checklist item + close checklist `<details>` on blur** — **Resolved**
   - `apps/web/src/TaskParts.tsx:108-123,277,459` records `focusAfterDelete(e.currentTarget, index)` and restores focus in `useLayoutEffect` once `!busy` to `remaining[index] ?? remaining[index - 1] ?? section.querySelector(':scope > input')` (next item's checkbox, else previous, else the section's direct Add input).
   - `apps/web/src/TaskParts.tsx:419-421` closes checklist `<details>` on `onBlur` when `!e.currentTarget.contains(e.relatedTarget)` (matching `OrganizationNav.tsx:312-314`).
   - Covered by parameterized delete-focus tests for both subtasks and checklist items (`apps/web/src/Workspace.test.tsx:2740-2785`) and blur check (`apps/web/src/Workspace.test.tsx:2731-2734`).
4. **Drag handle `>= 24×24 px` target + `aria-hidden="true"` on `GripVertical`** — **Resolved**
   - `apps/web/src/TaskParts.tsx:391,401` sets `inline-grid size-6 shrink-0 cursor-grab place-items-center` and `aria-hidden="true"` on `<GripVertical size={16} />`.
   - `apps/web/scripts/accessibility.mjs:66` adds `[draggable=true]` to the 24 px target-size check in both viewports and themes.
5. **Accessibility audit fixtures and coverage for `TaskParts` (open menu, subtask breadcrumb, both themes & viewports)** — **Resolved**
   - `apps/web/src/audit-fixture.test-data.ts:48-101,182` adds a timed, high-priority subtask with 1 reminder (`Review outline`) and two checklist items (`Send notes` checked, `Proofread` unchecked) to `Review draft`.
   - `apps/web/src/accessibility.test.tsx:40,49-54,111-119` adds `mobile detail` alongside `detail` and audits the open checklist options menu and navigated subtask with breadcrumb in both light and dark themes.
   - `apps/web/scripts/accessibility.mjs:117-139` audits `Checklist options` (open `<details>`) and `Subtask with parent breadcrumb` across 1280/390 viewports and light/dark themes, also checking `Escape` focus restoration and the `<time datetime>` attribute.
6. **Checklist delete Undo avoids stale `sortKey` collision + test** — **Resolved**
   - `apps/web/src/TaskParts.tsx:465-476` fetches `const fresh = await api.get(task.id)` on Undo, checks `fresh.checklist.some((row) => row.sortKey === item.sortKey)`, and omits `sortKey` when occupied (so the server appends cleanly via `nextChecklistSortKey`) while preserving `item.sortKey` when unoccupied.
   - Covered by `apps/web/src/Workspace.test.tsx:2787-2816` (omits `sortKey` and sends latest `taskVersion: 3` on collision), alongside existing `apps/web/src/Workspace.test.tsx:2540-2550` (keeps `sortKey` when unoccupied).
7. **Link 55 s client undo window with server's 60 s `UNDO_WINDOW_SECONDS`** — **Resolved**
   - `UNDO_WINDOW_SECONDS = 60` is exported from `packages/core/src/task-schemas.ts:382` and `packages/core/src/index.ts:157`, imported/re-exported by `apps/server/src/tasks/clock.ts:1,6,52`, and imported by `apps/web/src/TaskParts.tsx:5,205-206` as `(UNDO_WINDOW_SECONDS - 5) * 1000` (computed before `api.complete` resolves, which is slightly more conservative against network latency).
8. **`createId` in `TaskParts` clears cached create ID on 4xx except 408 + test** — **Resolved**
   - `apps/web/src/api/tasks.ts:47-51` extracts `isDefinitiveCreateFailure(error)`, used by both `apps/web/src/TaskList.tsx:322` and `apps/web/src/TaskParts.tsx:165-173`.
   - Covered by `apps/web/src/Workspace.test.tsx:2818-2840` testing new ID on `409` and preserved ID on `408` and `500` for both subtasks and checklist items.
9. **Subtask `<time dateTime>` uses `dueAt`, else `dueDate + 'T' + dueTime`, else `dueDate`** — **Resolved**
   - `apps/web/src/TaskParts.tsx:252-257` matches `apps/web/src/TaskList.tsx:603-606`.
   - Asserted in `apps/web/scripts/accessibility.mjs:120` (`datetime="2027-02-09T09:30:00"`).
10. **Regenerate `design/shots/impl/task-parts-{light,dark}.png` from final build** — **Resolved**
    - Both PNGs were regenerated in `58d6da0` (wired via `PARTS_SCREENSHOTS` in `apps/web/scripts/accessibility.mjs:121-127`). Visual inspection confirms formatted date/time (`09/02/2027, 09:30`), destructive-bordered High-priority checkbox, `High` and `1 reminder` pills, centered drag handles, and both checklist items in light and dark themes.
11. **Update REPORT coverage table and state merge order (`PR #45 (T19a)` before `PR #46`)** — **Resolved**
    - `tasks/P1-T17-subtasks-checklist-ui.REPORT.md:5` explicitly states `Merge PR #45 (T19a) before PR #46`, and line 38 sets the reopen-after-reload row status to `Done in this PR (client); requires PR #45 (T19a) merged first`. No client-side workaround was added.

### Previous Round 1 Findings Cross-Check

- **Claude IMPORTANT 1 / Gemini IMPORTANT 2 (missing `/reopen` endpoint):** Resolved by explicit merge-order gate and updated REPORT coverage row (Brief item 11; `tasks/P1-T17-subtasks-checklist-ui.REPORT.md:5,38`).
- **Claude IMPORTANT 2 / Gemini IMPORTANT 1 (`changeParts` 404 evicting parent + pruning cached subtasks):** Resolved (Brief item 1; `apps/web/src/TaskList.tsx:294-300,726-763`, `apps/web/src/Workspace.test.tsx:2636-2690`).
- **Gemini IMPORTANT 3 (mobile Sheet `Escape` during inline rename / open checklist menu):** Resolved (Brief item 2; `apps/web/src/Detail.tsx:309-313`, `apps/web/src/TaskParts.tsx:67,76,427`, `apps/web/src/Workspace.test.tsx:2706-2738`).
- **Gemini IMPORTANT 4 (delete focus loss, `<details>` blur, drag handle target size, a11y audit fixture/coverage):** Resolved (Brief items 3–5; `apps/web/src/TaskParts.tsx:108-123,277,391,401,419-421,459`, `apps/web/src/audit-fixture.test-data.ts`, `apps/web/src/accessibility.test.tsx`, `apps/web/scripts/accessibility.mjs`, `apps/web/src/Workspace.test.tsx:2731-2785`).
- **Claude MINOR 1 (16 px drag handle):** Resolved (Brief item 4).
- **Claude MINOR 2 (checklist Undo reusing stale `sortKey`):** Resolved (Brief item 6).
- **Claude MINOR 3 (hidden 55 s client undo window):** Resolved (Brief item 7).
- **Claude MINOR 4 (`<details>`/`<summary>` vs shadcn `DropdownMenu`):** Not in the round 1 fix brief; remains a non-blocking minor observation for future alignment with P1-T19b (now guarded with `onBlur`, mobile `Escape`, and a11y audits).
- **Gemini MINOR 1 (stale screenshots):** Resolved (Brief item 10).
- **Gemini MINOR 2 (`createId` retaining colliding UUIDv7 on 4xx):** Resolved (Brief item 8).
- **Gemini MINOR 3 (subtask `<time dateTime>` omitting time/instant):** Resolved (Brief item 9).
- **Gemini MINOR 4 (`linkedId` retained after closing/selecting another task):** Not in the round 1 fix brief (`linkedId.current` is now cleared on `404` in `apps/web/src/TaskList.tsx:300`, while clearing on close/reselection remains a non-blocking minor).

## New Findings (Delta `4799e03..65b1699`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None.

## What I Verified

- **Commit & diff inspection:** Reviewed all 5 commits in `4799e03..65b1699` (`7616070`, `d02574e`, `3f1f2f0`, `58d6da0`, `65b1699`) and read full surrounding context in `apps/web/src/TaskList.tsx`, `apps/web/src/TaskParts.tsx`, `apps/web/src/Detail.tsx`, `apps/web/src/OrganizationNav.tsx`, `apps/web/src/accessibility.test.tsx`, `apps/web/scripts/accessibility.mjs`, `apps/server/src/tasks/clock.ts`, and `tasks/P1-T17-subtasks-checklist-ui.REPORT.md`.
- **Call-site & contract checks:** Verified all `PartsEdit`/`changeParts` references after the `undo` signature change, checked `busy = writing || refreshing` so `focusAfterDelete` cannot arm during a blocked refresh, verified Radix `SheetContent` capture-phase `onEscapeKeyDown` ordering with `details[open]` and `data-inline-editing`, and verified server `createChecklistItem` (`nextChecklistSortKey`) behavior when `sortKey` is omitted.
- **Visual inspection:** Inspected the regenerated `design/shots/impl/task-parts-light.png` and `design/shots/impl/task-parts-dark.png`.
- **Diff hygiene & frozen trees:** Ran `git diff --check origin/main...HEAD`, scanned `git diff 4799e03..HEAD` for `file://`, absolute home paths, private IPs, and emails (`clean`), and verified `research/` and `spikes/` are untouched.
- **CI / orchestrator evidence:** Checked `.review-evidence.md` at head `65b1699` (`git diff --check` clean, leakage greps clean, `nix build .#checks.x86_64-linux.quality` PASS, 596 core / 292 web / 418 server tests, `audit:a11y` PASS in both themes and viewports, merge order gated on PR #45). Per the verification policy, full suite, `nix flake check`, smoke, and E2E were not re-run.

VERDICT: APPROVE
