# Review round 5 of PR #11 by GPT-6 Codex

Both create-retry paths now return a task from one PostgreSQL snapshot. All 660 workspace tests passed. I also restored `READ COMMITTED` in a temporary copy and ran each retry path separately. Both failed on the original defect: the child’s checklist contained zero items where its version required one. No blocking or important findings remain.

## New finding

**MINOR — The concurrency test can hide a failure behind a timeout.** At `apps/server/src/tasks/tasks.integration.test.ts:614`, the test waits only for the row-read hook. If `createTask` rejects before reaching the hook, that wait never settles. If the DELETE request or its assertion at line 618 fails, the test skips `signalResume()` and leaves the retry transaction waiting while teardown tries to close its connection. Race the hook against early settlement of the retry, then release the hydration gate in a `finally` block and await the retry before closing the connection. This preserves the original error when either operation fails.

## Round 4 findings and fix brief

| Item | Status | Evidence |
|---|---|---|
| 1. Inconsistent create-retry response during cascade deletion | Resolved | `apps/server/src/tasks/service.ts:628` scopes the row lookup to active-list membership, checks deletion and fingerprint, and hydrates through the same transaction. Line 672 sets `REPEATABLE READ READ ONLY`. The pre-write lookup at line 690 falls through on a miss. Primary-key recovery at line 852 returns `404` on an invisible ID. The two-connection test at `apps/server/src/tasks/tasks.integration.test.ts:566` passed for both paths, including full DTO equality. Six concurrent identical creates returned one `201` and five `200` responses with identical bodies. |
| 2. Document how `listId` is compared on retry | Resolved | `docs/api.md:39` tells clients to resend the original body and explains that omitting the inherited list differs from supplying it. The integration test at line 453 creates a child with `listId` omitted, moves the parent, and checks that supplying either the original or current list returns `409 id_conflict`. |
| 3. Report commits, tests, and counts | Resolved | The “Fix round 4” section of `tasks/P1-T2-task-api.REPORT.md` maps the snapshot fix to `26bedec` and the documentation and assertions to `cbb0d33`. Its package counts match this run. Migration `0002` has no changes in the round-four diff. |

## Earlier findings and fix briefs

Test line numbers below refer to `apps/server/src/tasks/tasks.integration.test.ts` at `c05fdd0`. Findings raised by both reviewers share a row.

| Round 1 item | Status | Evidence |
|---|---|---|
| 1. Foreign task-ID collision | Resolved | Lines 453 and 1477 cover deleted and live foreign IDs. Creating in the caller’s own list with a foreign ID returns `404`. |
| 2. Nested and inline checklist/reminder ID collisions | Resolved | Line 1702 covers identical retries, visible conflicts, foreign collisions, and duplicate IDs within each inline collection. |
| 3. Identical retries after collection reordering | Resolved | Line 409 compares the complete response for a reverse-sorted checklist and multiple reminders. Matching uses the stored create fingerprint. |
| 4. Undated child cannot complete across parent occurrences | Resolved | Line 1954 exercises completion across distinct parent occurrences and verifies undo. |
| 5. Re-sending unchanged recurrence resets `COUNT` | Resolved | Line 2052 checks that equivalent canonical rules preserve the anchor and count, and that changing `repeatFrom` restarts the series. |
| 6. Client-generated IDs accept non-v7 UUIDs | Resolved | Line 1652 checks UUIDv7 for create IDs and generic UUID support for lookups. |
| 7. Parent restore resurrects an independently deleted child | Resolved | Line 1128 deletes a child independently at the same instant as its parent. Restore selects only children in the parent’s deletion batch. |
| 8. Hydration reads child data after a move outside the caller’s lists | Resolved | Line 2199 exercises hydration with a stale parent row. Child queries check membership, and both GET paths use repeatable-read snapshots. |
| 9. Undo overlooks a newly created child | Resolved | Line 2248 checks `409 cannot_undo` and unchanged state when the active child set differs from the completion snapshot. |
| 10. Job generation after a non-schedule edit | Resolved | `DATA-MODEL.md:124` defines generation at the last schedule-affecting change. Line 2302 verifies that a title edit advances the task version and preserves its pending job. |
| 11. Series end with open subtasks | Resolved | Line 2337 checks that recurring parents reject explicit `completeSubtasks` and that an open child and its pending job survive series end. |
| 12. Skip and profile tests can miss extra jobs | Resolved | Lines 683 and 907 check complete pending-job sets, including skipped occurrences, pinned-job identity, and another user’s floating job. |
| Optional `taskVersion` for nested mutations | Deferred by arbitration | The round-one report records the excluded precondition. |
| Fix report and migration upgrade | Resolved | The round-one report maps all 12 items to commits and tests. The populated `0001` upgrade test and migration consistency check passed. |

| Round 2 item | Status | Evidence |
|---|---|---|
| Backdating resets consumed `COUNT` | Resolved | Line 2135 verifies that backdating re-anchors the series and preserves the consumed count with recurrence fields both omitted and re-sent. |
| Mixed-case duplicate UUIDs | Resolved | Core schemas normalize UUID case before duplicate detection and fingerprinting. Core and HTTP tests passed for both collections and case-only retries. |
| Completion reads unscoped parent metadata | Resolved | Line 2411 checks every logged non-member task lookup for membership and active-list predicates. |
| Retry behavior after edits and deletion is undocumented | Resolved | `docs/api.md:39` describes matching against the original request, returning current state after edits or moves, and returning `409` after deletion. Lines 356 and 453 exercise those cases. |
| Duplicated list resolution and membership predicates | Partially resolved, remainder deferred | Recovery no longer re-resolves the parent. Both retry paths now share `resolveCreateTaskRetry`. Broader membership-predicate consolidation remains tracked in issue #12. |
| Fix report and migration verification | Resolved | The round-two report maps the four accepted items to commits and tests. The upgrade test and `drizzle-kit check` passed. |

| Round 3 item | Status | Evidence |
|---|---|---|
| 1. Subtask retry after parent move or cascade delete | Resolved | The explicit-ID lookup precedes parent validation and uses the request-only fingerprint. Line 453 checks `200` after a visible move, `409` after deletion or a changed payload, and `404` for a foreign collision. |
| 2. Lock-order test relies on exact query positions | Resolved | Line 2411 checks that both locks occur and that the first `FOR SHARE` precedes the first `FOR UPDATE`, while checking every relevant non-member query’s scope. |
| Additional copy of the membership predicate | Deferred by arbitration | The completion lookup still contains the predicate covered by issue #12. The SQL-logging test at line 2411 verifies its behavior. |
| 3. Fix report | Resolved | The round-three report identifies `7a76167` and `7cf0986`, names their regression tests, and records the then-current 659-test total. |

## Verification

- Reviewed the log and four-file diff from the previous review commit `4454666` through `c05fdd0`. `git diff --check origin/main...HEAD` passed.
- `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, and `pnpm -r build` passed.
- `pnpm -r test` passed against throwaway PostgreSQL with `BRINKETASK_TEST_DATABASE_URL` set. All 28 files passed: **419 core, 235 server, and 6 web tests**, including 31 task integration tests and 4 migration tests.
- `drizzle-kit check`, `nix build --no-link .#checks.x86_64-linux.quality -L`, and `nix flake check -L` passed, including both NixOS VM checks.
- Both negative-control runs failed at the expected checklist-length assertion. The temporary databases were stopped, all commands finished, and the tracked checkout remained clean.

VERDICT: APPROVE