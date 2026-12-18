# P1-T14a: Trash purge at 30 days, maintenance and two-user isolation audit — Report

Branch: `p1/trash-purge-isolation`

## What was built

### 1. 30-day trash purge and maintenance loop
- **`apps/server/src/maintenance/trash-purge.ts`**:
  - Implemented `purgeExpiredTrash(db, now, options)` using a civil-time-independent cutoff `computeTrashCutoff(now) = now.subtract({ hours: 720 })` (`TRASH_RETENTION_DAYS = 30`, `TRASH_RETENTION_HOURS = 720`, strict `deleted_at < cutoff` comparison via `Temporal.Instant`, immune to DST and PostgreSQL session `TimeZone`).
  - Hard-deletes soft-deleted rows in `DATA-MODEL.md` dependency order across bounded transactions (`DEFAULT_PURGE_BATCH_SIZE = 500`, `DEFAULT_MAX_BATCHES_PER_STAGE = 100`):
    1. Soft-deleted subtasks (`tasks` with `parent_id IS NOT NULL`).
    2. Soft-deleted parent tasks (`tasks` with `parent_id IS NULL` and `NOT EXISTS` child task) — prevents unbounded child cascades inside a single transaction.
    3. Standalone soft-deleted `checklist_items` on live tasks (no dependent FK history).
    4. Soft-deleted normal `lists` (`kind <> 'inbox'` and `NOT EXISTS` remaining task in list).
    5. Soft-deleted `folders` (`NOT EXISTS` active list referencing folder; locks `folders` first, detaches any remaining soft-deleted `lists` with `folder_id = NULL` following the global `folders -> lists` lock order, then deletes).
    6. Soft-deleted `tags`.
  - Concurrency & idempotency: each batch transaction acquires `pg_try_advisory_xact_lock(hashtextextended('brinketask:trash_purge', 0))` and selects candidates with `ORDER BY id ASC LIMIT $batchSize FOR UPDATE SKIP LOCKED`, so concurrent purgers never race across dependency stages, never deadlock, and yield cleanly (`skipped: true`).
  - Explicitly preserves what must survive: completed (non-deleted) tasks and `task_completions` history (> 30 days), revoked `push_subscriptions` and `notification_deliveries` FK history, soft-deleted `reminders` of active tasks (preserving delivery/report history), Inbox lists, active rows, and any row soft-deleted `<= 30 days` ago.
  - Added `purgeExpiredActionTokens(db, now, options)` to drain expired unused and > 7-day used `notification_action_tokens` in bounded batches from the maintenance loop even when the scheduler is disabled or push is unconfigured.
- **`apps/server/src/auth/purge.ts`**, **`apps/server/src/config.ts`**, **`apps/server/src/main.ts`**:
  - Added `runMaintenancePurge(db, now, options)` combining expired sessions, expired OIDC login states, expired/old-used action tokens, and 30-day trash purge (preserving `purgeExpired(db, now)` for existing callers/tests).
  - Updated `startPurge` to run `runMaintenancePurge` using an injected `InstantClock`, log structured counts when rows are deleted (`maintenance purge completed`), log `summarizeError(error)` on failures, and return an async stop function awaited during graceful shutdown in `main.ts`.
  - Added `BRINKETASK_PURGE_INTERVAL_SECONDS` (integer `10..86400`, default `900` = 15 min) in `config.ts`, unit-tested in `apps/server/src/config.test.ts`, and documented in `docs/deployment.md`, `README.md`, and `AGENTS.md`.
- **`apps/server/src/maintenance/trash-purge.integration.test.ts`**:
  - Real-PostgreSQL integration tests covering:
    - Civil-time-independent retention boundaries across a DST transition (`29d23h` retained, exact `30d` retained, `30d + 1s` purged, idempotent repeat pass).
    - Distinction between 30-day soft-delete retention and the 60-second restore undo contract (`docs/api.md`): `POST /tasks/:id/restore` succeeds (`200`) within the 60 s undo window even after a purge tick runs, returns `409 cannot_restore` after 60 s while the soft-deleted row is still retained (e.g. at `29d23h`), and returns `404 not_found` (along with `GET /tasks/:id`) once the 30-day purge hard-deletes the row.
    - Full FK cascades on purged task graphs including self-referencing `task_completions.reverts_id` and `reminder_jobs.snoozed_from_job_id` chains, while proving survival of live `task_completions` history, revoked `push_subscriptions` + `notification_deliveries` FK history, detached active lists of purged folders, and a second user's data.
    - Bounded multi-batch draining (`batchSize: 2`, `maxBatchesPerStage: 1`) and deterministic two-purger advisory-lock concurrency across two separate DB pools (no sleeps).
    - Unified `startPurge` maintenance loop logging structured counts without leaking secrets.

