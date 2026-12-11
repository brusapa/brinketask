# P1-T2 Report: Domain Schema + Task/Reminder REST API

- Branch: `p1/task-api`
- Date: 2026-12-11
- Reference brief: `tasks/P1-T2-task-api.md`

## What Was Built

1. **Issue #10 follow-ups (`e540473`, closes #10):**
   - Updated `packages/core/scripts/gen-zone-links.mjs` to use a `mktemp -d` regeneration recipe (no hard-coded directory), reflect the actual input files (`backward`, `backzone`, `zone.tab`) in the provenance header, and emit explicit `PRODUCT_ALIASES` overrides for `EST5EDT`, `CST6CDT`, `MST7MDT`, and `PST8PDT` regardless of tzdata version.
   - Updated `packages/core/src/zone-links.generated.ts` header while verifying the generated tzdata `2026a` table body is byte-for-byte identical to `origin/main`.
   - Added the runtime tzdata skew note in `docs/domain/recurrence.md` and labelled the initial 298-test table in `tasks/P1-T1-core-recurrence.REPORT.md` as historical.

2. **Fractional indexing & shared task API schemas in `@brinketask/core` (`8fda05f`):**
   - Added `packages/core/src/sort-key.ts` (`generateKeyBetween`, `generateNKeysBetween`, `isValidFractionalKey`) using base-62 ASCII keys sorted in `COLLATE "C"` order (compatible with `INBOX_SORT_KEY = 'a0'`), with zero external dependencies.
   - Added `packages/core/src/task-schemas.ts` with strict Zod input schemas (emitting only stable snake_case error codes) and response DTO schemas for lists, tasks, subtasks, checklist items, reminders, complete/skip/undo/restore, and profile updates.

3. **Forward-only Drizzle migration `0002_tasks_and_reminders` & schema (`1879475`):**
   - Added `tasks`, `checklist_items`, `task_completions`, `reminders`, and `reminder_jobs` in `apps/server/src/db/schema.ts` and generated + reviewed `apps/server/drizzle/0002_tasks_and_reminders.sql`.
   - Enabled `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm`, a trusted Postgres extension that works under non-superuser database owners such as the NixOS `brinketask` role).
   - Included composite `UNIQUE (id, list_id)` + `FOREIGN KEY (parent_id, list_id) REFERENCES tasks(id, list_id) ON UPDATE CASCADE ON DELETE CASCADE`, `CHECK (parent_id <> id)`, `CHECK (parent_id IS NULL OR rrule IS NULL)`, `tasks_enforce_max_depth_trigger` (no grandchildren on INSERT or UPDATE, using `FOR SHARE` on parent), `search_vector` STORED generated column + GIN index, `pg_trgm` title GIN index, all partial indexes from `DATA-MODEL.md`, `reminders` XOR check, `task_completions` partial unique index on `reverts_id`, and `reminder_jobs` `idempotency_key` unique index + pending partial indexes.
   - Updated migration count assertions in `apps/server/src/db/db.integration.test.ts` and `nix/tests/nixos.nix` (2 -> 3) and added an automated test proving `0002` applies cleanly both on an empty database and on a database at `0001` with existing users.

4. **Task/reminder repository, service layer & atomic job materialization (`902d8d5`):**
   - `apps/server/src/tasks/clock.ts`, `errors.ts`, `snapshot.ts`, `reminder-jobs.ts`, `service.ts`.
   - Every query is scoped by `list_members` (`EXISTS` subquery locking only the `tasks` row on `FOR UPDATE`), treating resources of lists where the user is not a member as nonexistent (`404 not_found`).
   - Optimistic concurrency via `version` (`409 version_conflict` with `currentVersion`), monotonically incremented with `updated_at` on every change.
   - All recurrence, DST, `due_at`, time zone normalization, and reminder `fire_at` math delegates directly to `@brinketask/core` (zero `Date` calendar logic; injected `Temporal.Instant` clock).
   - Reminder job materialization runs in the same transaction as every task, reminder, completion, skip, undo, delete, restore, or profile time-zone change; deterministic SHA-256 `idempotency_key` over `(reminder_id, occurrence_date, occurrence_time, generation, snoozed_from_job_id)`; past `fire_at` jobs are still inserted as `pending` for the P1-T3 scheduler.
   - `due_at` is maintained exclusively for pinned datetime tasks (`time_zone IS NOT NULL`).

5. **REST endpoints & API documentation (`ce1de2f`):**
   - Wired all endpoints under `/api/v1` in `apps/server/src/tasks/routes.ts` and `apps/server/src/app.ts` (preserving the existing `Origin` CSRF check on all mutating routes and `Cache-Control: no-store`).
   - Documented the full REST contract in `docs/api.md`.

6. **Automated unit & Postgres integration tests (`4ee211c`):**
   - Added `apps/server/src/tasks/reminder-jobs.test.ts` (3 unit tests) and `apps/server/src/tasks/tasks.integration.test.ts` (17 real-Postgres integration tests).
   - Covers the exact Phase 1a weekly-with-2-reminders scenario (exact job counts: 2 -> 0 old / 2 next -> 2 restored), past `fire_at` creation, client UUIDv7 idempotency, skip consuming `COUNT`, series end, `repeat_from=completion`, DST spring-forward/fall-back/weekly transitions, floating vs pinned tasks after `PATCH /me`, 409 on stale versions, 60 s undo/restore windows, 5-reminder limit (including parallel race), reminder/date-kind 400s, checklist CRUD + reorder, subtask rules + DB trigger, cross-user 404 isolation on every new endpoint, and parallel-complete concurrency.

## Endpoints Added (`/api/v1`)

Full request/response details are in `docs/api.md`.

- `PATCH /api/v1/me`
- `GET /api/v1/lists`
- `GET /api/v1/lists/:id/tasks`
- `POST /api/v1/tasks`
- `GET /api/v1/tasks/:id`
- `PATCH /api/v1/tasks/:id`
- `DELETE /api/v1/tasks/:id`
- `POST /api/v1/tasks/:id/complete`
- `POST /api/v1/tasks/:id/skip`
- `POST /api/v1/tasks/:id/undo`
- `POST /api/v1/tasks/:id/restore`
- `POST /api/v1/tasks/:id/checklist`
- `PATCH /api/v1/tasks/:id/checklist/:itemId`
- `DELETE /api/v1/tasks/:id/checklist/:itemId`
- `POST /api/v1/tasks/:id/checklist/reorder`
- `POST /api/v1/tasks/:id/reminders`
- `PATCH /api/v1/tasks/:id/reminders/:reminderId`
- `DELETE /api/v1/tasks/:id/reminders/:reminderId`

## Decisions Flagged for Review

1. **Server-side undo and restore window (60 s):** Both `POST /tasks/:id/undo` and `POST /tasks/:id/restore` enforce a server-side 60-second window (`UNDO_WINDOW_SECONDS = 60` in `apps/server/src/tasks/clock.ts`) to absorb latency beyond the 10 s UI toast, per the brief.
2. **Monotonic `version` increment on undo:** `POST /tasks/:id/undo` checks `task.version === snapshot.taskVersion + 1`, then bumps `task.version` to `snapshot.taskVersion + 2` (rather than decrementing back to `snapshot.taskVersion`) so optimistic concurrency stays monotonic and restored `reminder_jobs` receive a fresh `generation` whose `idempotency_key` never collides with the cancelled jobs from before completion.
3. **Nested resources + inline task fields for checklist/reminders:** Checklist items and reminders are exposed as nested resources (`/tasks/:id/checklist*`, `/tasks/:id/reminders*`) for granular edits, while `POST /tasks` also accepts optional initial `checklist`/`reminders` and `PATCH /tasks/:id` accepts optional replacement `reminders` (enabling atomic `dateKind` transitions between `allday` and `datetime` without rejecting valid replacements). Nested mutations bump `task.version` and return `taskVersion` so clients stay synchronized and post-completion edits properly invalidate undo.
4. **Idempotent `POST /tasks` status codes:** New creation returns `201`; an idempotent retry with the same client-provided UUIDv7 `id` and matching normalized payload returns `200` with the existing task; same `id` with a different payload (or another user's task `id`) returns `409 id_conflict` without leaking data.
5. **`search_vector` dictionary (`'simple'`):** `tasks.search_vector` uses `to_tsvector('simple', ...)` (weighted `A` for `title`, `B` for `description`) so FTS is immutable and language-neutral as i18n expands.
6. **Sequential Vitest file execution in `apps/server`:** Set `fileParallelism: false` in `apps/server/vitest.config.ts` because `auth.integration.test.ts`, `db.integration.test.ts`, and `tasks.integration.test.ts` share `BRINKETASK_TEST_DATABASE_URL` and `TRUNCATE` tables between tests.
7. **OpenAPI `/api/v1/openapi.json` follow-up:** The repository does not yet wire an OpenAPI generator; all endpoints are documented in `docs/api.md`, leaving automated `/api/v1/openapi.json` generation from the shared `@brinketask/core` Zod schemas as a follow-up task.

## Verification Commands & Output Tails

- **Workspace checks against throwaway Postgres (`pnpm -r typecheck && pnpm -r test && pnpm -r build && pnpm lint` in `nix develop`):**
  ```text
  packages/core typecheck: Done
  apps/server typecheck: Done
  apps/web typecheck: Done
  packages/core test: Test Files 9 passed (9), Tests 416 passed (416)
  apps/server test: Test Files 17 passed (17), Tests 221 passed (221)
  apps/web test: Test Files 2 passed (2), Tests 6 passed (6)
  packages/core build: Done
  apps/server build: main.js (1,024.07 kB) + lazy temporal-polyfill chunk
  apps/web build: dist/assets/index-CZo3p1v7.js 430.65 kB | gzip: 132.47 kB
  eslint . && prettier --check .: All matched files use Prettier code style!
  ```
- **`nix flake check -L` (all 26 checks, incl. `brinketask`, `quality` with Postgres, `nixos` VM, `nixos-login` VM, `format`, `shellcheck`, `module-eval`):**
  ```text
  running 26 flake checks...
  ...
  vm-test-run-brinketask-nixos-login> journals ok: token_entries=2 callback_entries=2 group_denials=1 0 secret occurrences in brinketask.service and pocket-id.service
  all checks passed!
  ```
- **Static hygiene checks:**
  - `git diff --check origin/main...HEAD` -> clean (exit 0, no output).
  - `Date` audit in `packages/core/src` and `apps/server/src/tasks` -> only `instantToDbTimestamp` in `apps/server/src/tasks/clock.ts` (epoch-ms DB driver binding; zero calendar logic).
  - Diff grep for home paths, file URLs, private IPs, and private keys -> `CLEAN`.
  - `packages/core/src/zone-links.generated.ts` table body diff vs `origin/main` -> byte-for-byte identical.

## Test Counts Summary

| Package | Test Files | Tests |
| --- | ---: | ---: |
| `packages/core` | 9 passed (9) | **416 passed (416)** |
| `apps/server` (with real Postgres) | 17 passed (17) | **221 passed (221)** |
| `apps/web` | 2 passed (2) | **6 passed (6)** |
| **Total** | **28 passed (28)** | **643 passed (643)** |
