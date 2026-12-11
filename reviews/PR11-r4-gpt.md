# Review round 4 of PR #11 by GPT-6 Codex

## New finding

**IMPORTANT — A create retry can return a task state that never existed.** `apps/server/src/tasks/service.ts:627` reads the existing task, then `apps/server/src/tasks/service.ts:638` hydrates its collections in later statements under `READ COMMITTED`. Moving the retry ahead of parent validation also removed the parent lock that previously serialized a subtask retry with a cascade delete. The primary-key recovery path uses the same split read at `apps/server/src/tasks/service.ts:803` and `apps/server/src/tasks/service.ts:817`.

I reproduced this against PostgreSQL with a child created with one checklist item. A probe let the retry read the child row, completed a parent `DELETE` through the HTTP API on a second connection, then resumed hydration. The retry took the `200` path and returned the child’s original version **with an empty checklist**. Before deletion that version had one item. After deletion the retry should return `409 id_conflict`. A client accepting the response as current loses the checklist from its local copy.

**Fix:** Read the visible task, deletion state, fingerprint, and response collections from one database snapshot on both retry paths. Add a two-connection regression test that interleaves a cascade delete with a retry. The valid outcomes are the complete pre-delete DTO or `409 id_conflict`.

## Previous findings and fix briefs

Overlapping findings from the two reviewers share a row. Test line references below are in `apps/server/src/tasks/tasks.integration.test.ts`.

| Round 1 item | Status | Evidence |
|---|---|---|
| 1. Foreign task-ID collision | Resolved | The initial lookup and `tasks_pkey` recovery check current active-list membership. Tests at lines 452 and 1344 cover foreign IDs for deleted and live tasks. Both return `404`. |
| 2. Nested and inline ID collisions | Resolved | Line 1569 covers identical nested retries, visible conflicts, foreign collisions, and duplicate inline IDs for both checklists and reminders. |
| 3. Identical retries fail after collection reordering | Resolved for the reported defect | Line 408 retries a reverse-sorted checklist and multiple reminders and compares the complete response. Matching uses the stored request fingerprint. |
| 4. Undated child can complete only once in a recurring series | Resolved | Line 1821 completes the reopened child across parent occurrences and checks undo. Child history uses the parent’s occurrence identity. |
| 5. Re-sending unchanged recurrence resets COUNT | Resolved | Line 1919 checks canonical rule equivalence and preserved count, then verifies that changing `repeatFrom` restarts the series. |
| 6. Client-generated IDs accept non-v7 UUIDs | Resolved | Line 1519 verifies UUIDv7 for create IDs and generic UUID support for lookups. |
| 7. Parent restore resurrects an independently deleted child | Resolved | Restore selects children by deletion batch. Line 995 exercises independent and cascade deletion at the same instant. |
| 8. Hydration can expose destination-list data after a move | Resolved for the reported disclosure | GET uses a repeatable-read snapshot. Child queries check membership, and line 2066 exercises a stale parent row after a move. The new finding concerns response consistency on POST. |
| 9. Undo overlooks a newly created child | Resolved | Undo compares the active child set and versions with the snapshot. Line 2115 verifies `409 cannot_undo` and unchanged state. |
| 10. Job generation after a non-schedule edit is unspecified | Resolved | `DATA-MODEL.md:124` defines the generation rule. Line 2169 verifies that a title edit advances the task version and preserves the pending job. |
| 11. Series end with open subtasks is unspecified | Resolved | Line 2204 verifies that recurring parents reject `completeSubtasks` and that the open child and its job survive series end. |
| 12. Skip and profile tests miss extra jobs | Resolved | Lines 550 and 774 check complete pending-job sets, including the skipped occurrence, pinned-job identity, and another user’s floating job. |
| Optional `taskVersion` for nested mutations | Deferred by arbitration | The task report records the excluded precondition. |

| Round 2 item | Status | Evidence |
|---|---|---|
| Backdating resets consumed COUNT | Resolved | Line 2002 covers omitted and re-sent recurrence fields. Both cases re-anchor the series, preserve the consumed count, and end after the remaining occurrences. |
| Mixed-case duplicate UUIDs | Resolved | The core schemas lowercase validated IDs before duplicate detection and fingerprinting. Core and HTTP tests passed for both collection-specific `400` codes and case-only retries. |
| Unscoped completion metadata lookup | Resolved | Line 2278 checks that every logged task lookup for the non-member includes membership and active-list predicates. |
| Undocumented retry behavior after edits and deletion | Resolved | `docs/api.md:39` describes the contract. Lines 355 and 452 exercise retries after committed edits, moves, and deletions. |
| Duplicate list resolution and membership predicates | Partially resolved, remainder deferred | `7a76167` removes parent/list re-resolution from primary-key recovery. Membership and existing-row comparison remain duplicated. The report tracks helper extraction under issue #12. |
| Fix report and migration verification | Resolved | The round-two report maps the four accepted items to commits and tests. The populated `0001` upgrade test and migration check passed. |

| Round 3 finding or brief item | Status | Evidence |
|---|---|---|
| 1. Subtask retry after parent move or cascade delete | Resolved for all requested sequential cases | `7a76167` checks the existing ID before parent validation. Both paths use the same normalized request fingerprint, with omitted `listId` represented as `null`. Line 452 verifies `200` with the new list after parent and top-level moves, `409` after cascade deletion or changed payload, and `404` for a foreign collision. |
| 2. Lock-order test relies on exact query positions | Resolved | `7cf0986` requires at least one non-member task query, checks every such query’s predicates, and verifies that the first `FOR SHARE` precedes the first `FOR UPDATE`. Both locks must be present. |
| Additional copy of the membership predicate | Deferred by arbitration | The completion lookup still contains the predicate covered by the issue #12 refactor. The SQL-logging test verifies its behavior. |
| 3. Fix report | Resolved | `9d48e81` adds the round-three section with both implementation commits, regression-test names, and counts matching this run. |

## Verification

- Reviewed all three commits and the four-file diff from `085d4b1` through `9d48e81`. `git diff --check origin/main...HEAD` passed.
- `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, and `drizzle-kit check` passed.
- `pnpm -r test` passed against throwaway PostgreSQL. **659 tests passed** across 28 files: 419 core, 234 server, and 6 web. The server suite included 30 task integration tests and 4 migration tests.
- `nix build --no-link .#checks.x86_64-linux.quality -L` and `nix flake check -L` passed, including the NixOS VM checks.
- The separate PostgreSQL probe reproduced the inconsistent retry response. Its temporary test file was removed, the database servers stopped, and `git status --porcelain` was empty.

VERDICT: CHANGES_REQUESTED