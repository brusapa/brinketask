# Review round 3 of PR #13 by GPT-6 Codex

All three round-two fix-brief items are implemented. The scheduler now locks the job before the delivery in both transactions that previously conflicted with cancellation. App snooze can follow a fired child and can select a completed firing when a newer generation is still pending. I found one minor weakness in the new concurrency test.

## New findings

**MINOR — The concurrency test can release its gate on an unrelated lock wait.** `apps/server/src/scheduler/scheduler-push.integration.test.ts:2233` counts every active session waiting for a lock in the test database. If another transaction is already waiting, the helper can return before the complete or snooze request reaches the scheduler’s job lock. The test then loses the interleaving it is meant to verify. Capture the scheduler transaction’s backend PID at the gate and require it to appear in `pg_blocking_pids` for the expected waiter. `apps/server/src/auth/auth.integration.test.ts:575` has an existing example.

## Round-two findings and fix brief

| Finding or brief item | Status | Evidence |
|---|---|---|
| Prepare and outcome can deadlock with cancellation or snooze. Brief item 1, both reviews. | Resolved | Prepare reads the job ID without locking, takes `FOR SHARE SKIP LOCKED` on the job, then locks and rechecks the delivery. Prepare-time finalization runs after that transaction releases its locks. Outcome takes `FOR UPDATE` on the job before the fenced delivery update. The regression covers both phases against both complete and snooze, plus an already-locked job. `apps/server/src/scheduler/scheduler.ts:528`, `:768`, `:894` |
| A newer pending generation hides a completed firing. Brief item 2, GPT. | Resolved | Future roots do not outrank fired candidates. The regression changes a reminder offset through the API, snoozes the completed generation, and checks that the future generation stays pending at its original time. `apps/server/src/scheduler/scheduler-push.integration.test.ts:1952` |
| App snooze cannot snooze again after the first child fires. Brief item 2, Claude N-2. | Resolved | The lookup locks successive children and evaluates the chain tail. The regression fires the first child, creates exactly one second child, then checks that an immediate replay returns that child. The API contract was updated. `apps/server/src/tasks/service.ts:2187`, `apps/server/src/scheduler/scheduler-push.integration.test.ts:2039`, `docs/api.md:75` |
| A job with both accepted and expired deliveries can finish as `expired`. Claude N-3. | Open, prior MINOR outside the brief | Finalization still chooses `expired` when any delivery failed with that error, including when another delivery was accepted. `apps/server/src/scheduler/scheduler.ts:907` |
| The handled-job claim branch lacks a log and counter. Brief item 3, Claude N-4. | Resolved | The branch counts rows actually closed, logs that count with job and task IDs, and increments `handledJobs`. The regression checks the structured log, summary count, and terminal delivery history. `apps/server/src/scheduler/scheduler.ts:332`, `apps/server/src/scheduler/scheduler-push.integration.test.ts:2532` |

## Round-one findings and fix brief

For findings outside this round’s diff, the evidence below carries forward the round-two review.

| Prior finding | Status | Evidence |
|---|---|---|
| Stale outcomes overwrite accepted deliveries | Resolved | The outcome fence still requires `sending` and the prepared attempt number. The two-worker regression checks the accepted row after the older worker returns. |
| Overdue recovery sends after the one-hour cutoff | Resolved | Claim and prepare both enforce expiry. The recovery regression checks zero sends and preserved terminal history. |
| A delayed sibling can mint a usable token after snooze | Resolved | Snooze persists `handled_at`, invalidates tokens, and closes unfinished deliveries. The delayed-sibling regression checks token issuance and task effects. |
| App snooze without `jobId` is not idempotent | Resolved | An immediate replay returns the same unfired child. Tests cover explicit and omitted IDs, multiple generations, and a second firing. |
| App snooze can move a future reminder earlier | Resolved | A future pending source with no eligible firing returns `409 not_fired`. Both request forms have coverage at `apps/server/src/scheduler/scheduler-push.integration.test.ts:1891`. |
| DNS can exceed the total send deadline | Resolved | Resolution is bounded by the send deadline, and transport receives the remaining time. Provider tests cover a stalled lookup and a subsequent send. |
| IPv6 documentation addresses pass outbound validation | Resolved | The classifier excludes the reserved prefix. Its test table covers the boundaries and adjacent addresses. |
| The hardened service cannot read the configured VAPID key | Resolved | The module uses `LoadCredential`. The VM test supplies an owner-read-only key and checks scheduler health. |
| Schema documentation and supporting indexes are missing | Resolved | The model records active-endpoint uniqueness, retained subscription history, the delivery reference, and unique snooze children. The migration and schema include both requested foreign-key indexes. |
| Cancelled jobs retain unfinished deliveries | Resolved | Cancellation closes pending and sending deliveries in the same transaction. The new job-first locking also resolves the concurrency qualification from round two. |
| A progressing scheduler tick can report stalled | Resolved | Per-batch and per-delivery heartbeats feed health reporting. The fake-clock test distinguishes progress from a stall. |
| The reassignment assertion passes for a missing historical row | Resolved | The test requires exactly one historical row with the original ID and exact revocation time. |
| Retries issue a token per attempt | Open, prior MINOR outside the brief | Each prepared attempt still calls `issueActionTokenInTx`. Job-level invalidation covers sibling tokens. |
| Restart and staleness coverage is incomplete | Partially resolved, prior MINOR outside the brief | Reclaim, overdue recovery, and overlapping mutations have coverage. The new prepare gate runs after the job lock is held. Cancellation winning between candidate selection and prepare, an isolated job-lease predicate mutation, and a stale token from another reminder after advancement remain uncovered. |

## Verification

Reviewed `d41d39d..4fe4a27`, the five-file delta since the round-two reviews. Traced lock acquisition, attempt fencing, snooze selection, and handled-job accounting against the brief. The task report contains the requested fix summary and records one implementation commit per brief item.

Both `git diff --check d41d39d..HEAD` and `git diff --check origin/main...HEAD` passed. No tracked files changed during review. The head-specific orchestrator evidence records 422 core, 6 web, and 343 server tests passing and a clean `drizzle-kit check`. Those are orchestrator results. GitHub CI was pending when that evidence was recorded.

VERDICT: APPROVE