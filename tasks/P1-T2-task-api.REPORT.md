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

## Fix round 1

Addressed all 12 items from the PR #11 round-1 review (`reviews/PR11-r1-gpt.md` and `reviews/PR11-r1-claude.md`). Migration `0002_tasks_and_reminders` was updated in place via `drizzle-kit generate` (adding `tasks.create_fingerprint` and `tasks.delete_batch_id` + `tasks_delete_batch_consistency_check`) with `drizzle-kit check` clean and the `0001 -> 0002` upgrade test passing. Decision 4 above was superseded by item 1: colliding with a foreign task ID on `POST /tasks` now returns `404 not_found` (documented in `docs/api.md` alongside the inherent non-`201` existence signal mitigated by UUIDv7 randomness). Deferred per review arbitration: optional `taskVersion` precondition on nested mutations (Claude m-6).

| # | Item | Commit | Regression Test(s) |
| ---: | --- | --- | --- |
| 1 | Foreign task ID on `POST /tasks` returns `404 not_found` via membership-scoped lookup; resolve only `tasks_pkey` | `2dea637` | `apps/server/src/tasks/tasks.integration.test.ts` — `isolation: a second user gets 404 on EVERY new endpoint for the first user resources` (own Inbox + foreign task ID -> `404`, nothing created) |
| 2 | Client-ID collisions on nested checklist items and reminders (`POST /tasks/:id/checklist`, `POST /tasks/:id/reminders`, inline `checklist[]` and `reminders[]` in `POST /tasks`) -> `200` idempotent / `409 id_conflict` / `404 not_found`, plus `400` on duplicate inline IDs | `3ff63b5` | `packages/core/src/task-schemas.test.ts` — `rejects duplicate client IDs inside inline checklist or reminders on createTaskInputSchema`; `apps/server/src/tasks/tasks.integration.test.ts` — `handles client-ID retries, visible conflicts, cross-user collisions, and duplicate inline IDs on nested resources` |
| 3 | Identical `POST /tasks` create retries return `200` regardless of array/hydration ordering via stored SHA-256 `tasks.create_fingerprint` | `4a431f8` | `apps/server/src/tasks/tasks.integration.test.ts` — `POST /tasks retry returns 200 with identical body for reverse-sorted checklist items and multiple reminders created together` |
| 4 | Undated subtasks of a recurring parent inherit parent `(due_date, due_time)` in `task_completions` (append-only; parent locked `FOR SHARE` before child `FOR UPDATE`) | `d43524a` | `apps/server/src/tasks/tasks.integration.test.ts` — `allows completing an undated subtask across multiple occurrences of a recurring parent while keeping undo working` |
| 5 | `PATCH /tasks/:id` restarts recurrence series (`series_start = dueDate`, `occurrence_count = 0`) only when canonical `rrule` or `repeatFrom` changes | `373b54c` | `apps/server/src/tasks/tasks.integration.test.ts` — `PATCH with unchanged canonical rrule and repeatFrom preserves seriesStart/occurrenceCount, while changing repeatFrom restarts the series` |
| 6 | Require UUIDv7 (`uuidv7Schema`) for client-generated create IDs on tasks, checklist items, and reminders while keeping path/lookup UUIDs generic | `d0cca15` | `packages/core/src/task-schemas.test.ts` — `requires UUIDv7 for client-generated create IDs while accepting any UUID for references`; `apps/server/src/tasks/tasks.integration.test.ts` — `requires UUIDv7 for client-supplied create IDs while keeping path lookups accepting any UUID` |
| 7 | Track `tasks.delete_batch_id` so `POST /tasks/:id/restore` only resurrects subtasks cascade-deleted in the same delete operation | `2c45ca1` | `apps/server/src/tasks/tasks.integration.test.ts` — `restore does not resurrect a subtask independently deleted at the exact same instant as its parent` |
| 8 | Scope every hydration query in `hydrateTasks` by `list_members` + `lists` and run read paths (`GET /lists/:id/tasks`, `GET /tasks/:id`) in `REPEATABLE READ READ ONLY` transactions | `b7b61d7` | `apps/server/src/tasks/tasks.integration.test.ts` — `hydrateTasks enforces list_members on every child query (returns no children for non-members even with a pre-move task row)` |
| 9 | Reject `POST /tasks/:id/undo` with `409 cannot_undo` when the active non-deleted subtask set differs from the completion snapshot | `a4f5e53` | `apps/server/src/tasks/tasks.integration.test.ts` — `undo returns 409 cannot_undo with no changes when a subtask was created after completion` |
| 10 | Document binding `reminder_jobs.generation` invariant in `DATA-MODEL.md` and `docs/api.md` and verify non-schedule PATCH preserves pending jobs | `dc54437` | `apps/server/src/tasks/tasks.integration.test.ts` — `non-schedule PATCH (title edit) bumps tasks.version without touching pending reminder_jobs` |
| 11 | Reject explicit `completeSubtasks` on recurring parents (`400 complete_subtasks_not_allowed`) and verify series end leaves open subtasks and their pending jobs untouched | `5ef2999` | `apps/server/src/tasks/tasks.integration.test.ts` — `rejects completeSubtasks on recurring parents (400) and leaves open subtasks and their jobs intact on series end` |
| 12 | Strengthen skip and `PATCH /me` zone-change tests to assert complete pending-job sets, unchanged pinned job IDs, and cross-user isolation | `516552e` | `apps/server/src/tasks/tasks.integration.test.ts` — `skip consumes COUNT, series end completes the task for good, and undo reopens it`; `PATCH /me recomputes pending fire_at for floating and all-day tasks while leaving pinned tasks unchanged` |
| — | Prettier formatting pass on `apps/server/src/tasks/service.ts` | `3c66cdf` | `pnpm lint` (`eslint . && prettier --check .`) |

