# Review round 3 of PR #26 by Claude Opus 5.5

## Scope

I reviewed the changes since the last review commit `194357b` (docs: add PR 26 round 2 reviews), up to head `8d8346e`:

- `3e810c4` fix: preserve task action alerts after a successful refresh (`apps/web/src/TaskList.tsx`, `apps/web/src/Workspace.test.tsx`)
- `1215819` fix: refresh smart lists after sidebar mutation conflicts (`apps/web/src/OrganizationNav.tsx`, `apps/web/src/Workspace.test.tsx`)
- `8d8346e` docs: record smart-list fix round 2 verification (`tasks/P1-T8-smart-lists-ui.REPORT.md`)

I did not re-review code that was unchanged since earlier rounds.

## Status of previous findings and brief items

| Item | Status | Evidence |
| --- | --- | --- |
| Brief item 1 / Claude r2 IMPORTANT 1 / Gemini r2 IMPORTANT 1: a successful refetch wipes the error notices of failed actions | **Resolved** | See the bullets below. |
| Brief item 2 / Claude r2 MINOR 1: a list `not_found`/`version_conflict` failure doesn't refresh the active smart view | **Resolved** | See the bullets below. |
| Claude r2 MINOR 2 (double Inbox fetch after deleting the active tag) | **Deferred to issue #17** per the arbitration | No change expected. |
| Claude r2 MINOR 3 (background-refresh error on Completed page 1) | **Deferred to issue #17** per the arbitration | No change expected. |
| Round 1 findings | **Resolved or deferred** in round 2 | Both round 2 reviews recorded this. Nothing in this round touches that code apart from the line fixed for brief item 1. |

**Brief item 1 (refetch wipes action error notices):**
- **Fix:** The notice state now has the type `Notice & { loadError?: true }` (`TaskList.tsx:91`).
  - Only the notice created in the load `.catch` sets `loadError: true` (`TaskList.tsx:172-177`).
  - The success handler clears only that notice: `notify((current) => (current?.loadError ? undefined : current))` (`TaskList.tsx:154`).
- **Other error paths are untouched:** `report()` (`:126`) and `org.missingTarget` (`:218`) don't carry the flag, so they survive a refetch.
- **Tests:**
  - The `cannot_undo` test now asserts that the alert text is still shown after the refetch (`Workspace.test.tsx:1717`).
  - A new `it.each` covers `409 version_conflict` (refetch through `api.get` and then the view) and a task-level `404 not_found` (view refetch only). Each one waits until the refetched rows are on screen before asserting the alert text (`Workspace.test.tsx:1724-1747`).
  - The existing test "clears the previous load error on success" is kept.
- **Proof the tests catch the bug:** The implementer reports that these tests fail on the old code. That matches the reproductions both round 2 reviewers ran.

**Brief item 2 (list conflict doesn't refresh the smart view):**
- **Fix:** `affectsTasks` is now computed once before `try` (`OrganizationNav.tsx:119-120`). The success path (`:123`) and the conflict/not-found path (`:132-135`) both pass it.
- **Test:** The existing "reloads Today after deleting a list" test is now an `it.each` with a second case, "already missing" (`404 not_found`) (`Workspace.test.tsx:1778-1807`). That case checks the Today refetch (the final `todayPath` in `reads`) and that the stale row disappears.

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None that need action. Two notes only:

- **Shared flag on the props type:** The `loadError` flag lives on the object passed to `Notices`, which declares `notice: Notice`. That is fine: it is a structural subtype and the component never spreads the object onto the DOM.
- **Wider `affectsTasks` on the conflict path:** The conflict path now also refreshes tasks after a failed list *edit*, not only a delete, because `editor.kind === 'lists'`. That matches the success path and costs at most one extra view fetch. It is acceptable.

## What I verified

- **Code reading:** I read the full diff `194357b..1215819`.
  - Every `notify` call site in `TaskList.tsx` and the `Notices` props.
  - The `refresh`/`mutate` control flow in `OrganizationNav.tsx`.
  - The `run()`/`undo` failure paths that call `invalidate()` and then report an error.
- **Ordering:** A notice from a failed action has no `loadError`, so it survives the refetch. A later failed load still replaces it, and a later successful load clears only a load-originated notice.
- **Test logic:** I traced the new tests against the code paths.
  - The `409` case runs complete, then `api.get(task)`, then the view refetch. The `404` case runs only the view refetch.
  - The "already missing" case triggers `tasksChanged()` through `affectsTasks`.
- **Hygiene:** I scanned the diff `194357b..8d8346e` for absolute paths, `file://` links and private IP ranges. It is clean. The only docs change is the appended "Fix round 2" report section.
- **Not run:**
  - I did not run the targeted test file `Workspace.test.tsx`. This checkout has no installed `node_modules`, and I chose not to do a full dependency install under the quota policy.
  - I rely instead on the orchestrator's evidence: `nix build .#checks.x86_64-linux.quality` passed at head `8d8346e`, and `git diff --check` is clean.

VERDICT: APPROVE
