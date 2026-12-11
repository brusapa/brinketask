# Review round 2 of PR #13 by Claude Opus 5.5

## Scope

- **Previous round:** `reviews/PR13-r1-claude.md` and `reviews/PR13-r1-gpt.md`, both at `c8677a4`.
- **New changes reviewed:** `c8677a4..7d5b23d`, 13 commits across 22 files:
  - `scheduler.ts`, `health.ts`, `action-tokens.ts`
  - `web-push-provider.ts`, `outbound-policy.ts`
  - `tasks/service.ts`, `tasks/reminder-jobs.ts`
  - migration 0003, `schema.ts`, `DATA-MODEL.md`, `docs/api.md`, `docs/deployment.md`
  - the Nix module and tests, the new integration and unit tests, and the REPORT.
- **Not re-reviewed:** code that did not change since round 1.

## 1. Status of previous findings and brief items

| # | Item (source) | Status | Evidence |
|---|---|---|---|
| 1 | Fence delivery outcome updates (GPT BLOCKING) | **Resolved** | `scheduler.ts:703-707`: every outcome `UPDATE` is fenced on `id`, `status='sending'` and `attempts = prepared.attempts`. A reclaim increments `attempts` (`scheduler.ts:~651`). Subscription updates and job finalisation run only when `updated.length > 0`, and a stale result is logged and discarded. The two-worker test (`scheduler-push.integration.test.ts:1292`) gates worker A's provider, lets B reclaim and accept, then releases A with a 503. It asserts the send count is 2, the delivery is `accepted` with `attempts=2`, the subscription is untouched and the job is `done`. |
| 2 | Overdue recovery respects the 1 h cutoff (GPT I-1, Claude m-2) | **Resolved** (one MINOR note below) | **Claim path** (`scheduler.ts:333-401`): unfinished deliveries (`pending`, or `sending` with an expired lease) become `failed`/`expired`. Terminal rows are kept. The job becomes `expired` and the discard is logged with only the id and the overdue age. **Send-time path** (`scheduler.ts:~562-583`): the same cutoff is checked in `processOneDelivery`. Covered by the test at `:1400`. |
| 3 | A snoozed notification must not hand out usable tokens (GPT I-2) | **Resolved functionally**, but it adds a lock-order problem (see N-1) | `reminder_jobs.handled_at` is added in 0003. It is set under the job lock by snooze (`service.ts:~1985`) and by notification complete (`action-tokens.ts:~263`). Snooze closes `pending`/`sending` deliveries as `job_handled`, the scheduler checks `handledAt` in both the claim and prepare paths, and token consumption re-checks it (`action-tokens.ts:220`). Covered by the test at `:1621`. |
| 4 | App snooze idempotent without `jobId` (GPT I-3) | **Resolved for idempotency**, but it adds a functional regression (see N-2) | Without `jobId` the source is now the canonical root job (`snoozed_from_job_id IS NULL`) of the current occurrence. An existing non-cancelled child returns `already_handled`. Covered by the test at `:1789`. |
| 5 | App snooze never moves a not-yet-fired job earlier (Claude m-3) | **Resolved** | `service.ts:~2149`: a `pending` job with `fire_at > now` returns 409 `not_fired`. Documented in `docs/api.md:75`. Covered by the test at `:1890`, with and without `jobId`. |
| 6 | DNS resolution inside the send deadline (GPT I-4) | **Resolved** | `web-push-provider.ts:251-274`: the deadline starts before resolution. Resolution races a `totalTimeoutMs` timer (unref'd and cleared), a late rejection is swallowed, and only the remaining time goes to the transport (`:308-327`). Two new unit tests cover this. |
| 7 | IPv6 documentation range `3fff::/20` (GPT I-5) | **Resolved** | `outbound-policy.ts:121`. The address table covers the first, an inside and the last address, plus `3ffe:ffff:…` and `3fff:1000::` as the neighbours outside. |
| 8 | NixOS `vapidPrivateKeyFile` (Claude I-1) | **Resolved** | `module.nix:261` uses `LoadCredential = [ "vapid-private-key:<path>" ]`, and the environment points at `/run/credentials/brinketask.service/vapid-private-key`. The VM test generates a P-256 key pair at boot as root `0400`, asserts `PrivateUsers=yes`, waits for `scheduler.status == "ok"`, and checks the private key never reaches the journal. Module-eval tests are updated, and so is the deployment doc. |
| 9 | DATA-MODEL and FK indexes (Claude m-4, GPT m-2) | **Resolved** | The `DATA-MODEL.md` diff covers the partial unique active endpoint (retained revoked rows), `delivery_id` with CASCADE, the partial unique `snoozed_from_job_id` and `handled_at`. Migration 0003, `schema.ts` and the snapshot now have `notification_action_tokens_delivery_id_idx` and `notification_deliveries_subscription_id_idx`. |
| 10 | Cancelled jobs close their deliveries (Claude m-6) | **Resolved functionally**, but see N-1 | `reminder-jobs.ts:104-136`: `failed`/`job_cancelled` is set for `pending`/`sending` deliveries in the same transaction. Covered by the test at `:1533`. |
| 11 | healthz heartbeat (Claude m-8) | **Resolved** | `recordProgress()` runs per claim batch, per delivery and after finalisation. `health.ts:53` uses `lastProgressAt ?? lastTickAt ?? startedAt`. A hang still stops the heartbeat. Covered by the test at `:1951`. |
| 12 | Tighten the reassignment test (GPT m-1) | **Resolved** | `eed7c1d` asserts exactly one historical row with the original id and `revoked_at == 07:05Z`. |
| C-5 | Token per attempt (Claude m-5) | Not in the brief; still per attempt | Harmless: siblings are invalidated by job. |
| C-7 | Test gaps (Claude m-7) | Not in the brief; partly covered | The new fencing, recovery and handled tests cover the main paths. |

## 2. New findings

### BLOCKING
None.

### IMPORTANT

**N-1. The new delivery-closing updates take locks in the reverse order to the scheduler, so concurrent transactions can deadlock.**

- **Where:**
  - `apps/server/src/tasks/service.ts:2010-2022` (snooze)
  - `apps/server/src/tasks/reminder-jobs.ts:117-135` (`cancelPendingReminderJobs`)
  - versus `apps/server/src/scheduler/scheduler.ts:498-533` (prepare) and `scheduler.ts:703-785` (outcome)

**The order mismatch.**
- `action-tokens.ts:69-72` documents the global lock order as task → `reminder_jobs` → tokens → `notification_deliveries`.
- In this round, snooze (app and notification) and `cancelPendingReminderJobs` started updating `pending`/`sending` deliveries **after** taking the job lock:
  - snooze takes it with `SELECT … FOR UPDATE`;
  - cancel takes it with `UPDATE reminder_jobs`.
- `cancelPendingReminderJobs` runs on every complete, edit and delete.
- The scheduler goes the other way: delivery first, then job.
  - In the prepare transaction it locks the delivery (`FOR UPDATE SKIP LOCKED`, `:503`), then blocks on the job (`FOR SHARE`, `:532`).
  - In the outcome transaction it updates the `sending` delivery (row lock), then `finalizeJobIfAllDeliveriesTerminal` updates `reminder_jobs` (`:70-74`).

**Concrete interleaving.**
1. The scheduler prepares device B's retry for job J and holds the lock on delivery D_B.
2. On device A, the user taps "Complete" or "Snooze". That transaction locks the task and then J.
3. The scheduler blocks on J's `FOR SHARE`.
4. The user transaction runs `UPDATE notification_deliveries … WHERE job_id=J AND status IN ('pending','sending')` and blocks on D_B.
5. This is a deadlock. After `deadlock_timeout`, Postgres aborts one side with `40P01`.

**Effect.**
- If the user's side is aborted, the complete, snooze or edit returns 500 and is not applied.
- For a notification action, the service worker will not retry.
- The window is short (both scheduler transactions take milliseconds). But it sits exactly at fire time on multi-device accounts, which is when users act.
- Before this round, these paths never touched non-terminal deliveries, so the risk is new.
- I could not reproduce this here (no Postgres available, and the test pod is excluded by policy). This is a lock-order analysis of the code.

**Fix.** Make the scheduler follow the global order:
- **Prepare:** read the delivery's `job_id` without a lock. Lock the job first (`FOR SHARE SKIP LOCKED`, returning `null` if skipped). Then lock the delivery `FOR UPDATE SKIP LOCKED` and re-check it.
- **Outcome:** `SELECT … FROM reminder_jobs WHERE id = jobId FOR SHARE` (or `FOR UPDATE`) before the fenced delivery `UPDATE`.

The claim path already goes job → delivery. Add an integration test that interleaves a held prepare or outcome transaction with a concurrent snooze or cancel and asserts both complete.

**N-2. App snooze without `jobId` can no longer snooze an occurrence a second time.**

- **Where:** `apps/server/src/tasks/service.ts:2088-2141`, `docs/api.md:75`

**What happens.**
- Without `jobId`, the source is always the root job (`isNull(snoozedFromJobId)`, `:2099`).
- The occurrence fires at 07:00 and the user snoozes +10 min, which creates child C1. C1 fires at 07:10 and the user snoozes from the app again.
- That second request resolves the root again, finds C1 (`done`, so not `cancelled`) and returns `200 already_handled` pointing at C1's old 07:10 `fireAt`. No new job is created and nothing fires again.
- The test at `:1822` even asserts this ("never snoozes the child!").
- No API exposes job ids to the client, so in practice the app always omits `jobId`. The app snooze is therefore one-shot per occurrence.
- This is a regression: before this round, the sequential re-snooze worked.

**Why it conflicts with the spec.**
- SPEC-MVP §Reminders allows snooze "from the app" without limiting how many times.
- The brief asked for "the most recent job that has actually FIRED": a fired C1 qualifies. Only an unfired pending child should mean "already handled".

**Fix.** Without `jobId`, resolve the root and then follow the `snoozed_from_job_id` chain to its last link, locking each link `FOR UPDATE` in chain order.
- If the last link is an unfired `pending` child (`fire_at > now`), return `already_handled` pointing at it. This keeps concurrent and repeat calls idempotent.
- If the last link has fired (`dispatching`/`done`, or `pending` with `fire_at <= now`), snooze it.

Add a test: root fires → snooze → C1 fires → app snooze without `jobId` returns `snoozed` and creates exactly one C2 → an immediate repeat returns `already_handled`.

### MINOR

**N-3. A job whose deliveries partly expired is marked `expired`, even when other devices accepted it.**
- **Where:** `scheduler.ts:70-74` and `finalizeCompletedJobs` (`:821-830`)
- **Example:** device A gets `accepted` at 07:00. Device B gets a long `Retry-After` and then expires at send time after 08:00. The job ends `expired`.
- **Why it matters:** DATA-MODEL says `done` "when all its sends have finished". The status is misleading but has no functional effect, because token handling does not look at job status.
- **Fix:** mark the job `expired` only when no delivery is `accepted`; otherwise use `done`. Either way, document the rule in DATA-MODEL.

**N-4. The `job_handled` branch in the claim path does not log anything or count in the tick summary.**
- **Where:** `scheduler.ts:287-312`
- **Fix:** add an `info` log with the job id and the number of closed deliveries, for parity with the expiry branch.

## What I verified

- Read `PR13-r1-claude.md`, `PR13-r1-gpt.md` and the round-1 fix brief, then `git log`/`git diff c8677a4..HEAD` for every changed file.
- Read in full the current `processOneDelivery`, `claimDueJobsBatch`, the outcome transaction, `executeNotificationAction`, `snoozeFromJobInTx` and `snoozeReminder`.
- Traced:
  - the fence through the reclaim, where `attempts` is incremented;
  - the expiry and `handled_at` paths in both the claim and prepare paths;
  - the snooze-chain behaviour against SPEC-MVP and DECISIONS;
  - lock order across the scheduler, snooze, cancel and token transactions.
- Read the new integration tests:
  - fencing at `:1292`;
  - recovery at `:1400`;
  - cancel at `:1533`;
  - handled at `:1621`;
  - idempotent snooze at `:1789`;
  - `not_fired` at `:1890`;
  - heartbeat at `:1951`.
- Also read the DNS deadline unit tests, the outbound-policy boundary table, the reassignment test diff, the Nix module and module-eval and VM test diffs, the migration, schema and DATA-MODEL diffs, and `docs/api.md` and `docs/deployment.md`.
- `.review-evidence.md` reports the following; I did not re-run any of it, per policy:
  - `git diff --check` clean, and the secret and path greps clean;
  - the quality check passing (core 422, web 6, server 339);
  - `drizzle-kit check` OK.
- I did not run Postgres integration tests: no local Postgres was available, and the test pod is excluded by policy. N-1 therefore rests on code analysis, not a reproduction.

VERDICT: CHANGES_REQUESTED
