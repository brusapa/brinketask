# Review round 3 of PR #13 by Claude Opus 5.5

## Scope

- **Previous round:** `reviews/PR13-r2-claude.md` and `reviews/PR13-r2-gpt.md`, both committed in `d41d39d`.
- **New changes reviewed:** `d41d39d..4fe4a27`, four commits touching five files:
  - `apps/server/src/scheduler/scheduler.ts`
  - `apps/server/src/tasks/service.ts`
  - `apps/server/src/scheduler/scheduler-push.integration.test.ts`
  - `docs/api.md`
  - `tasks/P1-T3-scheduler-push.REPORT.md`
- **Not re-reviewed:** code that did not change since round 2.

## 1. Status of previous findings and brief items

| # | Item (source) | Status | Evidence |
|---|---|---|---|
| 1 | Lock-order deadlock between the scheduler and snooze/cancel (Claude N-1, GPT I-1, brief item 1) | **Resolved** | See "Item 1 details" below. |
| 2 | App snooze source selection without `jobId` (Claude N-2, GPT I-2, brief item 2) | **Resolved** | See "Item 2 details" below. |
| 3 | Log the `job_handled` claim branch (Claude N-4, brief item 3) | **Resolved** | `scheduler.ts:307-340`: the update now uses `.returning()`. An `info` log records `jobId`, `taskId` and `closedDeliveries`, with no title or endpoint. `handledJobs` is added to `SchedulerTickSummary` and to every zero-summary return. The test asserts the counter, the log fields and that the task title is absent from the log. |
| N-3 | Job marked `expired` although another device accepted (Claude r2 MINOR) | **Not addressed** (not in the brief) | `finalizeJobIfAllDeliveriesTerminal` is unchanged. Still cosmetic, with no functional effect. Carried as MINOR. |
| m-5 / m-7 | Token issued per attempt; partial restart/staleness tests (r1 MINORs, carried in r2) | **Unchanged** (not in the brief) | Still harmless, as assessed in round 2. |

### Item 1 details

**Prepare** (`scheduler.ts:528-604`):
- It first reads `job_id` without a lock.
- It then locks the job `FOR SHARE SKIP LOCKED` and returns `skip` if the job is locked.
- Only then does it lock the delivery `FOR UPDATE SKIP LOCKED`, filtered on both `id` and `job_id`.
- It re-checks the terminal state, retry time, lease, job status, `handled_at`, expiry and attempt cap.
- The claim `UPDATE` is now also fenced on `attempts`.
- Finalisation is moved to a separate transaction, `finalizeJobInTx` (`:894-905`), which locks the job `FOR UPDATE SKIP LOCKED` and only acts on `dispatching` jobs. This also removes the SHARE → exclusive lock upgrade that two concurrent prepares could otherwise deadlock on. If that lock is skipped, the existing `finalizeCompletedJobs` sweep still finalises the job.

**Outcome** (`:768-780`) locks the job `FOR UPDATE` before the fenced delivery update, the lease extension and finalisation.

**Cross-check against the other paths.** None of them can now form a cycle with the scheduler:
- Cancel (`reminder-jobs.ts:107-119`) goes job `UPDATE` → deliveries.
- Snooze (`service.ts:1986-2010`) goes job → tokens → deliveries.
- Token consumption (`action-tokens.ts:160-215`) goes job `FOR UPDATE` → tokens → delivery.
- The claim path goes job → deliveries.
- Prepare never waits on the delivery lock (it uses `SKIP LOCKED`).

**Test.** A two-connection test gated by promises and a `pg_stat_activity` lock-wait probe (no sleeps) covers:
- prepare + complete;
- prepare + snooze;
- outcome + complete;
- outcome + snooze;
- the `SKIP LOCKED` skip case.

It asserts exact final states: delivery `failed/job_cancelled` or `failed/job_handled` versus `accepted/attempts=1`, job status and `handled_at`, exactly one child, and tokens used. I traced each interleaving by hand, and the expected states match the code. Integration files run serially (`fileParallelism: false`), so the lock-wait probe cannot be fooled by another test file.

### Item 2 details