### Fix round 1 Verification & Test Counts

- `pnpm -r typecheck`, `pnpm lint`, `pnpm -r test` (throwaway Postgres via `BRINKETASK_TEST_DATABASE_URL`), `pnpm -r build`, and `drizzle-kit check`: all passed (`Everything's fine`).
- `nix build --no-link .#checks.x86_64-linux.quality -L`: exit 0 (`core` 418/418, `server` 231/231 incl. 27 task integration + 4 DB migration tests, `web` 6/6).
- `nix flake check -L`: exit 0 (`all checks passed!`, including `brinketask`, `quality`, `nixos`, `nixos-login`, `format`, `shellcheck`, `module-eval`).
- `git diff --check origin/main...HEAD` and diff hygiene scan (no absolute paths, hostnames, private IPs, secrets, or file URLs): clean.

| Package | Test Files | Tests |
| --- | ---: | ---: |
| `packages/core` | 9 passed (9) | **418 passed (418)** |
| `apps/server` (with real Postgres) | 17 passed (17) | **231 passed (231)** |
| `apps/web` | 2 passed (2) | **6 passed (6)** |
| **Total** | **28 passed (28)** | **655 passed (655)** |

## Fix round 2

Addressed all 4 arbitrated items from the PR #11 round-2 review (`reviews/PR11-r2-gpt.md` and `reviews/PR11-r2-claude.md`). Migration `0002_tasks_and_reminders` required no further changes (`drizzle-kit check` clean, `0001 -> 0002` upgrade test passing). Deferred per review arbitration: extracting `visibleTaskCondition` / `resolveExistingCreate` helpers (Claude MINOR 1, tracked in issue #12).

| # | Item | Commit | Regression Test(s) |
| ---: | --- | --- | --- |
| 1 | Date-only `PATCH /tasks/:id` moving `dueDate` before `seriesStart` without a canonical `rrule`/`repeatFrom` change re-anchors `seriesStart` while preserving `occurrenceCount` (both when omitting and when re-sending unchanged recurrence fields); rule documented in `docs/api.md` | `ea90bc8` | `apps/server/src/tasks/tasks.integration.test.ts` — `PATCH moving due date before seriesStart without recurrence change re-anchors seriesStart while preserving occurrenceCount` |
| 2 | Normalize validated UUIDs (`uuidSchema` and `uuidv7Schema`) to lowercase in `packages/core/src/task-schemas.ts` before duplicate detection, fingerprinting, and DB access so mixed-case duplicate inline IDs return `400` and case-only create retries return idempotent `200` | `aee3965` | `packages/core/src/task-schemas.test.ts` — `normalizes validated UUIDs to lowercase and rejects mixed-case duplicates`; `apps/server/src/tasks/tasks.integration.test.ts` — `handles client-ID retries, visible conflicts, cross-user collisions, and duplicate inline IDs on nested resources` |
| 3 | Scope the initial `parentId` metadata lookup in `advanceOrCompleteTask` by active list membership (`list_members` + non-deleted `lists` and task) while preserving parent-before-child lock order (`FOR SHARE` parent then `FOR UPDATE` child) | `84c1691` | `apps/server/src/tasks/tasks.integration.test.ts` — `completion scopes the initial parentId metadata lookup by active list membership while keeping parent-before-child lock order` |
| 4 | Document `POST /tasks` create-retry semantics after edits (`200` returning current task) and deletion (`409 id_conflict`) in `docs/api.md` | `e731cd6` | `apps/server/src/tasks/tasks.integration.test.ts` — `POST /tasks is idempotent on retry with the same client UUIDv7 id + payload and returns 409 on payload mismatch` |
| — | Prettier formatting pass on `packages/core/src/task-schemas.test.ts` | `59fb899` | `pnpm lint` (`eslint . && prettier --check .`) |

### Fix round 2 Verification & Test Counts

- `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `pnpm -r test` (throwaway Postgres via `BRINKETASK_TEST_DATABASE_URL`), and `drizzle-kit check`: all passed (`Everything's fine`).
- `nix build --no-link .#checks.x86_64-linux.quality -L`: exit 0 (`core` 419/419, `server` 233/233 incl. 29 task integration + 4 DB migration tests, `web` 6/6).
- `git diff --check origin/main...HEAD` and diff hygiene scan (no absolute paths, hostnames, private IPs, secrets, or file URLs): clean.

