# P1-T9a: Profile and preferences backend (time zone change recomputes reminders) — Report

Branch: `p1/preferences-backend`

## What was built

1. **Shared preference schemas and closed enums (`packages/core/src/me.ts`, `packages/core/src/schemas.ts`, `packages/core/src/task-schemas.ts`, `packages/core/src/index.ts`)**
   - Defined closed enums and strict Zod v4 validators in `@brinketask/core`:
     - `DATE_FORMATS = ['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd']` (`DEFAULT_DATE_FORMAT = 'dd/MM/yyyy'`, `dateFormatSchema` -> `'invalid_date_format'`).
     - `USER_THEMES = ['system', 'light', 'dark']` (`userThemeSchema` -> `'invalid_theme'`).
     - `SUPPORTED_LOCALES = ['en']` (`userLocaleSchema` -> `'invalid_locale'`).
     - `weekStartSchema`: ISO weekday integer `1..7` (`'invalid_week_start'`).
     - `defaultAlldayReminderTimeSchema`: strict 24-hour `HH:MM` (`00:00`..`23:59`, `'invalid_default_allday_reminder_time'`).
     - `versionSchema`: optimistic-concurrency integer `>= 1` (`'invalid_version'`), shared with task/org schemas.
   - Expanded `meResponseSchema` (`meSchema` alias, type `Me`) with `weekStart`, `dateFormat`, `timeFormat24h`, `defaultAlldayReminderTime`, `theme`, and `version`, keeping `timeZone`, `locale`, `dateFormat`, `theme`, and `weekStart` loose on read (tightened to loose on `dateFormat`/`theme`/`weekStart` in Fix round 1) so browser ICU skew or future server values never break reads.
   - Expanded `meInputSchema` (`z.strictObject`) for `PATCH /api/v1/me`: requires `version`, requires at least one mutable field (`'empty_patch'`), rejects unknown/read-only keys (`'unknown_field'`), validates and canonicalizes `timeZone` through `regionTimeZoneSchema` (`normalizeRegionTimeZone`), and emits stable snake_case error codes only.
   - Added unit tests in `packages/core/src/schemas.test.ts`.

2. **Database migration (`apps/server/drizzle/0007_user_preferences_version.sql`, `apps/server/src/db/schema.ts`)**
   - Added `users.updated_at timestamptz NOT NULL DEFAULT now()`, `users.version integer NOT NULL DEFAULT 1`, `CHECK (date_format IN ('dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'))`, and `CHECK (version >= 1)`.
   - Kept `upsertUserOnLogin` (`apps/server/src/auth/users.ts`) setting `updated_at = now` on initial insert without bumping `users.version` on OIDC login metadata refreshes (`email`/`display_name`/`last_login_at`), so re-authentication never causes spurious `409 version_conflict` on preferences edits.
   - Updated migration count assertions (`7` -> `8`) in `apps/server/src/db/db.integration.test.ts` (including verifying upgraded existing user rows receive `version = 1` and non-null `updated_at`) and `nix/tests/nixos.nix`.

