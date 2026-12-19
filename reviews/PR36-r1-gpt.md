# Review of PR #36 by GPT-6

## Summary

The report scopes both queries to the authenticated user’s jobs and reads them in one consistent snapshot. Migration 0008 has upgrade coverage, the NixOS credential wiring has evaluation and VM coverage, and CI passed. Changes are needed for retry-token validity, the SLA calculation, and the accuracy of click telemetry.

## IMPORTANT

1. **Retries invalidate tokens already delivered to a device.** `apps/server/src/push/action-tokens.ts:59` deletes the previous unused token before issuing the next attempt’s token. If the provider accepted the first send but its response was lost, retry preparation invalidates the notification already on screen. If the retry then fails, both clicking and acting on that visible notification return `401`. The retry test at `apps/server/src/scheduler/scheduler-push.integration.test.ts:2797` explicitly expects this invalidation. Reuse one bearer token across attempts for the same delivery, preserve hash-only database storage and sibling invalidation, and test that the first payload still works after an ambiguous send outcome and a failed retry.

2. **Cancelled jobs can change the SLA result.** `apps/server/src/push/report.ts:200` includes fast acceptances in the numerator and accepted or provider-failed deliveries in the denominator regardless of the parent job’s status. A two-device job can have one terminal delivery and one pending retry when a task edit cancels it. A slow acceptance on the first device then makes `slaMet` false even though the API contract excludes cancelled jobs. Filter both SLA sums by job status while preserving the historical delivery counts. Add a cancelled fixture with a terminal delivery and a cancelled sibling.

3. **A later action erases a recorded body click from the report.** `apps/server/src/push/report.ts:176` requires `action IS NULL` to count a click. If the same delivery records a body click and then an action, its `clicked_at` survives, but its job disappears from `counts.clicked` and the daily click series. In the opposite order, the action already populated `clicked_at`, so the first body click returns `already_recorded`. Store body-open telemetry independently from action telemetry and test both event orders on the same delivery. The current integration fixture clicks one device and actions another, which misses both cases.

4. **Failed navigation is reported as an app open.** `apps/web/src/sw/logic.ts:63` starts the telemetry POST before navigation succeeds. A targeted call to `handleClick` with a rejecting `open` produced one POST and zero notification closes. This records the browser failure as a successful open and leaves the notification available to retry. Start navigation immediately, then close the notification and send best-effort telemetry after navigation succeeds. Add a rejected-navigation case alongside the offline-telemetry test.

## MINOR

1. **Valid query dates can produce a database error.** `apps/server/src/push/report.ts:136` serializes Temporal instants directly for PostgreSQL. The shared validator accepts `0000-01-01`, and a report ending `9999-12-31` in UTC produces an exclusive upper bound in year 10000. PostgreSQL 18.7 rejected both resulting timestamp strings in a targeted check. Validate the computed bounds and return a documented `400`, or encode the full supported range for PostgreSQL. Cover both ends, including bounds derived from a `to`-only request.

## Verification

- `git diff origin/main...HEAD`, the task brief, the implementation report, and `gh issue view 14 --comments` were used to trace the deliverables. The diff includes strict core schemas, caller-isolation and range tests, DST coverage, the mixed-delivery finalization rule, cancellation and lease-reclaim seams, scheduler-PID lock gating, stale-token coverage, and the snooze-chain tie-break documentation. The report includes both query plans over 23,400 deliveries.
- `gh pr checks 36` reported `nix flake check` passed. The root evidence matches reviewed head `e2c1b68` and records a passing independent quality build covering typecheck, lint, tests with PostgreSQL, and build. The implementation report also records a passing Drizzle check. I used that evidence for the full-suite criteria.
- A foreground Node harness exercised the changed service-worker handler with rejected navigation. A foreground PostgreSQL single-user session confirmed both timestamp-cast failures.
- `git diff --check origin/main...HEAD` passed. `git log` showed seven Conventional Commits, and `git status --porcelain --untracked-files=no` showed a clean tracked checkout.

VERDICT: CHANGES_REQUESTED