| Package | Test Files | Tests |
| --- | ---: | ---: |
| `packages/core` | 9 passed (9) | **419 passed (419)** |
| `apps/server` (with real Postgres) | 17 passed (17) | **233 passed (233)** |
| `apps/web` | 2 passed (2) | **6 passed (6)** |
| **Total** | **28 passed (28)** | **658 passed (658)** |

## Fix round 3

Addressed both arbitrated items from the PR #11 round-3 review (`reviews/PR11-r3-gpt.md` and `reviews/PR11-r3-claude.md`). Migration `0002_tasks_and_reminders` required no changes (`drizzle-kit check` clean, `0001 -> 0002` upgrade test passing).

| # | Item | Commit | Regression Test(s) |
| ---: | --- | --- | --- |
| 1 | Check membership-visible existing task IDs (including soft-deleted rows) first in `createTask` before parent/list validation, compute `create_fingerprint` strictly from normalized request fields (omitted `listId` stays `null`; never fold in parent's current list), apply the same comparison on the `tasks_pkey` race path, and clarify move/cascade-delete retry wording in `docs/api.md` | `7a76167` | `apps/server/src/tasks/tasks.integration.test.ts` — `POST /tasks retry stays idempotent after moving a task or its parent to another list and returns 409 after parent cascade delete` (plus existing foreign-ID `404` and payload-mismatch `409` tests) |
| 2 | Refactor the completion-lookup test to keep the non-member membership-predicate security assertion across all logged `tasks` queries while asserting parent-before-child lock order by index (first `for share` before first `for update`) instead of fixed query positions or exact lengths | `7cf0986` | `apps/server/src/tasks/tasks.integration.test.ts` — `completion scopes the initial parentId metadata lookup by active list membership while keeping parent-before-child lock order` |

### Fix round 3 Verification & Test Counts

- `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `pnpm -r test` (throwaway Postgres via `BRINKETASK_TEST_DATABASE_URL`), and `drizzle-kit check`: all passed (`Everything's fine`).
- `nix build --no-link .#checks.x86_64-linux.quality -L`: exit 0 (`core` 419/419, `server` 234/234 incl. 30 task integration + 4 DB migration tests, `web` 6/6).
- `git diff --check origin/main...HEAD` and diff hygiene scan (no absolute paths, hostnames, private IPs, secrets, or file URLs): clean.

| Package | Test Files | Tests |
| --- | ---: | ---: |
| `packages/core` | 9 passed (9) | **419 passed (419)** |
| `apps/server` (with real Postgres) | 17 passed (17) | **234 passed (234)** |
| `apps/web` | 2 passed (2) | **6 passed (6)** |
| **Total** | **28 passed (28)** | **659 passed (659)** |

## Fix round 4

Addressed both arbitrated items from the PR #11 round-4 review (`reviews/PR11-r4-gpt.md` and `reviews/PR11-r4-claude.md`). Migration `0002_tasks_and_reminders` required no changes (`drizzle-kit check` clean, `0001 -> 0002` upgrade test passing).

| # | Item | Commit | Regression Test(s) |
| ---: | --- | --- | --- |
| 1 | Run both `createTask` retry paths (explicit-`id` pre-write lookup and `tasks_pkey` unique-violation recovery) via a shared `resolveCreateTaskRetry` helper inside a dedicated `REPEATABLE READ READ ONLY` transaction so visible-row lookup, deletion check, fingerprint comparison, and `hydrateTasks` collection hydration all come from one database snapshot; preserve all round-3 semantics and concurrent identical create recovery | `26bedec` | `apps/server/src/tasks/tasks.integration.test.ts` — `POST /tasks retry stays snapshot-consistent under concurrent parent cascade delete on both pre-write and tasks_pkey paths` (two Postgres connections using narrowly scoped, production-inert `CreateTaskTestHooks`, plus 6-way concurrent identical subtask create race) |
| 2 | Document in `docs/api.md` that `POST /tasks` retry matching compares `listId` as sent (omitting it vs sending a parent's list are different payloads, so clients must resend the exact original body) and pin the behavior with integration assertions | `cbb0d33` | `apps/server/src/tasks/tasks.integration.test.ts` — `POST /tasks retry stays idempotent after moving a task or its parent to another list and returns 409 after parent cascade delete` |

### Fix round 4 Verification & Test Counts

- `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, `pnpm -r test` (throwaway Postgres via `BRINKETASK_TEST_DATABASE_URL`), and `drizzle-kit check`: all passed (`Everything's fine`).
- `nix build --no-link .#checks.x86_64-linux.quality -L`: exit 0 (`core` 419/419, `server` 235/235 incl. 31 task integration + 4 DB migration tests, `web` 6/6).
- `git diff --check origin/main...HEAD` and diff hygiene scan (no absolute paths, hostnames, private IPs, secrets, or file URLs): clean.

| Package | Test Files | Tests |
| --- | ---: | ---: |
| `packages/core` | 9 passed (9) | **419 passed (419)** |
| `apps/server` (with real Postgres) | 17 passed (17) | **235 passed (235)** |
| `apps/web` | 2 passed (2) | **6 passed (6)** |
| **Total** | **28 passed (28)** | **660 passed (660)** |
