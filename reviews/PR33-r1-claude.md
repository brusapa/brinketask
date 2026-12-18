# Review of PR #33 by Claude Opus 5.5

## Summary

This PR adds `GET`/`PATCH /api/v1/me` with the full set of preferences and strict shared Zod schemas. It adds optimistic concurrency through a new `users.version` column (migration `0007`, and the NixOS migration count goes from 7 to 8). When the time zone changes, it recomputes pending floating and all-day reminder jobs in batches inside the same transaction. It also changes reminder creation so that an all-day reminder created without `atTime` stores the user's current default time ("snapshot") in the reminder row.

Most of the critical path is solid:
- **Lock order in PATCH:** `users FOR UPDATE`, then `reminder_jobs FOR UPDATE OF rj ORDER BY id`.
- **Scheduler race:** the scheduler claims jobs with `SKIP LOCKED`, and the batched updates only touch rows that are still `status = 'pending' AND handled_at IS NULL`. This closes the race in both orders.
- **Late-delivery rule:** the boundary matches the scheduler exactly (`fire_at < now − 60 min`, inclusive at 60 min).
- **DST:** handled through core's `computeReminderFireAt` with `compatible`.
- **Batching:** set-based `jsonb_to_recordset` batches of 1,000 rows, tested with 2,200 jobs.
- **Authz:** every recompute query is scoped by `rj.user_id`; 401 and CSRF are covered.
- **Concurrency:** concurrent PATCH returns 409, and the concurrency tests are deterministic.
- **Migration:** the migration and the count of 8 are consistent.

One important issue: the "only affects reminders created afterwards" guarantee does not hold for all-day reminders that already exist in deployed databases. I reproduced this against real Postgres.

## Findings

### BLOCKING
None.

### IMPORTANT

1. **A default-time change still applies retroactively to existing all-day reminders that have `at_time IS NULL`.**
   - **Where:** `apps/server/drizzle/0007_user_preferences_version.sql` (no backfill) and `apps/server/src/tasks/service.ts:3395`.
   - **Background:** before this PR, every all-day reminder created without `atTime` was stored with `at_time = NULL`. The snapshot only fixes rows created from now on. The recompute and the materialization code still resolve `NULL` from the *current* `users.default_allday_reminder_time`.
   - **What goes wrong:** if the user changes `defaultAlldayReminderTime` and later changes `timeZone`, or the task advances to its next occurrence or is edited, those legacy reminders silently move to the new default. That breaks deliverable 3 and the claims in `docs/api.md` and the report ("existing reminders keep their stored time across subsequent time zone changes").
   - **Reproduction** (throwaway test, real Postgres):
     1. Created an all-day reminder for 2026-06-15 in Madrid, then set `at_time = NULL` to simulate a pre-PR row. The job is at `04:00Z` (06:00 local).
     2. `PATCH {defaultAlldayReminderTime:'09:00'}`: the job stays at `04:00Z` (correct).
     3. `PATCH {timeZone:'America/New_York'}`: the job moves to **`13:00Z` (09:00 New York)** instead of `10:00Z` (06:00 New York).
   - **Fix:** add a data backfill to `0007`, for example:
     ```sql
     UPDATE reminders r SET at_time = u.default_allday_reminder_time
     FROM tasks t JOIN lists l ON l.id = t.list_id JOIN users u ON u.id = l.owner_id
     WHERE r.task_id = t.id AND r.days_before IS NOT NULL AND r.at_time IS NULL;
     ```
     Also add an integration test with a legacy `NULL` row. Alternatively, document that `NULL` rows keep following the preference, and correct the docs and report.

### MINOR

2. **The docs misdescribe how "tomorrow" snoozes behave on a zone change** (`apps/server/src/tasks/reminder-jobs.ts:286`, `docs/api.md`, `DATA-MODEL.md`).
   - All snooze children are excluded from the recompute, and the docs justify this as "preserving their relative snooze offset".
   - That is true for the `10m` and `1h` presets. The `tomorrow` preset, however, is a wall-clock time in the user's zone (`computeSnoozeTomorrow`).
   - After a zone change, a floating task's `tomorrow` snooze still fires at the old zone's wall-clock time.
   - **Fix:** document `tomorrow` snoozes as frozen instants, which is acceptable for the MVP, or recompute them too.