3. **Profile & preferences endpoints, batched reminder recompute, and lock-order alignment (`apps/server/src/auth/sessions.ts`, `apps/server/src/app.ts`, `apps/server/src/tasks/{clock,reminder-jobs,service,routes}.ts`, `apps/server/src/push/action-tokens.ts`)**
   - `GET /api/v1/me`: projects all preference columns and `version` directly from `resolveSession` (`defaultAlldayReminderTime` formatted as `HH:MM` via `formatWallClockHhMm`), returning `Cache-Control: no-store` and `401 unauthenticated` without a session.
   - `PATCH /api/v1/me`: runs inside a single transaction under `SELECT ... FROM users WHERE id = $1 FOR UPDATE`, checks `existing.version === input.version` (else `409 { error: 'version_conflict', currentVersion }`), updates all provided preference fields with `version = existing.version + 1` and `updated_at = now`, and recomputes pending floating/all-day jobs when `timeZone` changes.
   - `recomputeFloatingReminderJobsForUser`:
     - Selects candidate pending non-snoozed jobs (`status = 'pending'`, `handled_at IS NULL`, `snoozed_from_job_id IS NULL`) for the user's active open floating datetime and all-day tasks (`tasks.time_zone IS NULL`, using the partial `(user_id) WHERE status = 'pending'` index) with `ORDER BY rj.id ASC FOR UPDATE OF rj`.
     - Computes each job's new `fire_at` via `@brinketask/core`'s `computeReminderFireAt` (Temporal `disambiguation: 'compatible'`).
     - Enforces the existing 1-hour overdue cutoff (`REMINDER_EXPIRY_MINUTES = 60`): jobs with `fire_at < now - 60m` transition to `status = 'expired'` (`claimed_at = now`, `claim_expires_at = NULL`, never silently dropped) and emit a structured log entry (`userId`, `fromTimeZone`, `toTimeZone`, `expiredCount`, `jobIds` sample); jobs `<= 1 h` late remain `status = 'pending'` so the scheduler dispatches them on its next tick.
     - Applies bounded set-based batched updates (`RECOMPUTE_BATCH_SIZE = 1000`) via `UPDATE reminder_jobs ... FROM jsonb_to_recordset(...)` fenced on `rj.status = 'pending' AND rj.handled_at IS NULL` — 3 round trips for 2,200 jobs instead of 2,200 per-row updates.
   - All-day default reminder time snapshot: creating or updating an all-day reminder with omitted/`null` `atTime` snapshots `users.default_allday_reminder_time` into `reminders.at_time` (`createTask`, `updateTask`, `createReminder`, `updateReminder`), ensuring existing reminders retain their stored time even across later `defaultAlldayReminderTime` and `timeZone` changes.
   - Global lock-order alignment: updated `snoozeReminder`, `undoTaskCompletion`, `createReminder`, `updateReminder`, `deleteReminder`, and `executeNotificationAction` to acquire `users FOR SHARE` before `tasks` / `reminder_jobs`, preventing AB-BA deadlocks with `PATCH /api/v1/me` (`users FOR UPDATE` -> `reminder_jobs FOR UPDATE`).

4. **Tests & documentation**
   - Added real-Postgres integration suite `apps/server/src/tasks/preferences.integration.test.ts` (9 tests) covering: `401` unauthenticated & `403` CSRF, default preferences & full/partial updates, all `400` validation error codes, `409 version_conflict` (sequential and deterministic concurrent `PATCH /me` using `afterUserLocked` + `pg_blocking_pids`), `Europe/Madrid` -> `America/New_York` -> `Europe/Madrid` round-trip recompute (floating datetime, all-day, pinned untouched, non-pending statuses untouched, snooze chains keeping relative offset), DST spring-forward gaps & fall-back overlaps in both zones (datetime and all-day), late-delivery rule (`30m` late & `60m` boundary sent; `61m` & `3h` late immediately expired, logged, 0 deliveries, `/healthz` `200 ok`), deterministic concurrent `PATCH /me` vs `ReminderScheduler` claim races in both orders (0 duplicate sends, 0 lost jobs), `defaultAlldayReminderTime` forward-only semantics & display-only preferences keeping `GET /views/next7` at `today..today+6`, two-user isolation, and a 2,200-job bulk recompute verifying `batches === 3` and exact UTC instants.
   - Updated existing `/me` fixtures in server tests, web tests, and `dev/testenv/check-*.mjs`.
   - Updated `docs/api.md` and `DATA-MODEL.md`.

## Key decisions

