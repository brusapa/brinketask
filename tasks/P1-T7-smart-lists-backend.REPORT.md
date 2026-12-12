# P1-T7: Smart lists backend — implementation report

Implemented the Phase 1b smart lists backend (Today, Tomorrow, Next 7 Days, Completed, tag task view, and deterministic list sorting) on branch `p1/smart-lists-backend`.

## What was built

1. **Pure classification, sorting & strict Zod schemas in `@brinketask/core`** (`packages/core/src/smart-lists.ts`, `packages/core/src/index.ts`):
   - `classifyTaskForSmartList(task, profileZone, now)` returns `{ bucket: 'overdue' | 'today' | 'tomorrow' | 'later' | 'none', civilDay: Temporal.PlainDate | null }` using `Temporal` exclusively (zero `Date` calendar logic, zero top-level `Temporal` calls).
     - Civil days (`today`, `tomorrow`, `civilDay`) are always evaluated in `profileZone` (normalized via `validateIanaTimeZone`).
     - Floating datetimes (`timeZone: null`) resolve `(dueDate, dueTime)` in `profileZone` with `disambiguation: 'compatible'` (DST spring-forward gap shifts forward; fall-back overlap picks the first instant).
     - Pinned datetimes (`timeZone !== null`) convert their resolved instant (`dueAt`, or resolved in `task.timeZone` when `dueAt` is omitted) into `profileZone` before computing `civilDay`.
     - All-day tasks are `overdue` when `dueDate < today`; timed tasks are `overdue` when `dueInstant < now` (strictly past), preserving `civilDay` (so an overdue timed task earlier today reports `{ bucket: 'overdue', civilDay: today }`).
   - Window helpers: `NEXT_7_DAYS_COUNT = 7`, `getProfileToday`, `getNext7DaysDates`, `isCivilDayInNext7Days` (`today..today+6`).
   - Deterministic sort helpers (`compareTasksForSort`, `sortTasksForView`) supporting `manual | date | priority`:
     - `manual` (default): ASCII byte-wise `sortKey ASC` (`COLLATE "C"`), then `id ASC`.
     - `priority`: `priority DESC` (`5 > 3 > 1 > 0`), then `sortKey ASC`, then `id ASC`.
     - `date`: dated tasks before undated (`NULLS LAST`), ordered by profile-zone `civilDay ASC`, all-day tasks before timed tasks on the same civil day, timed tasks by `dueInstant ASC`, then `sortKey ASC`, then `id ASC`.
   - Strict Zod schemas (`z.strictObject` with stable snake_case error codes): `taskSortModeSchema` (`invalid_sort`), `taskParentRefSchema`, `viewTaskResponseSchema`, `todayViewResponseSchema`, `tomorrowViewResponseSchema`, `next7DayGroupResponseSchema`, `next7ViewResponseSchema`, `tagTasksResponseSchema`, `completedItemResponseSchema`, and `completedViewResponseSchema`.
   - Exhaustive table-driven unit tests in `packages/core/src/smart-lists.test.ts` (33 tests) verified on both Node 24 (`temporal-polyfill`) and Node 26 (native `Temporal`).

2. **Partial indexes & migration `0005_smart_lists_indexes.sql`** (`apps/server/src/db/schema.ts`, `apps/server/drizzle/0005_smart_lists_indexes.sql`, `nix/tests/nixos.nix`, `apps/server/src/db/db.integration.test.ts`):
   - `tasks_open_list_due_date_idx` on `tasks (list_id, due_date) WHERE deleted_at IS NULL AND status = 'open' AND due_date IS NOT NULL`.
   - `tasks_completed_list_completed_at_idx` on `tasks (list_id, completed_at DESC, id DESC) WHERE deleted_at IS NULL AND status = 'completed' AND completed_at IS NOT NULL`.
   - `task_completions_completed_at_id_idx` on `task_completions (completed_at DESC, id DESC) WHERE kind = 'completed'`.
   - Updated NixOS VM migration count in `nix/tests/nixos.nix` from `5` to `6`, and updated `apps/server/src/db/db.integration.test.ts` to verify clean empty-DB install and `0003` -> `0005` upgrade with all new indexes present.

