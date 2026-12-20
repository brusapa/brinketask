# Review round 2 of PR #49 by Claude Opus 5.5

Scope: delta `05020cf..1db9a2b` (6 commits after the r1 reviews were committed), checked against the r1 reviews from Claude and Gemini and the 9 items in the orchestrator's fix brief.

## 1. Previous findings and brief items

| # | Item (source) | Status | Evidence |
| --- | --- | --- | --- |
| 1a | Top-level `Alt+↓` / "Move down" drops focus to `<body>` (Claude IMPORTANT 1) | **Resolved** | `task-order.ts` `onKeyDown` now passes a focus target to `save`: the row's `<summary>` when the key comes from inside the menu, otherwise the event target. `OrderMenu.tsx:56-58` passes the summary. `TaskList.tsx:316` stores it in `moveFocus`. The layout effect at `TaskList.tsx:130-133` now runs on `[activeId, search, busy, rows]`. It refocuses only if `activeElement === body` and clears the target once `!busy`. The title button uses `aria-disabled`, not `disabled`, so the refocus works while busy. `task-order.spec.ts` adds a Chromium step for `Alt+ArrowDown` then `Alt+ArrowUp` on a top-level row, asserting `toBeFocused()` each time. |
| 1b | Subtask `Alt+↑/↓` and subtask OrderMenu blur (Gemini IMPORTANT 1) | **Resolved** | `TaskParts.tsx:138` registers `restorePartFocus.current = () => focus.focus()`, the same pattern as checklist reorder. The callback runs from the existing layout effect once `!busy`. The E2E checks focus on `Rename Read introduction` after `Alt+Down` and `Alt+Up`, and on the subtask options summary after "Move down". jsdom also checks it (`reorders siblings in detail opened from %s`). |
| 1c | Row OrderMenu "Move to list" drops focus (Gemini IMPORTANT 1) | **Resolved** | `focusAfterRowMove` (`TaskList.tsx:340-352`) tries these targets in order: the row's own summary if the row is still rendered (smart view), the next visible row, the previous rows, then `#quick-add` or `#list-heading`. Rows that left as part of a marked group are skipped, because their buttons no longer exist. The summary is focused synchronously before the select's `<details>` closes. jsdom covers the next, previous, empty and smart cases. |
| 1d | Playwright assertion of `document.activeElement` (brief) | **Resolved** | See 1a and 1b. Top-level OrderMenu "Move down" focus is only asserted in jsdom (see MINOR 1). |
| 2 | `onDragLeave` guard (Gemini IMPORTANT 2, Claude m-6) | **Resolved** | `OrganizationNav.tsx:277-284` and `task-order.ts:84-91` both ignore a `relatedTarget` that is contained in `currentTarget`. Both also clear only their own highlight: `current === row.id` in the sidebar, and `line.id === id` in the list. The latter also fixes the late-`dragleave` race Gemini described. jsdom test: "keeps drop feedback when crossing children or leaving a previous target". |
| 3 | Subtask reorder gated on the outer list's `manual` (Gemini IMPORTANT 3, Claude m-7) | **Resolved** | The `manual` prop is removed from `Detail` and `TaskParts`, and `childOrder` is gated on `!busy` only. The test is parameterised over Inbox and Today. The REPORT coverage row is updated. |
| 4 | `aria-pressed` on title buttons (both) | **Resolved** | Replaced with `aria-description={t('order.marked')}` when the task is marked. The test asserts there is no `aria-pressed` and checks the accessible description "Selected for move". |
| 5 | Partial-move toast plural (both) | **Resolved** | `en.json` now uses `{count, plural, one {# task} other {# tasks}}`. The test covers both count 1 and count 2. |
| 6 | Wrong `dataTransfer` id in grouped sections (Gemini m-3) | **Resolved** | `props(id, index, …)` now writes the explicit `id`. The test drags a row from the second Today section and asserts its own id. |
| 7 | OrderMenu with only disabled buttons on subtask rows; draggable ancestor of the inline input (Gemini m-4, Claude m-5) | **Resolved** | `TaskList.tsx:741` renders OrderMenu only for `!row.parentId`; subtask rows appear only in smart views. In `TaskParts`, `draggable`, `onDragStart` and `onDragEnd` move to a grip handle `<span>` that is shown only when there is more than one subtask. The test asserts the rename textbox has no `[draggable=true]` ancestor. |
| 8 | `moveTasks` mid-batch 401, plus missing tests (Gemini m-5) | **Resolved** | On `unauthenticated`, the batch rethrows immediately (`TaskList.tsx:389`). `run` then calls `report`, which calls `onExpired`, with no invalidate, notify or Undo. New tests cover the partial batch with partial Undo (counts 1 and 2), Undo with a 409, session expiry (no reload reads), and OrderMenu Move up/down/Move to list. |
| 9 | Completed Quick Add notice, lock and confirmation; smart-view Quick Add (Claude m-3/m-4, Gemini m-1) | **Resolved** | The new `CompletedQuickAdd` (`QuickAdd.tsx:182-222`) has its own `Notices` (inline `role=status`/`alert`), a ref-based `lock`, and an "Added to {name}" confirmation. It no longer uses `setPreferenceError` or `saving`. In smart views `TaskList` shows the same confirmation (`TaskList.tsx:598-601`). That fulfils the "or show 'Added to Inbox'" alternative in the brief. Tests cover the same-tick double submit (one POST), the inline error with the draft kept, and the confirmation for Inbox and for a `^Roadmap` override. |