- **Optimistic concurrency column:** Added `users.version` (integer, default `1`) and `users.updated_at` rather than reusing a timestamp precondition, matching every other mutable endpoint in BrinkeTask (`409 { error: 'version_conflict', currentVersion }`). OIDC login metadata refresh does not increment `version`.
- **Closed `dateFormat` enum:** Defined `['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd']` in `@brinketask/core` (default `'dd/MM/yyyy'`), matching `DATA-MODEL.md` and the Settings UI design (`design/proposals/gemini-a-v2/`).
- **Snooze chains on time zone change:** Snoozed pending jobs (`snoozed_from_job_id IS NOT NULL`) are intentionally excluded from time zone recomputation — preserving exact relative offsets for `10m`/`1h` snoozes, while `tomorrow` snoozes remain frozen instants computed at snooze time (not recalculated on a later time zone change).
- **Race with `dispatching` jobs and scheduler claim:** `PATCH /me` locks candidate pending jobs with `ORDER BY rj.id ASC FOR UPDATE OF rj` and fences updates with `WHERE rj.status = 'pending' AND rj.handled_at IS NULL`, while `ReminderScheduler.claimDueJobsBatch` claims due jobs with `FOR UPDATE SKIP LOCKED`.
  - If `PATCH /me` locks a due pending job first, the scheduler skips it until `PATCH /me` commits the new `fire_at` (or `expired` status), preventing stale-time sends and duplicate deliveries.
  - If the scheduler claims a job into `dispatching` first, `PATCH /me` leaves it untouched; PostgreSQL's Read Committed re-evaluation skips any row whose status became `dispatching`, so a concurrent profile update cannot create a second delivery row or reset the claimed job. Scheduler delivery semantics remain at-least-once across crashes (deduplicated per `(job_id, subscription_id)` in normal operation, with 2-minute lease recovery that may re-send using the same notification `tag` if a crash occurs between provider acceptance and DB commit).
- **Immediate expiry (> 1 h overdue) during recompute:** Marking jobs whose recomputed `fire_at < now - 60m` as `status = 'expired'` inside the `PATCH /me` transaction (with structured logging and recomputed `fire_at` preserved) keeps the late-delivery rule consistent across both recompute and scheduler claim, avoids spurious `/healthz` `503 overdue_jobs` alerts after a large eastward time zone jump, and avoids leaving thousands of expired rows for the scheduler to drain later.
- **Forward-only `defaultAlldayReminderTime`:** Snapshotting `users.default_allday_reminder_time` into `reminders.at_time` when a caller omits `atTime` — combined with migration `0007` backfilling pre-existing `NULL` all-day reminders from the list owner's `default_allday_reminder_time` (added in Fix round 1) — guarantees existing reminders keep their stored wall-clock time not only immediately after a preference change, but also across subsequent time zone changes and recurring advances (while `computeReminderFireAt` still supports `at_time IS NULL` fallback for any legacy rows).

## Self-review against `docs/CONVENTIONS.md`

- [x] **Lock order:** Global lock order (`users` -> `folders` -> `lists` -> `tags` -> parent task -> task -> `reminder_jobs` -> tokens -> deliveries) holds everywhere; aligned 7 task/action-token transactions (including `advanceOrCompleteTaskInTx`, updated and deterministically tested in Fix round 1) to lock `users FOR SHARE` before `tasks`/`reminder_jobs`; `recomputeFloatingReminderJobsForUser` locks `users FOR UPDATE` then `reminder_jobs FOR UPDATE ORDER BY id ASC`; no `FOR SHARE` -> `FOR UPDATE` upgrades.
- [x] **Transactions & state consistency:** User preference update and reminder job recomputation happen atomically in one transaction; `dispatching` jobs and snooze chains are preserved; non-terminal deliveries are never affected for `dispatching` jobs.
- [x] **Auth & isolation:** Both `GET /api/v1/me` and `PATCH /api/v1/me` require a valid session (`401 unauthenticated`); `PATCH /api/v1/me` enforces same-origin CSRF (`403 invalid_origin`); all recompute queries filter `WHERE rj.user_id = $userId` (verified with two-user isolation tests).
- [x] **Validation & time zones:** `meInputSchema` uses `z.strictObject` with stable snake_case error codes only; `meResponseSchema` stays decoupled from strict zone/locale validators; all zones go through `regionTimeZoneSchema` (`normalizeRegionTimeZone`); no `Date` calendar math; DST gap/overlap and 1 h cutoff verified with fixed injected clocks.
- [x] **Logging & error hygiene:** No raw DB errors, PII, task titles, cookies, or tokens in logs or HTTP responses; expired-job logging emits only `userId`, time zone IDs, `expiredCount`, and bounded `jobIds`.
- [x] **Tests:** Exact counts, timestamps, statuses, and delivery rows asserted; deterministic lock/hook coordination (`afterUserLocked` + `pg_blocking_pids`, `afterJobsLocked`, `beforePrepareSecondLock`) with `finally` cleanup; scale test covers 2,200 pending jobs.
- [x] **Docs & repo hygiene:** `docs/api.md` and `DATA-MODEL.md` updated; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-scheme links; `research/` and `spikes/` untouched; `pnpm-lock.yaml` unchanged.

