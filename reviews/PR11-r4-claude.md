# Review round 4 of PR #11 by Claude Opus 5.5

## Summary

Fix round 3 implements both brief items and the report update.

- **Item 1 (idempotency check order).** `createTask` now looks up a membership-visible task with the supplied ID before it validates the parent or list. This lookup includes soft-deleted tasks. The fingerprint is now built from the normalized request fields only. The `tasks_pkey` race path no longer looks up the parent; it reuses the same request-only fingerprint.
- **Item 2 (lock-order test).** The test now checks lock order by index instead of fixed positions.

The new regression test fails on the pre-fix `service.ts` and passes on HEAD. Every required verification command passes. I found no regressions. One MINOR documentation note follows.

## Status of previous findings and brief items

| # | Item (origin) | Status | Evidence |
|---|---|---|---|
| 1 | Identical subtask-create retry fails after the parent moves or is deleted (GPT r3 IMPORTANT; brief item 1) | **Resolved** | **Lookup order:** when `id` is present, `apps/server/src/tasks/service.ts:616-643` runs the membership-scoped lookup first. It requires an active current list and does not filter on `deleted_at`. A deleted task or a different fingerprint returns `409 id_conflict`; an equal fingerprint returns `200` with the current hydrated task. If no row is visible, normal validation runs.<br>**Fingerprint:** it is computed once at `:612`. `computeCreateTaskFingerprint` (`:501-503`) uses `listId: input.listId ?? null` and no longer folds in the resolved list. The `tasks_pkey` race path (`:793+`) drops the parent lookup and compares the same fingerprint. Foreign IDs still return `404` there.<br>**Test:** `tasks.integration.test.ts:452` covers (a) parent moved → `200` with the child in the new list, (b) parent cascade-deleted → `409`, plus a foreign ID in Bob's Inbox → `404`, and (c) top-level task moved → `200`, with a new-`listId` retry → `409`. The existing foreign-ID `404` and payload-mismatch `409` tests still pass.<br>**Docs:** `docs/api.md:39` is updated. |
| 2 | Lock-order test tied to exact query positions (Claude r3 MINOR 2; brief item 2) | **Resolved** | `tasks.integration.test.ts:2319-2343` still asserts that every logged non-member `tasks` query contains `list_members` and `l.deleted_at is null`; the only change there is `toHaveLength(1)` → `length > 0`. Lock order is now `firstForShareIdx < firstForUpdateIdx`, and both indices must be ≥ 0. |
| 3 | Report (brief item 3) | **Resolved** | `tasks/P1-T2-task-api.REPORT.md` has a "Fix round 3" section mapping items to `7a76167` and `7cf0986` with their tests. Its counts (419 / 234 / 6 = 659) match my runs. |
| — | Claude r3 MINOR 1 (another inline copy of the membership predicate) | **Deferred (issue #12)** | This round moves the copy rather than adding one. The race path's parent-lookup copy is removed, so there is one fewer copy overall. Fold the remaining copies into the shared helper under #12. |
| — | Round-2 items 1–4 and round-1 items 1–12 | **Still resolved** | The diff touches only `createTask` and the lock-order test. All 30 task integration tests pass (234 server tests in total). |
| — | Migration 0002 | **Unchanged** | `drizzle-kit check` reports "Everything's fine"; the 0001→0002 upgrade test passes. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Omitting or sending `listId` on a subtask retry counts as a different payload, and the docs don't say so.**
   - **Where:** `docs/api.md:39`; behavior comes from `apps/server/src/tasks/service.ts:503`.
   - **What happens:** a subtask created with `listId` explicitly set to its parent's list, then retried without `listId`, gets `409 id_conflict` (I confirmed this with a probe). The brief asked for this ("`listId` as sent"), so the code is correct.
   - **Risk:** a client that sometimes adds the inherited `listId` before retrying would hit an unexpected `409`.
   - **Fix:** add one sentence to the `POST /tasks` idempotency text, for example: "`listId` is compared as sent; for a subtask, omitting it and sending the parent's list are different payloads." Clients should resend the exact original body.

## Notes on behavior (no action needed)

- Because the visible-ID lookup now runs first, a request that reuses a visible task's ID with an otherwise invalid body returns `409 id_conflict` instead of `404` or `400`. An example is a nonexistent `parentId` (I confirmed this with a probe). That is consistent: the caller can already see the ID.
- If the task's list is soft-deleted, or the caller has been removed from a shared list, a retry returns `404 not_found` (both confirmed with probes). This matches the rule for IDs in lists the caller cannot see.

## What I verified

| Check | Result |
|---|---|
| Read both round-3 reviews, the round-3 fix brief and the full diff `085d4b1..HEAD` (3 commits: `service.ts`, integration test, `docs/api.md`, report) | Mapped each item to its code, test and docs as above |
| `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build` (nix dev shell) | All exit 0 |
| `pnpm -r test` with `BRINKETASK_TEST_DATABASE_URL` pointing at a throwaway Postgres (Unix socket only, removed afterwards) | Exit 0: core 419/419, web 6/6, server 17 files and 234/234. Integration tests ran and none were skipped. |
| Regression check: temporary worktree with `service.ts` from `085d4b1` and the new tests | The new retry test fails (1 failed, 30 passed). With HEAD's `service.ts` all tests pass. |
| Throwaway probe test (temporary worktree, deleted afterwards) | Subtask with explicit `listId`, parent moved, retry → `200`. Same create retried without `listId` → `409`. Six concurrent identical subtask creates → one `201` and five `200` (exercises the `tasks_pkey` race path with the request-only fingerprint). Shared-list member retry → `200`; after removal from the list → `404`. Retry after the list is soft-deleted → `404`. Existing visible ID with a nonexistent parent → `409`. |
| `drizzle-kit check` | "Everything's fine" |
| `nix build --no-link --rebuild .#checks.x86_64-linux.quality -L` | Exit 0. Prettier clean; core 419, server 234 (`tasks.integration.test.ts` 30 tests), web 6 |
| `git diff --check origin/main...HEAD` | Clean |
| Scan of added lines for home paths, file URLs, IPs, emails and private keys | Clean |
| Repository state | No Node segfaults. The temporary worktree was removed, `git status --porcelain` is empty, and no tracked files changed. |

VERDICT: APPROVE