**Root lookup and chain walk** (`service.ts:2133-2252`):
- Root firings for the occurrence are locked `FOR UPDATE`, ordered by id.
- Each chain is walked link by link with `FOR UPDATE`. `snoozed_from_job_id` has a partial unique index, so `limit(1)` is exact.
- The tail of each chain decides the outcome:
  - a fired tail becomes a snooze candidate;
  - an unfired pending child becomes an `already_handled` candidate;
  - an unfired root sets `hasFuturePendingSource`.
- The most recent candidate wins. If there is no candidate, the call returns `409 not_fired` when `hasFuturePendingSource` is set, and `stale_occurrence` otherwise.
- The `jobId` path keeps its round-2 semantics.

**Tests:**
- Multi-generation case: gen1 `done` plus a future gen2 snoozes gen1, and the repeat returns `already_handled`.
- Chain case: root → C1 → C1 fires → a concurrent double snooze yields exactly one C2 (`['already_handled','snoozed']`) → a repeat points at C2.
- The old "never snoozes the child" assertion is reworded and still holds before C1 fires.
- The existing `not_fired` tests are unchanged.

**Docs:** `docs/api.md:75` is updated.

## 2. New findings (delta `d41d39d..4fe4a27`)

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

**R3-1. When chains of different generations coexist, ranking can prefer a "fired" pending root over an outstanding snooze child.**
- **Where:** `service.ts:2213-2237`
- **What happens:** an `already_handled` candidate is ranked by its parent's `fireAt`. Take the multi-generation test setup:
  - gen1 is `done` and has a pending child C1 at 06:25;
  - gen2 is a root whose `fire_at` (06:10) has passed, but the scheduler has not claimed it yet.
- A repeat app snooze then snoozes gen2 instead of returning `already_handled`, which leaves two outstanding snooze children.
- **Impact:** this follows the brief's literal rule ("latest fired job"), and both chains are legitimately independent. In practice it only arises in the window before the scheduler claims gen2.
- **Fix (optional):** document this tie-break in `docs/api.md`. Alternatively, prefer an outstanding `already_handled` candidate whose child `fire_at` is later than the competing snooze candidate.

**R3-2. Carried from round 2: N-3 (`expired` despite an `accepted` sibling) remains open.**
- **Fix:** as in round 2, use `done` when any delivery is `accepted`, and document the rule in DATA-MODEL.

**Other observations (no action needed):**
- The `testHooks` option is production-visible but optional. It is documented as test-only, and when unset it costs only an `await undefined`.

## What I verified

- Read both round-2 reviews and the round-2 fix brief, then `git diff d41d39d..HEAD` for every changed file.
- Read the full current prepare, outcome, `finalizeJobInTx` and claim `job_handled` branch, and the no-`jobId` and `jobId` branches of `snoozeReminder`.
- Mapped every lock acquisition across:
  - `reminder-jobs.ts` (cancel);
  - `service.ts` (`snoozeFromJobInTx`, chain walk);
  - `action-tokens.ts` (consume);
  - the scheduler's claim, prepare, outcome and finalisation paths.
- Found no remaining job/delivery order inversion, and no lock upgrade from a shared lock held across two concurrent prepares.
- Confirmed `reminder_jobs_snoozed_from_job_id_key` is unique on `snoozed_from_job_id` (partial: `IS NOT NULL`), so each job has at most one child and the chain walk is linear.
- Traced the four gated interleavings and the skip case in the new concurrency test against the code paths, and checked that every asserted final state is the one the code produces.
- Reviewed the multi-generation, chain and handled-log tests, the REPORT "Fix round 2" section and the `docs/api.md` wording.
- `apps/server/vitest.config.ts` sets `fileParallelism: false`.
- `.review-evidence.md` (not re-run, per policy) reports:
  - quality check PASS (core 422, web 6, server 343);
  - `drizzle-kit check` OK;
  - `git diff --check` and the path/secret greps clean.
- `gh pr checks 13` still showed `nix flake check` as pending when I checked.
- I did not run Postgres integration tests (no local database; the test pod is excluded by policy).

VERDICT: APPROVE