3. **Smart list, tag, completed & sorted list endpoints** (`apps/server/src/tasks/views.ts`, `apps/server/src/tasks/routes.ts`, `apps/server/src/tasks/service.ts`):
   - `GET /api/v1/views/today?sort=manual|date|priority` -> `{ overdue: ViewTaskDto[], today: ViewTaskDto[] }`.
   - `GET /api/v1/views/tomorrow?sort=manual|date|priority` -> `{ tasks: ViewTaskDto[] }`.
   - `GET /api/v1/views/next7?sort=manual|date|priority` -> `{ days: { date: 'YYYY-MM-DD', tasks: ViewTaskDto[] }[] }` (always 7 entries `today..today+6`, empty days included).
   - `GET /api/v1/views/completed?cursor=&limit=` -> `{ items: CompletedItemDto[], nextCursor: string | null }` (default `limit=50`, max `100`, `400 invalid_cursor` / `400 invalid_limit`; ignores any explicit `sort` query param to preserve strict chronological pagination per SPEC §5.7).
     - Combines non-reverted `task_completions` rows (`kind = 'completed'`, deriving `isRecurring` from `tc.snapshot->'task'->>'rrule'` when present so clearing a rule later preserves historical `isRecurring`) with completed non-recurring fallback `tasks` rows that have no matching non-reverted `completed` or `skipped` `task_completions` row (e.g., subtasks completed via `completeSubtasks: true`), excluding skips (`kind = 'skipped'`), reverted completions, and soft-deleted tasks/lists.
     - Opaque base64url keyset cursor encodes `(completed_at [microsecond precision via to_char UTC], source_rank, entry_id)`, validates decoded timestamps strictly to canonical UTC `0001-01-01T00:00:00.000000Z`..`9999-12-31T23:59:59.999999Z` (rejecting year `0000` and non-canonical/leap-second strings with `400 invalid_cursor`), and pushes predicates into each `UNION ALL` arm, staying stable under concurrent inserts.
   - `GET /api/v1/tags/:id/tasks?sort=manual|date|priority` -> `{ tasks: ViewTaskDto[] }` (`404 not_found` for foreign/deleted tags).
   - Extended `GET /api/v1/lists/:id/tasks` with optional `?sort=manual|date|priority`.
   - All read endpoints execute in a single `REPEATABLE READ READ ONLY` transaction, derive `"now"` and `profileZone` exclusively from the injected `InstantClock` and `users.time_zone`, scope strictly by active `list_members` (`lists.deleted_at IS NULL`), exclude soft-deleted tasks/lists, fall back per-row to `'UTC'` (or skip corrupted schedules) with log-safe warnings if a stored task or user time zone is no longer resolvable (so one bad record never 500s a whole view), and hydrate subtasks as standalone rows with `parent: { id, title }` (`parent: null` for top-level tasks).

4. **Integration tests & documentation**:
   - Added `apps/server/src/tasks/views.integration.test.ts` (7 comprehensive integration tests against real PostgreSQL with fixed clocks, exact counts, strict Zod schema validation on every response, regressions for terminal skip + `rrule: null`, cursor year-`0000`/leap-second bounds, ignored `sort` on Completed, and bad stored task/user time zones with log-safe warning assertions).
   - Updated `docs/api.md`, `DATA-MODEL.md`, and `AGENTS.md`.

## Design justification: SQL pre-filter + core classifier & index map

### Conservative SQL pre-filter vs exact bounds in SQL

We chose a **conservative indexed SQL `due_date` pre-filter widened by +/- 2 days** followed by exact classification via `@brinketask/core`'s `classifyTaskForSmartList`:

- **Single source of truth:** Civil-day calculation, floating wall-clock resolution with `disambiguation: 'compatible'`, and pinned-zone conversion live in one pure Temporal module (`packages/core/src/smart-lists.ts`), eliminating PostgreSQL-vs-ICU tzdata drift and subtle `AT TIME ZONE` DST discrepancies.
- **Why +/- 2 days instead of +/- 1 day:** The widest offset spread between regional IANA zones is 25 hours (`Pacific/Pago_Pago` UTC-11 vs `Pacific/Kiritimati` UTC+14), which can shift a pinned task's civil date by up to 2 calendar days in either direction. Widening the SQL window by +/- 2 days (`today`: `due_date <= today + 2`; `tomorrow`: `[today - 1, today + 3]`; `next7`: `[today - 2, today + 8]`) keeps the candidate set tiny while guaranteeing zero false negatives for every pair of IANA zones (verified by integration tests using `Pacific/Pago_Pago` and `Pacific/Kiritimati`).

### Index map per query (verified with PostgreSQL `EXPLAIN`)

| Query | Serving indexes |
| --- | --- |
| `GET /lists/:id/tasks` | `tasks_list_status_sort_key_idx` `(list_id, status, sort_key) WHERE deleted_at IS NULL` |
| `GET /views/today`, `/views/tomorrow`, `/views/next7` | `list_members_user_id_idx` + `lists_pkey` for accessible lists, then `tasks_open_list_due_date_idx` `(list_id, due_date) WHERE deleted_at IS NULL AND status = 'open' AND due_date IS NOT NULL` (avoids scanning historical completed tasks) |
| `GET /tags/:id/tasks` | `tags_pkey` (`owner_id` + `deleted_at IS NULL`), `task_tags_tag_id_idx` / `task_tags_task_id_tag_id_pk`, `tasks_pkey`, `list_members_list_id_user_id_pk`, `lists_pkey` |
| `GET /views/completed` (Branch 1: `task_completions`) | `task_completions_completed_at_id_idx` `(completed_at DESC, id DESC) WHERE kind = 'completed'`, `task_completions_reverts_id_key` for `NOT EXISTS` reversion anti-join, `list_members_list_id_user_id_pk`, `lists_pkey` |
| `GET /views/completed` (Branch 2: completed non-recurring `tasks`) | `tasks_completed_list_completed_at_idx` `(list_id, completed_at DESC, id DESC) WHERE deleted_at IS NULL AND status = 'completed' AND completed_at IS NOT NULL`, `list_members_list_id_user_id_pk`, `lists_pkey` |

## Commit subjects

- `feat(db): add smart lists partial indexes in migration 0005`
- `feat(core): add smart list classifier, sort comparator, and view schemas`
- `feat(server): add smart list, tag, completed views and task sort modes`
- `test(server): add Postgres integration tests for smart lists, tag view, completed view, and sorting`
- `docs: document smart list views, sorting, pagination, and indexes`
- `fix(test): align createApp auth options in views integration test`
- `docs: add P1-T7 smart lists backend report`
- `docs(review): PR25 r1 Claude review`
- `docs: add PR25 round 1 GPT review`
- `fix(server): exclude skipped tasks from completed fallback and validate cursor bounds`
- `fix(server): handle invalid stored time zones per row without 500`
- `test(server): add regressions for completed fallback, cursor bounds, sort, and bad zones`
- `docs(api): clarify completed sort behavior and cross-list manual sort ordering`
- `docs: update P1-T7 report for PR25 round-1 review fixes`

## Verification commands and results