## Commits

- `feat(core): add user preference schemas and closed enums`
- `feat(db): add users.version, updated_at, and preference check constraints`
- `feat(server): implement preferences profile endpoints and batched reminder recompute`
- `test: add preferences integration suite and update /me fixtures`
- `test(nix): expect 8 applied migrations in nixos VM test`
- `docs: document /api/v1/me preferences contract and P1-T9a report`

## Verification

All checks ran inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, throwaway private-socket PostgreSQL) and via `nix flake check`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors, 0 warnings, all files formatted) |
| `pnpm build` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm --filter @brinketask/core test` | Pass — 14 test files, **592 passed** |
| `pnpm --filter @brinketask/web test` | Pass — 12 test files, **225 passed** |
| `pnpm --filter @brinketask/server test` (with throwaway PostgreSQL) | Pass — 24 test files, **380 passed** (including all 9 tests in `preferences.integration.test.ts` and upgraded 0003->0007 migration test in `db.integration.test.ts`) |
| `nix fmt -- --fail-on-change` | Pass (10 Nix files checked, 0 changed) |
| `nix flake check --no-write-lock-file -L` | Pass — **all checks passed** (`brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |

## Fix round 1

Addressed every finding from PR #33 round-1 reviews (`reviews/PR33-r1-gpt.md` and `reviews/PR33-r1-claude.md`):

1. **Backfill legacy `NULL` all-day reminders in migration `0007` (GPT I-1, Claude I-1)**
   - Edited `apps/server/drizzle/0007_user_preferences_version.sql` in place (keeping `drizzle-kit check` clean and the applied migration count at `8`) to backfill `reminders.at_time` from the owning list's `users.default_allday_reminder_time` (`reminders -> tasks -> lists -> users`) for every row with `days_before IS NOT NULL AND at_time IS NULL` (including reminders without a pending job, while preserving explicit `at_time` values and leaving offset reminders untouched).
   - Added a real-Postgres `0006` -> `0007` upgrade regression test in `apps/server/src/db/db.integration.test.ts` (verified failing before the fix and passing after) that seeds legacy `NULL` all-day reminders (with and without a pending job), upgrades to `0007`, changes `defaultAlldayReminderTime` from `06:00` to `09:00`, then changes `timeZone` from `Europe/Madrid` to `America/New_York`, and asserts the legacy job recomputes to `06:00` local (`2026-06-15T10:00:00.000Z`), not `09:00`.

2. **Idempotent all-day reminder create retry (GPT I-2, Claude m-4)**
   - Updated `matchesReminderCreate` (`apps/server/src/tasks/service.ts`) and both retry paths in `createReminder` (in-transaction lookup and `23505` PK-collision handler) so that omitting `atTime` (`null`) on an all-day reminder retry matches the stored reminder regardless of the stored `at_time` (meaning "server default at creation"), while an explicit `atTime` compares exactly.
   - Added a real-Postgres integration regression test in `apps/server/src/tasks/preferences.integration.test.ts` (verified failing before the fix and passing after) verifying that retrying an identical omitted-`atTime` payload after changing `defaultAlldayReminderTime` (`06:00` -> `09:00`) returns `200`, retrying with a different explicit time (`09:00`) or different `daysBefore` returns `409 id_conflict`, and legacy `NULL` rows behave consistently.

