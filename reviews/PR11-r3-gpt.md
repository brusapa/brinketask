# Review round 3 of PR #11 by GPT-6 Codex

## New finding

**IMPORTANT — An identical subtask-create retry fails after its parent moves or is deleted.** `apps/server/src/tasks/service.ts:503`, `apps/server/src/tasks/service.ts:627`, `docs/api.md:39`. The new API contract promises the current task after an edit and `409 id_conflict` after deletion. I reproduced two exceptions against PostgreSQL using the same caller and the exact original payload throughout.

| Operation before retrying `POST /tasks` | Expected | Observed |
|---|---|---|
| Move the parent to another list owned by the caller | `200` with the child in its new list | `409 id_conflict` |
| Delete that parent, cascade-deleting the child | `409 id_conflict` | `404 not_found` |

The child was created with `id`, `parentId`, and `title`. Its fingerprint includes the list inherited from its parent, so moving the parent changes the fingerprint computed on retry. After deletion, the active-parent lookup returns `404` before the service checks the existing child ID.

**Fix:** For an explicit task ID, resolve a membership-visible existing row and its deletion state before applying new-create parent validation. Fingerprint the normalized request fields, preserving an omitted `listId` independently of the parent’s current list. Use the same comparison after a primary-key race. Add HTTP regression tests for both rows above and retain the foreign-ID `404` test.

## Round-two findings and fix brief

| Item | Status | Evidence |
|---|---|---|
| 1. Backdating resets consumed COUNT | Resolved | `ea90bc8` preserves `occurrenceCount` in both PATCH branches. The regression at `apps/server/src/tasks/tasks.integration.test.ts:1904` verifies that omitting or re-sending the recurrence fields moves the anchor to May 30, keeps the counter at 1, and ends `COUNT=3` after exactly two more completions. The PATCH documentation records the rule. |
| 2. Mixed-case inline UUID duplicates | Resolved | `aee3965` lowercases validated IDs and references before duplicate detection and fingerprinting. Core and HTTP tests passed for both collection-specific `400` codes and a case-only create retry returning `200` with the original body. |
| 3. Unscoped completion metadata lookup | Resolved | `84c1691` scopes the initial lookup to the caller’s membership, an active list, and an active task. The SQL-logging test at `apps/server/src/tasks/tasks.integration.test.ts:2180` verifies the foreign request stops at that query and the authorized request locks the parent `FOR SHARE` before the child `FOR UPDATE`. |
| 4. Document create retries after edit and deletion | Documentation resolved; behavior partially resolved | `e731cd6` adds the requested contract. The HTTP test at `apps/server/src/tasks/tasks.integration.test.ts:355` verifies both outcomes for a top-level task. The subtask exceptions are the IMPORTANT finding above. |
| Duplicate membership and retry logic | Deferred by arbitration | The task report records the helper extraction under issue #12. |
| Fix report and migration requirements | Resolved | `9f6b261` maps all four items to commits and regression tests. This round leaves migration `0002` unchanged. The migration check and populated `0001` upgrade test passed. |

## Round-one findings and fix brief

Overlapping findings from the two reviews share a row. Test line numbers below refer to `apps/server/src/tasks/tasks.integration.test.ts`.

| Item | Status | Evidence |
|---|---|---|
| 1. Foreign task ID on create | Resolved | Membership-scoped lookup and `tasks_pkey` recovery return `404`. The isolation test at line 1246 checks a foreign ID submitted in the caller’s own Inbox. |
| 2. Nested and inline client-ID collisions | Resolved | Line 1471 covers identical retries, visible conflicts, foreign collisions, and duplicate inline IDs for checklists and reminders, including mixed-case duplicates. |
| 3. Identical task-create retries | Original ordering defect resolved; subtask case remains | The persisted fingerprint passes the reverse-sort-key checklist and multiple-reminder retry at line 408. The new finding identifies the remaining dependency on mutable parent state. |
| 4. Reopened undated subtask cannot complete again | Resolved | Child history uses the recurring parent’s occurrence date and time. Line 1723 verifies completion across occurrences and undo. |
| 5. Re-sending unchanged recurrence restarts the series | Resolved | Lines 1821 and 1904 cover canonical equivalence, a genuine `repeatFrom` change, and both backdating paths. |
| 6. Client-generated IDs accept non-v7 UUIDs | Resolved | The create schemas require UUIDv7. Line 1421 verifies the restriction and continued support for generic UUID lookups. |
| 7. Parent restore resurrects an independently deleted child | Resolved | Restore selects children by deletion batch. Line 897 exercises independent and cascade deletion at the same instant and checks the child’s jobs. |
| 8. Hydration can expose children after a list move | Resolved | GET reads use a repeatable-read snapshot. Child queries also check membership. Line 1968 exercises hydration with a stale pre-move parent row. |
| 9. Undo overlooks a newly created subtask | Resolved | Undo checks the active child set and versions. Line 2017 verifies `409 cannot_undo` and unchanged state. |
| 10. Pending-job generation after a non-schedule edit | Resolved | `DATA-MODEL.md:124` defines generation at the last schedule-affecting change. Line 2071 verifies a title edit advances the task version and preserves the pending job. |
| 11. Series end with open subtasks | Resolved | Line 2106 verifies rejection of `completeSubtasks` on a recurring parent and preservation of the open child and its job at series end. |
| 12. Incomplete skip and profile job assertions | Resolved | Lines 452 and 676 check complete pending-job sets, including the skipped occurrence, pinned-job identity, and another user’s floating job. |
| Optional `taskVersion` on nested mutations | Deferred by arbitration | The task report records the excluded precondition. |

## Verification

- Reviewed the log and diff from `b61698b` through `9f6b261`. `git diff --check origin/main...HEAD` passed.
- `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, and `drizzle-kit check` passed.
- `pnpm -r test` passed against a throwaway PostgreSQL cluster: **419 core, 233 server, and 6 web tests**, 658 total. The server run included the migration tests and the weekly task’s exact reminder-job counts across completion and undo.
- A separate PostgreSQL-backed HTTP probe confirmed both unexpected retry responses, including their error codes. Temporary probes were removed, all clusters were stopped, and `git status --porcelain` was empty.
- `nix flake check -L` passed with 23 checks. Explicit builds of `quality`, `nixos`, and `nixos-login` also succeeded.

VERDICT: CHANGES_REQUESTED