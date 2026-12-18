# Review round 3 of PR #32 by GPT-6

No new BLOCKING, IMPORTANT, or MINOR findings in `360fd3e..a947640`. All four round-two fix-brief items are resolved.

## Round-two findings and fix brief

| Finding | Status | Evidence |
| --- | --- | --- |
| GPT important 1, Claude minor 2, brief item 1 — list deletion exceeded `batchSize` | Resolved | `apps/server/src/maintenance/trash-purge.ts:416` locks eligible empty lists, debits membership deletions from the same budget, and deletes only membership-free lists with the remainder. The regression at `apps/server/src/maintenance/trash-purge.integration.test.ts:1305` checks the intermediate state directly. With budget one, the first pass removes only the owner membership and the second removes the list. The code comment and report now describe that behavior. |
| Claude minor 1, brief item 2 — folder purge repeated empty transactions | Resolved | `apps/server/src/maintenance/trash-purge.ts:543` requires a detach or deletion before scheduling another folder batch. The two-connection regression at `apps/server/src/maintenance/trash-purge.integration.test.ts:1390` observes exactly one batch while the list is locked, then verifies detachment and folder deletion after release. |
| GPT minor 1, brief item 3 — isolation assertions surrounded an entire route case | Resolved | `apps/server/src/isolation.integration.test.ts:1532` snapshots both users’ audited state around each request. A later request can no longer mask an earlier write. The successful subscription claim permits only the expected `revoked_at` change on the claimed row at line 1184. The count-preserving mutation negative control remains at line 1567. |
| GPT minor 2, brief item 4 — report test count | Resolved | The historical per-file count was removed. The new “Fix round 2” section records nine purge tests and four isolation tests at `tasks/P1-T14a-purge-isolation.REPORT.md:146`, matching the test declarations at this head. |
| Claude minor 3 — synthetic token hashes in the contention test | Closed as informational | The test exercises ordering and row-lock skipping. The prior review prescribed no change, and this delta leaves the fixture untouched. |

## Round-one dispositions

The round-two dispositions carry forward for unchanged code. The current delta closes the two items that were previously partial.

| Previous finding | Status and evidence |
| --- | --- |
| GPT important 1, earlier brief item 1 — cascade fan-out | Resolved. The list-membership regression closes the remaining budget gap after the earlier task and tag drains. |
| GPT important 2, earlier brief item 2 — count-only isolation audit | Resolved. Mutable-field and association snapshots now apply to each request, with the negative control retained. |
| GPT important 3, earlier brief item 3 — restore contract | Resolved. The task brief distinguishes the 60-second undo window from 30-day retention. The recorded coverage includes successful undo, `409` after the window, and `404` after purge. |
| GPT minor 1, earlier brief item 4 — deployment setting | Resolved. Compose forwards the purge interval with default `900`, and the NixOS evaluation checks an override of `300`. |
| Claude minor 1 — cascade indexes | Deferred by arbitration. The three proposed indexes remain follow-up work. This delta adds no migration. |
| Claude minor 2, earlier brief item 5 — reminder retention | Resolved. The maintenance section of `DATA-MODEL.md` records retention of soft-deleted reminders on live tasks to preserve delivery history. |
| Claude minor 3, earlier brief item 6 — concurrent action-token cleanup | Resolved. The recorded fix orders candidates by `token_hash` and uses `FOR UPDATE SKIP LOCKED`, with a contention regression. |
| Claude minor 4, earlier brief item 7 — membership predicate | Report scope resolved. The report identifies the shared `EXISTS` checks and the remaining join-based queries. SQL composition remains deferred by arbitration. |
| Claude minor 5 — nested-create non-null assertions | Deferred by arbitration. The affected helpers are outside this delta. |
| Claude minor 6, earlier brief item 7 — branch name | Resolved. The task brief and report both name `p1/trash-purge-isolation`. |

## Verification

I reviewed all four fix commits after the round-two review commit `360fd3e`, traced the list budget and folder progress conditions against their regression assertions, and counted the test declarations. `git diff --check 360fd3e..HEAD` passed. The working tree had no tracked changes.

The supplied evidence records a passing Nix `quality` check at the reviewed head `a947640`, covering typecheck, lint, unit tests, PostgreSQL integration tests, and build. I did not rerun those checks or the test environment.

VERDICT: APPROVE