3. **Lock-order alignment and delivery/snooze documentation (GPT minor, Claude m-2, m-3)**
   - Moved `readUserSettingsForShare` ahead of the parent/task locks in `advanceOrCompleteTaskInTx` (`apps/server/src/tasks/service.ts`), completing alignment across all task and notification-action transactions with the global lock hierarchy (`users` -> `folders` -> `lists` -> `tags` -> parent task -> task -> `reminder_jobs` -> tokens -> deliveries).
   - Added a deterministic real-Postgres lock-order regression test in `apps/server/src/tasks/preferences.integration.test.ts` (verified failing with `55P03` before the fix and passing after) using `afterUserLocked` + `pg_blocking_pids` + `SELECT ... FOR UPDATE NOWAIT` to prove `completeTask` blocks on `users FOR SHARE` without holding a lock on `tasks`.
   - Updated `docs/api.md`, `DATA-MODEL.md`, `apps/server/src/tasks/reminder-jobs.ts`, and this report to state that a concurrent profile update cannot create a second delivery row while scheduler delivery stays **at-least-once** across crashes, and that `tomorrow` snoozes remain frozen instants computed at snooze time on a time zone change (also asserted in `preferences.integration.test.ts`).

4. **Loose read schema for preferences (Claude m-5)**
   - Loosened `meResponseSchema` (`packages/core/src/me.ts`) so `dateFormat`, `theme`, and `weekStart` accept unknown/future non-empty strings (and integers for `weekStart`) on read without breaking older cached clients, while keeping `meInputSchema` strict on write.
   - Added regression tests in `packages/core/src/schemas.test.ts` (verified failing before the fix and passing after) covering unknown `dateFormat`/`theme`/`weekStart` values on read and strict rejection on write.

### Fix round 1 commits

- `fix(db): backfill legacy null all-day reminder times in migration 0007`
- `fix(server): match omitted atTime on idempotent all-day reminder create retry`
- `fix(server): align advanceOrCompleteTaskInTx lock order and clarify delivery/snooze docs`
- `fix(core): keep meResponseSchema loose on dateFormat, theme, and weekStart`
- `docs: record PR 33 fix round 1 in P1-T9a report`

### Fix round 1 self-review against `docs/CONVENTIONS.md`

- [x] Global lock order holds across every task, reminder, action-token, and profile update transaction (including `advanceOrCompleteTaskInTx`); verified deterministically with `pg_blocking_pids` + `FOR UPDATE NOWAIT`.
- [x] Negative-control regression tests verified red before each fix and green after, using real PostgreSQL and fixed clocks (no sleeps for ordering).
- [x] Dual-runtime verification passed for `@brinketask/core` on both Node `v24.22.3` (polyfill) and Node `v26.12.1` (native Temporal).
- [x] `drizzle-kit check` clean; NixOS migration count remains `8`; `git diff --check` clean; diff scan confirms zero secrets, private paths, local file-scheme links, or changes under `research/`, `spikes/`, or `pnpm-lock.yaml`.

### Fix round 1 verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors, 0 warnings, all files formatted) |
| `pnpm build` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm --filter @brinketask/core test` (Node `v24.22.3`) | Pass — 14 test files, **592 passed** |
| `node node_modules/vitest/vitest.mjs run --root packages/core` (Node `v26.12.1`) | Pass — 14 test files, **592 passed** |
| `pnpm --filter @brinketask/web test` | Pass — 12 test files, **225 passed** |
| `pnpm --filter @brinketask/server test` (throwaway PostgreSQL) | Pass — 24 test files, **383 passed** (`db.integration.test.ts`: 5/5; `preferences.integration.test.ts`: 12/12) |
| `nix fmt -- --fail-on-change` | Pass (10 Nix files checked, 0 changed) |
| `nix flake check --no-write-lock-file -L` | Pass — **all checks passed** (`brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |
