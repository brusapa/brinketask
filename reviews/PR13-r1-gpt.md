# Review of PR #13 by GPT-6 Codex

The scheduler uses `SKIP LOCKED` for job claims, hashes action tokens, and pins outbound connections to validated addresses. The main correctness gap is what happens **after a lease changes hands**. A worker that has lost its lease can still overwrite another worker’s accepted delivery. There are also gaps in late-delivery expiry, snooze idempotency, and the outbound deadline.

## BLOCKING

- **A stale worker can overwrite an accepted delivery.** `apps/server/src/scheduler/scheduler.ts:583` — Every provider outcome updates the delivery by ID alone. If worker A pauses, worker B can reclaim the expired lease and record acceptance. A can then resume with a retryable result and change that same row back to `pending`. If the job is still dispatching, the accepted delivery can be sent again. If the job is already done, the pending row is stranded. Fence every outcome update with `status = 'sending'` and the attempt number or a unique claim ID. Apply subscription updates and job finalization only when that conditional update succeeds. Add a two-worker test that releases A’s result after B has committed and asserts the exact send count and final state.

## IMPORTANT

- **Recovery sends notifications past the one-hour cutoff.** `apps/server/src/scheduler/scheduler.ts:298` — An overdue `dispatching` job expires only when it has zero delivery rows. Normal claiming creates those rows in the same transaction, so a shutdown immediately after claiming can result in a notification being sent hours later. Preserve terminal delivery history, expire the unfinished work, and log the discard. Extend the restart test with an existing unsent delivery and a clock advanced beyond one hour. Assert zero provider requests.

- **A snoozed notification can acquire a new, usable sibling token.** `apps/server/src/scheduler/scheduler.ts:524` — Device A can snooze while device B’s delivery is waiting for retry. Snooze marks existing tokens used, but the source job stays `dispatching` and the task version stays unchanged. B’s retry then mints a fresh token that can successfully **complete** the task after A already handled the notification. Record the handled state durably under the job lock and consult it when preparing subsequent deliveries and consuming tokens. Test a successful snooze followed by another device’s delayed retry and complete action. The second action must have zero task effects.

- **App snooze is not idempotent when `jobId` is omitted.** `apps/server/src/tasks/service.ts:2053` — The second request selects the job with the latest `fire_at`, which can be the pending child just created by the first request. It snoozes the child again and returns a second success. The concurrent app test supplies `jobId`, so it misses the documented optional-ID path. Resolve requests to a stable source firing, or require its ID and update the API contract. Also recognize an existing child before rejecting a source cancelled by its first snooze. Test both request forms for one child and one `already_handled` response.

- **DNS resolution is outside the total send timeout.** `apps/server/src/push/web-push-provider.ts:250` — The provider awaits resolution before starting either timer. A stalled resolver therefore holds up the sequential scheduler, even after the advertised ten-second deadline. Start the deadline before resolution, return a retryable timeout when it expires, and pass only the remaining time to the transport. Add a test with an unresolved lookup and assert that the next delivery can proceed.

- **The IPv6 policy accepts a reserved documentation range.** `apps/server/src/push/outbound-policy.ts:114` — The special-purpose exclusions omit the RFC 9637 documentation prefix. A direct call to the production classifier returned `false` for `isDisallowedIp` on an address in that range. Cover the range in the classifier and add boundary cases to the address table.

## MINOR

- **The reassignment test passes if the historical subscription was deleted.** `apps/server/src/scheduler/scheduler-push.integration.test.ts:1116` — `aliceOldRow?.revoked_at` evaluates to `undefined` for a missing row, which passes `.not.toBeNull()`. Assert exactly one historical row with the original ID and the expected revocation timestamp.
- **The data model still specifies global endpoint uniqueness.** `DATA-MODEL.md:139` — Migration 0003 enforces uniqueness only among active endpoints. That supports reassignment while retaining delivery history, but the binding model should say so. Update the model to describe the partial unique index and the retained revoked row.

## What I verified

- `git diff origin/main...HEAD` and `git diff --check origin/main...HEAD` — Inspected the implementation, tests, migration, configuration, NixOS changes, and report. The whitespace check passed. `git status --short` was clean.
- `node --input-type=module` — Ran focused checks against the production outbound-policy module. The reserved IPv6 documentation address was accepted, and an injected unresolved DNS lookup was still pending after 10.1 seconds. Neither check sent a push request.
- Traced the origin middleware, foreign-resource 404 checks, atomic token consumption, send-time task version, shared snooze calculation, VAPID key-pair validation, private-key `_FILE` handling, and NixOS settings restrictions. The restart test checks exact counts for a seeded accepted delivery and an expired sending lease. It does not exercise two live workers returning outcomes in reverse order.
- `.review-evidence.md` was absent. The PR report records 753 passing tests, successful typecheck, lint and builds, 25 passing flake checks, and two restart-test mutations. Those results are author-reported. A targeted scan of added lines found no private-key PEM markers or absolute home paths.

VERDICT: CHANGES_REQUESTED