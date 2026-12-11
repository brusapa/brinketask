# Review round 5 of PR #11 by Claude Opus 5.5

## Summary

Fix round 4 implements all three brief items.

- **Item 1 (create retry snapshot).** Both `createTask` retry paths now go through one helper, `resolveCreateTaskRetry`. It runs inside a `REPEATABLE READ READ ONLY` transaction, so the row lookup, deletion check, fingerprint comparison and hydration all read the same snapshot. The pre-write lookup now runs before the write transaction. When no visible row is found, it falls through to the normal validation path.
- **Item 2 (docs).** `docs/api.md` documents that `listId` is compared as sent, and new integration assertions pin that behavior.
- **Item 3 (report).** The "Fix round 4" section is in the report.

I checked that the new test catches the bug. I removed the snapshot isolation in a temporary worktree, and the test then failed on the pre-write path and, run separately, on the `tasks_pkey` path. In both cases the retry returned a DTO with an empty checklist. Every required verification command passes. I found no regressions and no new blocking or important problems.

## Status of previous findings and brief items

| # | Item (origin) | Status | Evidence |
|---|---|---|---|
| 1 | A create retry can return a task state that never existed (GPT r4 IMPORTANT; brief item 1) | **Resolved** | **One snapshot:** `apps/server/src/tasks/service.ts:628-674` runs the visible-row lookup (membership plus active list, including soft-deleted tasks), the deletion and fingerprint checks, and `hydrateTasks(tx, …)` in one transaction with `{ isolationLevel: 'repeatable read', accessMode: 'read only' }`. GET uses the same settings (`:577`, `:602`).<br>**Pre-write path:** `:688-697` returns early on a match, throws `409` on a deleted task or a different fingerprint, and returns `null` when nothing is visible. On `null`, the request continues into the unchanged write transaction, so parent and list validation behave as in round 3.<br>**`tasks_pkey` path:** `:851-857` uses the same helper with `missingBehavior: 'not-found'`, so foreign IDs still return `404`. The `resolved!` assertion is safe because that mode never returns `null`.<br>**Round-3 behavior kept:** the fingerprint is computed from the request only (`:683`), and the round-3 retry, foreign-ID and payload-mismatch tests still pass.<br>**Test hooks:** `CreateTaskTestHooks` is an optional fifth argument. The only production caller (`routes.ts:156`) passes four arguments, so the hooks never run in production.<br>**Test:** `tasks.integration.test.ts:566` pauses the retry on its own connection between the row read and hydration. It cascade-deletes the parent over HTTP, then resumes. It accepts either the complete pre-delete DTO (`toEqual(child)`, one checklist item) or `409 id_conflict`. It runs on both paths, checks that a retry after the delete returns `409`, and runs a 6-way concurrent identical create (one `201`, five `200`, identical bodies). |
| 2 | Document `listId` comparison on retry (Claude r4 MINOR 1; brief item 2) | **Resolved** | `docs/api.md:39` has the required sentence. `cbb0d33` adds assertions at `tasks.integration.test.ts:502-515`: resending the subtask with `listId` set (either the original parent list or the current one) returns `409`. No behavior changed. |
| 3 | Report (brief item 3) | **Resolved** | `tasks/P1-T2-task-api.REPORT.md` "Fix round 4" maps item 1 → `26bedec` and item 2 → `cbb0d33`, each with its test. Its counts (419 / 235 / 6 = 660) match my runs. |
| — | Inline copies of the membership predicate (Claude r3 MINOR 1, GPT r2) | **Deferred (issue #12)** | The two retry-path copies are now one, in the shared helper, so there is one copy fewer. The rest is still tracked under #12. |
| — | Round-1 items 1–12, round-2 items, round-3 items | **Still resolved** | The diff touches only `createTask`, the retry tests, `docs/api.md` and the report. All 31 task integration tests pass (235 server tests in total). |
| — | Migration 0002 | **Unchanged** | `drizzle-kit check` reports "Everything's fine"; the 0001→0002 upgrade test passes. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None that require changes. Two observations follow; no action is needed for this PR.

## Notes (no action needed)

- **Extra transaction per create.** Every create with a client `id` now opens a short read-only transaction before the write transaction. That adds three round trips (BEGIN, SELECT, COMMIT) to most offline creates. The brief asked for this design, and it is correct: if an identical create commits in the gap between the two transactions, the `tasks_pkey` recovery path handles it. If create latency ever matters, the lookup could move back inside the write transaction when that transaction is already `REPEATABLE READ`.
- **Race test path.** The 6-way race does not deterministically hit the `tasks_pkey` path, because some requests may resolve in the pre-write lookup once the first insert commits. That path is still covered deterministically, through `skipPreWriteRetryLookup` in the snapshot test.

## What I verified

| Check | Result |
|---|---|
| Read both round-4 reviews, the round-4 fix brief and the full diff `4454666..HEAD` (3 commits: `service.ts`, integration test, `docs/api.md`, report) | Each item maps to its code, test and docs as shown above |
| `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` (nix dev shell) | All exit 0 |
| `pnpm -r test` with `BRINKETASK_TEST_DATABASE_URL` pointing at a throwaway Postgres (Unix socket only, removed afterwards) | Exit 0: core 419/419, web 6/6, server 17 files and 235/235. Integration tests ran; none were skipped. |
| Regression check: temporary worktree with the `REPEATABLE READ` options removed from `resolveCreateTaskRetry`, so reads fall back to `READ COMMITTED` as before the fix | The new test fails with `expected [] to have a length of 1 but got +0`. It also fails with the loop limited to the `tasks_pkey` path, and passes again once `service.ts` is restored. |
| `drizzle-kit check` | "Everything's fine" |
| `nix build --no-link --rebuild .#checks.x86_64-linux.quality -L` | Exit 0. Prettier clean; core 419, server 235, web 6 |
| `git diff --check origin/main...HEAD` | Clean |
| Scan of added lines for home paths, file URLs, IPs, emails and private keys | Clean |
| Repository state | No Node segfaults. The temporary worktree was removed, `git status --porcelain` is empty, and no tracked files changed. |

VERDICT: APPROVE
