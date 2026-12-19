# Review of PR #36 by Claude Opus 5.5

## Summary

PR #36 adds four things:
- a caller-scoped notification report at `GET /api/v1/notifications/report`;
- body-click telemetry at `POST /api/v1/notification-clicks`, plus a Service Worker hook that calls it;
- migration 0008: `first_attempt_at`, a partial unique index that allows one active action token per delivery, and a `(user_id, fire_at)` index;
- the issue #14 items: one token per (job, subscription), the `done`/`expired` rule for jobs with mixed delivery sets, extra test seams and a `pg_blocking_pids` lock-wait gate, the snooze tie-break docs, and `LoadCredential` for the remaining `*_FILE` secrets.

Most of it is solid:
- **Report authz:** every query filters on `reminder_jobs.user_id = caller`, inside one `REPEATABLE READ READ ONLY` snapshot, and the two-user isolation tests cover both new routes.
- **Click endpoint:** it is authenticated by a 256-bit token, keeps the same optional-Origin CSRF model, takes locks in order (job `FOR SHARE`, then delivery `FOR UPDATE`) and is idempotent per delivery. It never consumes `used_at`, and `credentials: 'omit'` keeps the cookie out of the Service Worker call.
- **Migration 0008:** the dedup keeps the newest unused token per delivery, leaves used rows alone, and the index and upgrade paths are tested.
- **NixOS wiring:** correct. Credential names are derived, environment values are rewritten to `/run/credentials/brinketask.service/<name>`, and store paths, path literals and relative paths are rejected. `DATABASE_URL_FILE` together with `createLocally` is rejected, and the VM test uses a root-owned `0400` file.

One reporting gap blocks the SPEC §9 exit criterion. A device whose notification was thrown away (late by more than 1 h) disappears from every count whenever another device of the same job was accepted. I confirmed this against a real PostgreSQL database. The response also mixes per-job and per-delivery counts without saying which is which.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Expired deliveries in `done` jobs are missing from the counts, and count units are undocumented** (`apps/server/src/push/report.ts:192`, `apps/server/src/push/report.ts:165`, `docs/api.md:144`)
   - **Problem:** With the new mixed-set rule, a job with one `accepted` delivery and one `failed/expired` delivery ends as `done`. `counts.expired` counts only jobs with `status = 'expired'`. `expired_deliveries` is computed but only added to `eligibleCount`, and `failed` excludes `error = 'expired'`. So the thrown-away notification shows up in none of `failed`, `gone` or `expired`.
   - **Reproduction:** a temporary copy of the integration test, seeded with one job `done` with one `accepted` delivery at +5 s and one `failed`/`expired` delivery. It returned `counts = { scheduled: 1, accepted: 1, failed: 0, gone: 0, expired: 0, … }` and `latency = { within60sCount: 1, eligibleCount: 2, slaMet: false }`. The report says the SLA failed but no count explains why.
   - **Why it matters:** SPEC §9 asks for a report that "separates scheduled / accepted by the provider / discarded (expired)". On a two-device setup that is exactly the case this misses.
   - **Mixed units:** `scheduled`, `expired`, `cancelled`, `clicked` and `actioned` count jobs, while `accepted`, `failed` and `gone` count deliveries. `accepted > scheduled` is normal with two devices, and none of this is documented for the T13b UI.
   - **Fix:**
     - Add a per-delivery `expiredDeliveries` count (in `counts` and in `daily`), or make `expired` count deliveries and add `expiredJobs` for jobs dropped at claim time with zero deliveries.
     - Document in `docs/api.md` and in the core schema JSDoc which fields count jobs and which count deliveries.
     - Add the mixed-set case to the seeded fixture.

### MINOR

2. **Stale actions are counted as "actioned"** (`apps/server/src/push/action-tokens.ts:258`)
   - On the `stale` path, `markSiblingsAndDelivery()` still writes `action = params.action` on the delivery, so the report counts e.g. `actionedByAction.complete` even though nothing was applied.
   - The write already existed, but this PR makes it visible in user-facing numbers.
   - Fix: on `stale`, only invalidate sibling tokens and optionally set `clicked_at`, leaving `action` null. Alternatively, store an outcome so the report can exclude stale actions. Add a test either way.

3. **Two time-zone databases decide the civil days** (`apps/server/src/push/report.ts:146`, `apps/server/src/push/report.ts:269`)
   - The range bounds come from Temporal (ICU tzdata), but jobs are grouped into days by PostgreSQL `AT TIME ZONE` (PostgreSQL's tzdata). Totals are summed only over the expected day keys.
   - If the two tzdata versions disagree, a job inside the range can land in a day key outside `[from, to]`. It would then be silently dropped from the totals.
   - A zone that Temporal accepts but PostgreSQL does not know turns the endpoint into a 500.
   - Fix: compute the day-boundary instants in Temporal and group in SQL against them, e.g. `unnest(${bounds}::timestamptz[])` with `width_bucket`. Or compute the totals without going through the daily keys.

4. **Replacing the token on retry can break buttons on a notification that did arrive** (`apps/server/src/push/action-tokens.ts:60`)
   - `retryable` outcomes such as `timeout` and `connection_closed` are ambiguous: the push service may already have accepted the earlier payload.
   - Deleting that payload's unused token means the action buttons on the shown notification return `401 invalid_token`.
   - This is an acceptable trade-off for issue #14, but it is not documented.
   - Fix: note it in `DATA-MODEL.md` and `docs/api.md`. Optionally have the Service Worker fall back to opening the app on `401`.

5. **A job can count as both clicked and actioned** (`apps/server/src/push/report.ts`, `any_clicked` / `any_actioned`)
   - `clicked` and `actioned` are computed per delivery and then OR-ed per job. If device A body-clicks and device B presses an action, the same job counts in both.
   - This is fine if intended, but it should be stated in `docs/api.md` next to the unit clarification from finding 1.

## Acceptance criteria check

| Criterion | Status |
| --- | --- |
| Data for due / first attempt / accepted / final status, and clicked/actioned per job | Met (`first_attempt_at`, `sent_at`, `clicked_at`/`action`) |
| Lightweight click `POST`, idempotent per job+device | Met |
| Report endpoint: caller-only, default 14 days, max 90, profile-zone civil days | Met (see finding 3 on robustness) |
| Counts: scheduled / accepted / failed vs gone / expired / cancelled / clicked / actioned by action | **Partial**: expired deliveries in mixed-set jobs are missing (finding 1) |
| p50 / p95 / max latency and the 60 s share excluding OS/browser failures; daily series | Met |
| Strict Zod schema in core; indexes; EXPLAIN on ≥ 10,000 rows | Met (12k jobs / 23.4k deliveries in the REPORT) |
| Issue #14: one token per (job, subscription), mixed-set rule, test seams, `pg_blocking_pids` gate, tie-break docs, `LoadCredential` | Met |
| Tests: every status, the 60 s rule, gone exclusion, isolation, range validation | Met, except no mixed-set fixture |
| Docs and REPORT | Met (unit clarification needed) |

## What I verified

- `git diff origin/main...HEAD`: read the full changes to:
  - the report, routes, action tokens and scheduler;
  - migration 0008, schema and core schemas;
  - the Service Worker logic, the NixOS module and its tests;
  - the docs and the REPORT.
- Error strings used by the scheduler and the provider, to check how `failed`/`gone` and lifecycle closures are classified. `subscription_revoked` is stored as `gone`, and `max_attempts_exceeded` as `failed`. Both are correct.
- `.review-evidence.md`: the orchestrator's `quality` check passed. Following the verification policy, I did not rerun the full suite, `nix flake check`, smoke or e2e.
- `nix develop -c pnpm install --frozen-lockfile --prefer-offline` and core build: OK.
- Targeted reproduction: a temporary copy of `notification-report.integration.test.ts` with one extra case, run with `vitest -t REPRO` against a throwaway private-socket PostgreSQL.
  - Result: 1 passed. The output confirmed finding 1 (`expired: 0`, `failed: 0`, `eligibleCount: 2`, `slaMet: false`).
  - The same file without the filter also ran the six existing report tests: 7/7 passed.
  - I deleted the temporary file afterwards; `git status` is clean apart from the existing untracked evidence file.

VERDICT: CHANGES_REQUESTED