### 2. Two-user isolation audit
- **`apps/server/src/isolation.integration.test.ts`**:
  - Enumerates every route directly from Hono's `app.routes`, verifies the exact wildcard/middleware catch-all set (`ALL /*`, `ALL /api/*`, `ALL /api/v1/*`, `ALL /auth/*`), and asserts exact equality against the 43 concrete routes in `ROUTE_ISOLATION_TABLE` (plus a unit negative control proving an uncovered route fails the test).
  - Runs live HTTP probes as User B (Bob) against User A's (Alice's) complete fixture (folders, lists, Inbox, tags, open/overdue/tomorrow/next7/recurring/completed/deleted tasks, subtasks, checklist items, reminders, fired reminder job, action token, push subscription, pending OIDC login state, pagination cursors for `/views/completed` and `/search`), including cross-reference mutation probes and client-ID collision probes.
  - Verifies every response returns `404 not_found` / empty / own-only / `401 invalid_token` (never `403` with details, never `400 inbox_immutable` on foreign Inbox, never `409 id_conflict` or `409 tag_name_conflict` on foreign IDs/names), never contains any of Alice's IDs or sentinel strings, and leaves Alice's complete DB state and active sessions unchanged.
  - Audit result: **0 cross-user leaks found** across all 43 registered concrete routes.

### 3. Issue #12 items covered (ready for Hermes to close)
- [x] **Optional `taskVersion` precondition on nested task mutations**: added optional `taskVersion` (`versionSchema.optional()`) to `createChecklistItemInputSchema`, `reorderChecklistInputSchema`, and `createReminderInputSchema` in `packages/core/src/task-schemas.ts` (while keeping inline task-create schemas strict without `taskVersion`), plus optional `?taskVersion=N` query param or `{ "taskVersion": N }` JSON body on `DELETE /api/v1/tasks/:id/checklist/:itemId` and `DELETE /api/v1/tasks/:id/reminders/:reminderId` in `apps/server/src/tasks/routes.ts`. Enforced `409 { error: 'version_conflict', currentVersion }` on mismatch in `apps/server/src/tasks/service.ts` (after explicit-ID idempotency checks on create so network retries with the original `taskVersion` still return `200`). Documented in `docs/api.md` and covered by unit tests in `packages/core/src/task-schemas.test.ts` and integration tests in `apps/server/src/tasks/tasks.integration.test.ts`.
- [x] **Shared `visibleTaskCondition(userId)` helper**: extracted and exported `visibleTaskCondition(userId, options?)` in `apps/server/src/tasks/service.ts` and replaced all 7 inline list-membership `EXISTS` copies in `apps/server/src/tasks/service.ts` (including `advanceOrCompleteTaskInTx`) as well as the `requireWrite` copy in `apps/server/src/push/action-tokens.ts`.
- [x] **Single `resolveExistingCreate` helpers**: unified `resolveExistingCreate` for `createTask` (pre-insert + `tasks_pkey` in one `REPEATABLE READ READ ONLY` helper), `resolveExistingChecklistCreateInTx` for `createChecklistItem` (pre-insert + `checklist_items_pkey`), and `resolveExistingReminderCreateInTx` for `createReminder` (pre-insert + `reminders_pkey`).
- [x] **Hanging-gate concurrency test fix**: updated the `createTask` retry concurrency test in `apps/server/src/tasks/tasks.integration.test.ts` to race `rowReadReached` against early promise settlement, release `signalResume()` unconditionally in `finally`, and await `retrySettled` before closing `retrySql`.

### 4. Issue #8 items covered (ready for Hermes to close)
- [x] **Redact credential-bearing assertions in `nix/tests/nixos-login.nix`**:
  - One-time access token creation assertion prints only `(status, sorted_keys_or_type)` instead of the response payload containing the token.
  - Consent-skip redirect assertion prints only `urlsplit(next_location).path`.
  - Interaction resume assertion prints only `urlsplit(resume_path).path`.
  - Callback URL assertion prints only scheme/netloc/path (no query string), and parameter assertion prints only the list of missing parameter names (never `code` or `state` values).
