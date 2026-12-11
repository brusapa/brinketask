# Review round 3 of PR #11 by Claude Opus 5.5

## Summary

Fix round 2 covers all four arbitrated items. Each one has a regression test, and I checked that each test fails on the pre-fix source. Most run against a real Postgres. The core schema test is a unit test, but the matching mixed-case HTTP cases run against Postgres.

The diff since the round-2 review commit `b61698b` is small: `service.ts`, `task-schemas.ts`, `docs/api.md`, the tests and the report. It adds no migration change. I found no regressions. Two MINOR notes follow, and neither blocks the merge.

## Status of previous findings and brief items

| # | Item (origin) | Status | Evidence |
|---|---|---|---|
| 1 | Moving the due date before `series_start` reset COUNT (GPT r2 IMPORTANT 1) | **Resolved** | Both PATCH branches (`apps/server/src/tasks/service.ts:1018-1028` with rule/`repeatFrom` re-sent, `:1035-1046` with them omitted) now only re-anchor `nextSeriesStart`. The `nextOccurrenceCount = 0` line is removed. A restart still happens only when `recurrenceChanged` (`:1012-1017`). The new test `PATCH moving due date before seriesStart …` loops over the omit and re-send cases and checks `seriesStart=2026-05-30`, `occurrenceCount=1`, then exactly 2 more completions ending the series with `endReason: 'count'`. The rule is documented in the `docs/api.md` PATCH row next to the restart rule. **Probe:** after 2 of 3 completions, backdating to 2026-05-01 kept the count at 2, and one more completion ended the series. Changing the rule and backdating at the same time still restarts the series (`occurrenceCount=0`). |
| 2 | Mixed-case duplicate inline UUIDs returned 404 (GPT r2 IMPORTANT 2) | **Resolved** | `uuidSchema` and `uuidv7Schema` now `.transform((v) => v.toLowerCase())` (`packages/core/src/task-schemas.ts:23,26`). Every ID field, the reorder `itemIds`, `completionId` and the route path-param parser (`routes.ts:58`) go through these schemas, so duplicate detection, fingerprinting and SQL all see lowercase IDs. Core test: normalization plus the checklist, reminder and reorder duplicate cases. HTTP test: mixed-case duplicates return `400 duplicate_checklist_item_ids` / `400 duplicate_reminder_ids`, and a retry with an uppercase task, list, checklist and reminder ID returns `200` with the same body. **Probe:** a nested checklist create with uppercase IDs returned 201, and the lowercase retry returned 200. Reorder with uppercase IDs returned 200. `GET /tasks/<UPPER>` returned 200 for the owner and 404 for a non-member. |
| 3 | Completion metadata lookup was unscoped (GPT r2 MINOR) | **Resolved** | The `parentId` lookup in `advanceOrCompleteTask` (`service.ts:1380-1392`) now requires membership in an active list and `deleted_at IS NULL`, and throws `notFound()` when nothing matches. It then locks the parent `FOR SHARE` before the child `FOR UPDATE`, so the lock order is unchanged. The new test logs the SQL through a Drizzle logger. For a non-member, the only `tasks` query is membership-scoped and the result is 404. For the owner, the order is scoped metadata lookup → `FOR SHARE` → `FOR UPDATE`. |
| 4 | Document create-retry semantics (Claude r2 MINOR 2) | **Resolved** | The `docs/api.md` `POST /tasks` row contains the brief's wording verbatim. The idempotency test now also covers a retry after an edit (`200` with the edited body) and after a delete (`409 id_conflict`). |
| — | Claude r2 MINOR 1 (extract helpers) | **Deferred as arbitrated** | Issue #12; the report records the deferral. |
| — | Round-1 items 1–12 | **Still resolved** | Round-2 reviews confirmed them. The new diff does not touch those code paths except the completion lookup (item 3 above), and the full integration suite (29 task tests) passes. |
| — | Report | **Done** | `tasks/P1-T2-task-api.REPORT.md` has a "Fix round 2" section mapping each item to its commit and test. Its counts (419 / 233 / 6) match my runs. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **The membership predicate is copied once more.**
   - **Where:** `apps/server/src/tasks/service.ts:1380-1386` adds another inline copy of the `EXISTS (list_members … l.deleted_at IS NULL)` fragment.
   - **Risk:** this adds to the duplication already tracked in issue #12.
   - **Fix:** when #12 is implemented, replace this copy with the shared `visibleTaskCondition(userId)` helper too. Add a note to the issue so it isn't missed.

2. **The lock-order test is tied to the exact query sequence.**
   - **Where:** `apps/server/src/tasks/tasks.integration.test.ts` (the last test). It asserts `toHaveLength(1)` for the non-member's `tasks` queries and fixed positions `[0]`, `[1]`, `[2]` for the owner.
   - **Risk:** any harmless extra `tasks` SELECT in the completion path would break the test.
   - **Fix:** keep the security assertion that every logged `tasks` query contains `list_members`. For lock order, assert that the index of the first `for share` query is lower than the index of the first `for update` query, instead of checking fixed positions.

## What I verified

| Check | Result |
|---|---|
| Read both round-2 reviews, the fix brief and the full diff `b61698b..HEAD` (5 commits) | Mapped each item to its code, test and documentation as shown above |
| Ran `pnpm install --frozen-lockfile`, then `pnpm -r typecheck`, `pnpm lint` and `pnpm -r build` (nix dev shell) | All exit 0 |
| Ran `pnpm -r test` with `BRINKETASK_TEST_DATABASE_URL` set to a throwaway Postgres (Unix socket only, removed afterwards) | Exit 0: core 419/419, web 6/6, server 17 files and 233/233. The integration tests ran; none were skipped. |
| Checked that the regression tests fail before the fix: temporary worktree with `service.ts` and `task-schemas.ts` taken from `b61698b` | The core normalization test fails. All three new or extended integration tests fail. The other 26 pass. |
| Ran a throwaway probe test (temporary worktree, deleted afterwards) | Uppercase nested create and retry, uppercase reorder and GET, foreign GET and complete returning 404, backdate after 2 of 3 completions, rule change plus backdate restarting the series. Results are cited above. |
| `drizzle-kit check` | "Everything's fine" |
| `nix build --no-link --rebuild .#checks.x86_64-linux.quality -L` | Exit 0. Prettier clean; core 419, server 233 (including `tasks.integration.test.ts`, 29 tests), web 6 |
| `git diff --check origin/main...HEAD` | Clean |
| Scan of added lines for home paths, file URLs, IPs, emails and private keys | Clean |
| Repository state | No Node segfaults; the temporary worktree was removed; `git status --porcelain` is empty and no tracked files were changed |

VERDICT: APPROVE