3. **The report's lock-order claim ("holds everywhere") is inaccurate** (`tasks/P1-T9a-preferences-backend.REPORT.md:53`).
   - `advanceOrCompleteTaskInTx` (`apps/server/src/tasks/service.ts:1769-1801`) still locks the parent task and the task before `readUserSettingsForShare`.
   - This does not deadlock today, because `PATCH /me` never locks `tasks`.
   - **Fix:** move `readUserSettingsForShare` before the task locks, as was done for the other six paths, or reword the report.

4. **Replaying an idempotent reminder create can now return `409 id_conflict`** (`apps/server/src/tasks/service.ts:509`).
   - `matchesReminderCreate` compares the stored `at_time` with `input.atTime ?? <current default>`.
   - A client retry of an all-day reminder without `atTime` gets `409 id_conflict` instead of `200` in two cases: when the default changed between the original request and the retry, and when the stored row is a legacy `NULL` row.
   - **Fix:** treat a snapshotted or `NULL` `at_time` as matching when `input.atTime` is omitted, or document the behaviour.

5. **The read schema is strict on enums, which contradicts its own stated rationale** (`packages/core/src/me.ts:65,68`).
   - `meResponseSchema` keeps `timeZone` and `locale` loose so that future server values don't break older clients.
   - But `dateFormat`, `theme` and `weekStart` use closed enums, and `apps/web/src/api.ts:21` parses `/me` with this schema.
   - Adding a theme or date format later would break `/me` for any older cached SPA.
   - **Fix:** use loose strings on read, or document that the enums are frozen.

## Brief acceptance check

| Criterion | Status |
| --- | --- |
| `GET /me` with all preferences; strict `PATCH` with version/409, closed enums, canonical IANA zone | ✅ |
| Same transaction, user row lock, floating + all-day recompute, pinned untouched, `compatible` DST | ✅ |
| Late rule (< 1 h sent, > 1 h expired and logged), `dispatching` untouched, race documented | ✅ |
| Bounded batched work, test with ≥ 2,000 jobs | ✅ (2,200 jobs, 3 batches) |
| Default all-day time only affects reminders created afterwards | ⚠️ Not true for existing `NULL` rows (finding 1) |
| Next 7 Days stays "today..today+6" | ✅ |
| Tests: round trip, DST, late, concurrency, isolation, validation, 401 | ✅ |
| `docs/api.md`, REPORT, NixOS migration count 8 | ✅ |

## What I verified

- **Read the full diff:** `git diff origin/main...HEAD`, plus the scheduler claim/expiry path (`scheduler/scheduler.ts`), the health probe, every `readUserSettingsForShare` and `lockMemberTask` call site, and `computeSnoozeFireAt`.
- **Installed dependencies:** `nix develop -c pnpm install --frozen-lockfile` succeeded.
- **Ran the new tests on a throwaway private-socket PostgreSQL:** `vitest run src/tasks/preferences.integration.test.ts src/db/db.integration.test.ts` gave **2 files, 14 tests passed**.
- **Reproduced finding 1:** I wrote a temporary integration test (deleted afterwards, working tree clean) that seeds a legacy `at_time IS NULL` reminder, changes the default to 09:00, then switches to New York. Observed fire times were `04:00Z` → `04:00Z` → `13:00Z`; the expected final value is `10:00Z`.
- **Migration count:** the journal has idx 0..7 (8 migrations), which matches `nix/tests/nixos.nix` expecting 8. `0007` only adds columns with defaults, and the new CHECK constraint matches the only value previously stored for `date_format`.
- **Not run, per the verification policy:** the full suite, `nix flake check`, smoke and e2e. `.review-evidence.md` reports `quality` passing on `982e429`.

VERDICT: CHANGES_REQUESTED