| Command | Result |
| --- | --- |
| `nix develop -c pnpm typecheck` | Passed (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`). |
| `nix develop -c pnpm lint` | Passed (`eslint . && prettier --check .`). |
| `nix develop -c pnpm test` | Passed (`core`: 12 files / 459 tests; `web`: 7 files / 138 tests; `server` unit: 16 files / 240 tests, 6 DB files skipped without URL). |
| Node 26 native `Temporal` (`./node_modules/.bin/vitest run --root packages/core`) | Passed (`v26.12.1`, `typeof globalThis.Temporal === 'object'`, 12 files / 459 tests; `@brinketask/core` unchanged in r1). |
| `nix develop -c pnpm build` | Passed (`core`, `server`, `web`). |
| `nix develop -c pnpm --filter @brinketask/server exec drizzle-kit check` | Passed (`Everything's fine`). |
| Throwaway PostgreSQL (`BRINKETASK_TEST_DATABASE_URL`) `pnpm --filter @brinketask/server test` | Passed: 22 test files / 363 tests passed, 0 skipped. |
| PostgreSQL `EXPLAIN (COSTS OFF)` with `enable_seqscan = off` | Confirmed planner selects `tasks_open_list_due_date_idx`, `task_completions_completed_at_id_idx`, `task_completions_reverts_id_key`, `tasks_completed_list_completed_at_idx`, `task_tags_task_id_tag_id_pk`, and `list_members_list_id_user_id_pk`. |
| `nix build --no-link .#checks.x86_64-linux.quality .#checks.x86_64-linux.format .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.module-eval -L` | Passed (all 4 Nix checks green after round-1 fixes). |
| `git diff --check main..HEAD` | Clean (exit 0). |

Verbatim command output after PR #25 round-1 fixes (checkout root path redacted to `<repo>`):

```text
=== pnpm typecheck ===
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/server typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done

=== pnpm lint ===
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!

=== pnpm test ===
$ pnpm -r test
Scope: 3 of 4 workspace projects
packages/core test$ vitest run
packages/core test:  Test Files  12 passed (12)
packages/core test:       Tests  459 passed (459)
packages/core test: Done
apps/web test$ vitest run
apps/web test:  Test Files  7 passed (7)
apps/web test:       Tests  138 passed (138)
apps/web test: Done
apps/server test$ vitest run
apps/server test:  Test Files  16 passed | 6 skipped (22)
apps/server test:       Tests  240 passed | 123 skipped (363)
apps/server test: Done

=== drizzle-kit check ===
No config path provided, using default 'drizzle.config.ts'
Reading config file '<repo>/apps/server/drizzle.config.ts'
Everything's fine 🐶🔥

=== server DB integration tests ===
$ vitest run
 ✓ src/auth/auth.integration.test.ts (50 tests) 1975ms
 ✓ src/db/db.integration.test.ts (4 tests) 344ms
 ✓ src/org/org.integration.test.ts (12 tests) 1719ms
 ✓ src/scheduler/scheduler-push.integration.test.ts (19 tests) 2430ms
 ✓ src/tasks/tasks.integration.test.ts (31 tests) 3104ms
 ✓ src/tasks/views.integration.test.ts (7 tests) 1405ms

 Test Files  22 passed (22)
      Tests  363 passed (363)
```

## Decisions and deviations

- **Overdue timed task earlier today in `next7`:** In `/views/today`, a timed task whose instant passed earlier today is placed in `overdue` (not `today`). In `/views/next7` (which has 7 day buckets `today..today+6` and no separate `overdue` section), tasks are grouped by their profile-zone `civilDay`, so an open timed task earlier today still appears under today's date rather than disappearing from the 7-day plan, while tasks with `civilDay < today` appear only in `/views/today`'s `overdue` list.
- **`GET /api/v1/views/completed` ignores `sort`:** Although the task brief requested optional `?sort=manual|date|priority` on every listed endpoint, SPEC §5.7 explicitly orders Completed chronologically by completion time descending for stable cursor pagination. Accordingly, `/views/completed` always paginates by `(completedAt DESC, sourceRank DESC, entryId DESC)` and ignores any explicit `sort` query parameter (documented in `docs/api.md` and covered by integration tests).
- **`manual` sort in cross-list views:** In aggregate views (`today`, `tomorrow`, `next7`, `/tags/:id/tasks`), `manual` orders by each task's stored `sortKey ASC` (`COLLATE "C"`), tie-broken by `id ASC`. Because tasks span different lists and subtasks carry sibling-scoped sort keys, this gives a deterministic, stable default order rather than a user-arranged cross-list order (documented in `docs/api.md`; clients wanting semantic cross-list ordering should pass `?sort=date` or `?sort=priority`).
- **SQL pre-filter margin (+/- 2 days):** The brief suggested widening the SQL range by one day; we widened by two days to cover the full 25-hour regional IANA spread (`Pacific/Pago_Pago` UTC-11 <-> `Pacific/Kiritimati` UTC+14).
- **Resilience to invalid stored time zones:** If a stored `tasks.time_zone` or `users.time_zone` fails `validateIanaTimeZone` (e.g., after a future tzdata link removal), smart-list classification and `?sort=date` fall back per-row to `'UTC'` (preserving stored `due_at` instants) or safely skip corrupted schedules with structured, log-safe warnings (`taskId`/`userId`, `errorCode`, `fallback` only — never titles, secrets, or raw DB errors) instead of failing the whole view with `500`.
- **Diff-size overrun:** Excluding tests, `nix/tests/nixos.nix`, Drizzle's generated snapshot `0005_snapshot.json`, and review/report Markdown, `git diff --numstat main..HEAD` totals **1,411 changed lines** (**1,373** production + migration/journal lines across `packages/core` and `apps/server`, plus **38** binding doc lines across `docs/api.md`, `DATA-MODEL.md`, and `AGENTS.md`), exceeding the brief's `< ~1,000`-line guideline. The overrun comes from the strict Zod view schemas, shared Temporal classifier and sort comparator, pushed-down keyset `UNION ALL` Completed SQL, and round-1 hardening (snapshot-backed `isRecurring`, skipped-event fallback exclusion, cursor timestamp bounds, and per-row time-zone fallback); all changes are cohesive to P1-T7 with no unrelated edits.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Concurrency & lock ordering:** All new endpoints are read-only and run inside a single `REPEATABLE READ READ ONLY` transaction; no write locks or lock-order changes were introduced.
- [x] **Snapshots & consistency:** Multi-query reads (`readUserTimeZone`, accessible lists, candidate tasks, parent-ref lookup, `hydrateTasks`, and Completed page + `tagIds` hydration) each execute inside one `REPEATABLE READ READ ONLY` snapshot so concurrent moves/deletes cannot produce torn DTOs.
- [x] **Authorization & isolation:** Every smart list, tag view, and completed query scopes strictly by active `list_members` (`lists.deleted_at IS NULL`, `tasks.deleted_at IS NULL`), and `GET /tags/:id/tasks` additionally verifies `tags.owner_id = userId AND tags.deleted_at IS NULL` (`404 not_found` otherwise). Two-user isolation and `401` unauthenticated checks are verified on every new endpoint.
- [x] **Input validation & API contracts:** New response and query schemas use `z.strictObject` with stable snake_case error codes (`invalid_sort`, `invalid_cursor`, `invalid_limit`, `invalid_uuid`, `unknown_field`); response schemas accept `timeZone` as `z.string().nullable()` so client ICU skew never breaks reads; malformed cursors/limits/sort values return `400`, never `500`.
- [x] **Time zones, DST & clocks:** Zero `Date` calendar math; all classification and date-sort logic lives in `packages/core/src/smart-lists.ts` using `Temporal` and `validateIanaTimeZone` (`normalizeRegionTimeZone`); server views use only the injected `InstantClock` and `users.time_zone`; DST gaps/overlaps, midnight boundaries, pinned cross-zone shifts, and profile-zone changes are covered by fixed-clock unit and Postgres integration tests.
- [x] **Secrets, logging & error hygiene:** No raw DB errors, secrets, or sensitive data appear in logs, responses, or tests.
- [x] **Nix & migrations:** Migration `0005_smart_lists_indexes.sql` generated via `drizzle-kit generate`, verified with `drizzle-kit check`, and `nix/tests/nixos.nix` migration count updated to `6` in the same PR.
- [x] **Tests:** Core unit tests ran on both Node 24 (`temporal-polyfill`) and Node 26 (native `Temporal`); Postgres integration tests assert exact counts, exact IDs/orderings, cursor stability under concurrent inserts, and microsecond precision.
- [x] **Docs & report hygiene:** `docs/api.md`, `DATA-MODEL.md`, and `AGENTS.md` updated in sync; `git diff --check` clean; diff scan confirmed zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or filesystem links; `research/` and `spikes/` untouched.