- [x] **Exclude frozen `spikes/` from root `pnpm lint`**: already implemented in commit `1fc567d` (`eslint.config.js` and `.prettierignore`) and re-verified green via `pnpm lint`.
- [x] **Correct P0-T4 report CI run label**: updated `tasks/P0-T4-nixos-pocket-id-test.REPORT.md` (~L198) to label run `48776898659` (`3m26s`) as the pre-fix PR #7 run on `9cee454`.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Lock order & concurrency**: trash purge uses transaction-scoped `pg_try_advisory_xact_lock`, locks candidate rows in deterministic `id ASC` order with `FOR UPDATE SKIP LOCKED`, and in the `folders` stage locks `folders` before detaching soft-deleted `lists` (`folders -> lists`). No `FOR SHARE` to `FOR UPDATE` upgrades.
- [x] **Retries & idempotency**: `resolveExistingCreate` / `resolveExistingChecklistCreateInTx` / `resolveExistingReminderCreateInTx` share one path between pre-insert and `23505` recovery (`REPEATABLE READ READ ONLY` on `23505` recovery); explicit-ID retries on nested checklist/reminder creates resolve before `taskVersion` checks so retries with the original `taskVersion` succeed cleanly.
- [x] **Authorization & isolation**: every registered route is enumerated from the router and verified in `isolation.integration.test.ts`; all task membership checks use shared `visibleTaskCondition(userId)`.
- [x] **Input validation & clocks**: strict Zod schemas (`z.strictObject`, stable error codes); trash cutoff uses `Temporal.Instant.prototype.subtract({ hours: 720 })` with no `Date` calendar math.
- [x] **Logging & error hygiene**: maintenance purge logs only structured counts and `summarizeError(error)`; `nixos-login.nix` assertions redact tokens, redirect query parameters, and OIDC codes/states.
- [x] **Tests**: exact state/count assertions, negative control for router enumeration, deterministic hook/gate concurrency tests with unconditional `finally` teardown, zero sleep ordering.
- [x] **Docs & hygiene**: `docs/api.md`, `docs/deployment.md`, `README.md`, and `AGENTS.md` updated; `git diff --check` clean; diff scan confirmed zero secrets, internal IPs, hostnames, usernames, absolute paths, or local file URI links; `research/` and `spikes/` untouched.

## Verification

All commands were executed inside `nix develop` (with a throwaway private-socket PostgreSQL 18 cluster for integration tests) and via `nix flake check`:

- `pnpm typecheck`: passed (`packages/core`, `apps/server`, `apps/web`).
- `pnpm lint`: passed (`eslint . && prettier --check .`, 0 errors/warnings).
- `pnpm -r test` (with `BRINKETASK_TEST_DATABASE_URL`):
  - `packages/core`: 14 test files, 593 tests passed (0 failed, 0 skipped).
  - `apps/web`: 12 test files, 225 tests passed (0 failed, 0 skipped).
  - `apps/server`: 25 test files, 380 tests passed (0 failed, 0 skipped) — including `src/maintenance/trash-purge.integration.test.ts` (5 tests) and `src/isolation.integration.test.ts` (3 tests across all 43 concrete routes).
- `pnpm build`: passed (`packages/core`, `apps/server`, `apps/web`).
- `pnpm --filter @brinketask/server exec drizzle-kit check`: passed (`Everything's fine`).
- `nix fmt -- --fail-on-change`: passed (`formatted 10 files (0 changed)`).
- `nix flake check --no-write-lock-file -L`: **`all checks passed!`** in `2m28s` (`brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`).
- `git diff --check origin/main...HEAD` and hygiene scan: clean.

## Commits

```text
fix(nix): redact credential-bearing OIDC assertions and label P0-T4 pre-fix CI run
feat(tasks): add optional taskVersion precondition on nested mutations and unify helpers
test(tasks): fix create-retry hydration gate teardown and cover nested taskVersion conflicts
feat(server): add batched 30-day trash purge and configurable maintenance loop
test(server): cover 30-day trash purge boundaries, cascades, survival, batching and concurrency
test(server): add router-enumerated two-user isolation audit across all endpoints
chore: fix Nix string quoting in nixos-login test, apply formatting and update AGENTS.md map
fix(test): satisfy PushProvider interface in isolation audit mock
docs(tasks): add P1-T14a trash purge and two-user isolation report
```