## 2. Review of the new changes

I re-checked these interactions for regressions:

- **Detail "Move" in a list, with the `!activeId` guard removed.** The effect now refocuses whenever focus sits on `<body>` while a move is pending. When the moved task leaves the list, the detail panel unmounts with the focused select, so focus goes to the next row as before. If the panel stays open, focus remains in the panel, nothing is stolen, and the pending target clears once `!busy`.
- **The `previousTask` branch now also runs on `rows` changes.** It is still a one-shot, because `previousTask.current` is reset to `activeId` on every run.
- **The insertion line keyed by `{id, slot}`.** The line now draws at the top or bottom of whichever row is hovered. Because the state is keyed by `id`, a stale `dragleave` from another row no longer clears it.
- **401 thrown from `moveTasks`.** It reaches `run`'s catch. It is neither `version_conflict` nor `not_found`, so it goes straight to `report`, which calls `onExpired`.
- **The `TaskComposer` `created` signature change.** Both callers are updated (`TaskList`, `CompletedQuickAdd`).

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Top-level OrderMenu "Move down" focus is not checked in a real browser** (`dev/testenv/e2e/task-order.spec.ts:57-94`)
   - The E2E checks keyboard `Alt+↓/↑` on a top-level row, and OrderMenu "Move down" only on a subtask.
   - The top-level menu path relies on the same `moveFocus` mechanism, but only jsdom asserts it ("keeps focus on row options after Move down and Move up"), and jsdom cannot reproduce the `insertBefore` focus loss.
   - **Fix:** in the existing step, open "Options for Review the outline", click "Move down", and `expect(summary).toBeFocused()`.

2. **The subtask drag handle keeps `cursor-grab` while it is not draggable** (`apps/web/src/TaskParts.tsx:211-218`)
   - While `busy`, `draggable` is false, but the handle still shows a grab cursor.
   - **Fix:** add `aria-disabled`-style styling, such as `cursor-default opacity-50`, when `!draggable`, or hide the handle while busy. This is cosmetic only.

3. **Undo can still reload the list after the session has expired** (pre-existing, not introduced by this delta; `apps/web/src/TaskList.tsx:365-368`)
   - When Undo hits a 401, the loop breaks, then calls `invalidate()` before throwing. That reload will also return 401.
   - **Fix:** rethrow 401 before `invalidate()`, matching the new batch-move behaviour.

## What I verified

- Read the r1 reviews from Claude and Gemini, the fix brief, and the full delta `05020cf..HEAD`: `Detail`, `OrderMenu`, `OrganizationNav`, `QuickAdd`, `TaskList`, `TaskParts`, `Workspace`, `task-order`, `en.json`, the E2E spec, the REPORT and the tests.
- Read the surrounding code: the `TaskList` `run`/`replace` error paths, the Detail move handler, `Notices` with `host={null}`, and the `restorePartFocus` layout effect.
- I used `.review-evidence.md` as the source for the following and did not re-run them. The orchestrator's `nix build .#checks.x86_64-linux.quality` passed on head `1db9a2b`, and its hygiene greps were clean. CI has not finished on the new head.
- `pnpm exec vitest run src/Workspace.test.tsx -t "<the new and changed tests plus the r1 keyboard test>"` inside `nix develop`: **17 passed**, 154 skipped.
- `git diff --check 05020cf..HEAD`: clean. Grep of the delta for `file://`, home paths and private IPs: no hits.
- I did not run the Playwright spec, the pod, `smoke.sh`, `e2e.sh` or `nix flake check`, per the verification policy. Chromium focus behaviour relies on the new E2E steps, which CI runs.
- No tracked files were modified. `git status` shows only the pre-existing untracked `.review-evidence.md`.

VERDICT: APPROVE
