# Review of PR #33 by GPT-6

## Summary

The profile update checks the version under a user row lock and recomputes pending jobs in the same transaction. The fixed-clock integration tests cover DST gaps and overlaps, the one-hour expiry boundary, both scheduler claim orderings, two-user isolation, and a 2,200-job update. Two correctness issues remain around reminders created with an implicit all-day time.

## IMPORTANT

1. **Existing reminders can move to a new default after upgrade.** `apps/server/drizzle/0007_user_preferences_version.sql:1` leaves pre-upgrade all-day reminders with `at_time IS NULL`, a value the old create path routinely stored. If the user changes their default from `06:00` to `09:00` and later changes zone, recomputation uses `09:00` for that existing reminder. Recurring advances can pick up the changed default too. Backfill these reminders with their owner’s effective default during migration, including reminders without a pending job. Add an upgrade test that changes the default and then the zone and checks the resulting `fire_at`.

2. **Retrying the same reminder creation can return `409 id_conflict`.** `apps/server/src/tasks/service.ts:509` resolves omitted `atTime` against the *current* default when comparing a retry with the stored reminder. A client that posts an explicit reminder ID at `06:00`, loses the response, and retries the identical payload after the default changes to `09:00` gets a conflict instead of the documented `200`. The comparison can also accept a different payload if an originally explicit time happens to match the current default. Persist the normalized create payload or its fingerprint, preserving whether the time was implicit, and use it in both retry paths. Test identical and different payloads across a preference change.

## MINOR

- **The API documentation promises at-most-once sending across a crash.** `docs/api.md:25` says there is at most one send per job and subscription. `apps/server/src/scheduler/scheduler.ts:98` documents a crash window after provider acceptance and before the database commit, when lease recovery can send again. Describe the narrower guarantee that a concurrent profile update cannot create a second delivery row, and retain the scheduler’s at-least-once semantics in the API docs and report.

## Verification

- `git diff origin/main...HEAD`, targeted source reads, and `git log --oneline origin/main..HEAD` confirmed the endpoint and lock changes, strict preference validation, six Conventional Commits, unchanged lockfile, and eight migrations matching the NixOS assertion. `git diff --check origin/main...HEAD` passed.
- A targeted `initdb` and `postgres --single` reproduction applied migration `0007` to a minimal pre-upgrade fixture with a null reminder time. After changing the profile default, the effective reminder time resolved to `09:00:00`. The new forward-only integration test creates its reminder with the post-upgrade code, so it misses this case.
- `.review-evidence.md` records a passing Nix quality check for reviewed HEAD `982e429`, covering typecheck, lint, unit and PostgreSQL integration tests, and build. The implementation report records a passing full flake check. I did not rerun the broad checks, smoke, or E2E.

VERDICT: CHANGES_REQUESTED