# P1-T2: Domain schema + task/reminder REST API

Phase 1, task 2 of the Phase 1a vertical slice (plan in `tasks/P1-T1-core-recurrence.md`). Work on branch
`p1/task-api` (from `main`, which already contains the P1-T1 engine in `packages/core`). Critical area (migrations,
recurrence, reminders, permissions): two cross-family reviewers.

## Read first
`SPEC-MVP.md` §4 (authorization: 404 for other users' lists, Origin CSRF check), §5.1–5.5, §8; `DATA-MODEL.md`
(conventions, `tasks`, `checklist_items`, `task_completions`, `reminders`, `reminder_jobs`, integrity rules);
`DECISIONS.md` (all "Recurrence engine" decisions are binding); `PROCESS.md`; `docs/domain/recurrence.md` and
`packages/core/src/*` (use the P1-T1 engine; do not reimplement recurrence, DST or reminder math in the server);
`apps/server/src/db/*`, `apps/server/drizzle/*`, `apps/server/src/app.ts`, `apps/server/src/auth/*` (session middleware,
user creation with Inbox + `list_members`).

Write everything in English. Never commit secrets, internal IPs, hostnames, usernames or absolute home paths.

## Goal
Persist tasks with dates, recurrence and reminders, and expose the task API the web slice (P1-T4) needs, so that:
create a weekly task with 2 reminders in the Inbox → exactly 2 pending `reminder_jobs` → complete → 0 pending jobs for
the previous occurrence and exactly 2 for the next → undo restores the previous state exactly. No scheduler, no push
delivery, no UI (P1-T3/T4).

## Deliverables
1. **Migration `0002_tasks_and_reminders`** (Drizzle, forward-only, generated + reviewed SQL) creating, per
   DATA-MODEL.md: `tasks` (incl. composite FK (parent_id, list_id), CHECK parent_id <> id, no-grandchildren trigger,
   CHECK subtasks have no rrule, `search_vector` generated column + GIN, pg_trgm title index, the listed partial
   indexes), `checklist_items`, `task_completions` (append-only; at most one current completion/skip per
   (task_id, occurrence_date, occurrence_time) with NULLS NOT DISTINCT semantics, enforced in the transaction with
   `FOR UPDATE` on the task), `reminders` (CHECK offset_minutes xor days_before/at_time), `reminder_jobs` (all
   columns and indexes from DATA-MODEL.md, incl. `idempotency_key` UNIQUE and `snoozed_from_job_id`). Do NOT create
   tags/task_tags, push_subscriptions, notification_* tables (later tasks). Sort keys use collation "C".
2. **Repository/service layer** in `apps/server/src/tasks/` (or similar): every query scoped by list membership; a
   task of a list where the user is not a member behaves as nonexistent (404). Optimistic concurrency via `version`
   (mismatch → 409 `version_conflict`), `updated_at`/`version` bumped on every change.
3. **REST endpoints under `/api/v1`** (JSON; Zod request/response schemas from `packages/core`; stable error codes;
   mutating requests keep the existing Origin check):
   - `GET /lists` (the user's lists; Inbox first) — read only, enough for the slice.
   - `GET /lists/:id/tasks` (open top-level tasks with their subtasks, checklist and reminders, manual order).
   - `POST /tasks` (client may send a UUIDv7 `id`; idempotent on retry with the same id+payload), `GET /tasks/:id`,
     `PATCH /tasks/:id` (requires `version`; title, description, priority, list move incl. subtasks, date kind/date/
     time/zone pin, rrule + repeat_from, sort_key via fractional indexing), `DELETE /tasks/:id` (soft delete incl.
     subtasks; cancels pending jobs).
   - Subtasks (`parent_id`), checklist items (CRUD + reorder) and reminders (CRUD, max 5 per task validated with
     `SELECT … FOR UPDATE` on the task, incompatible with `date_kind` → 400) — as nested resources or fields, your
     choice, documented.
   - `POST /tasks/:id/complete` (body: `version`, optional `completeSubtasks` for non-recurring parents with open
     subtasks; recurring tasks advance per SPEC §5.4 steps 1–4 using `nextOccurrence`, subtasks reopened and shifted by
     the same number of civil days, checklist unchecked, series end completes the task for good),
     `POST /tasks/:id/skip` (advance without a completion record but with a `skipped` row so COUNT consumes),
     `POST /tasks/:id/undo` (body: the completion/skip id; inserts a `reverted` row, restores task, subtasks,
     checklist and reminders/jobs from `snapshot`; only if the task is still at `task_version + 1`, otherwise 409
     `cannot_undo`). Server-side undo window: at most 60 s after the completion (the UI toast is 10 s; the margin
     absorbs latency) — flag in the report.
   - Undo of delete (`POST /tasks/:id/restore`, same version rule and 60 s window).
   - `PATCH /me` for `timeZone` (shared validator from core); on change, recompute in the same transaction the pending
     `fire_at` of jobs of **floating** tasks of that user (pinned tasks unchanged).
4. **Reminder job materialization** (pure server code, no timers): for every task change that affects date,
   recurrence, reminders, completion, skip, undo, delete or zone, cancel/regenerate pending `reminder_jobs` **in the
   same transaction**: one pending job per reminder for the task's current occurrence, `fire_at` from
   `computeReminderFireAt` in the effective zone, `generation = tasks.version` after the change, deterministic
   `idempotency_key`. Jobs whose `fire_at` is already in the past at creation time are still created as pending (the
   P1-T3 scheduler applies the 1 h expiry rule). Inject the clock (`now`) so tests are deterministic.
5. **`due_at`** maintained for pinned tasks only (recomputed on date/time/zone/recurrence changes).
6. **OpenAPI**: if the project already generates `/api/v1/openapi.json`, add the new routes; otherwise list the
   endpoints in `docs/api.md` and note generation as a follow-up in the report.
7. **Tests** (vitest; integration against real Postgres the same way existing DB tests run, incl. the Nix `quality`
   check): the Phase 1a scenario (weekly task, 2 reminders → 2 pending jobs; complete → 0 pending for the old occurrence,
   exactly 2 for the next, correct `fire_at`; undo → exactly the original 2 jobs pending again and task state equal to
   the snapshot); skip consumes COUNT; series end; repeat_from=completion; DST cases end-to-end through the API;
   floating vs pinned task after `PATCH /me` zone change; 409 on stale version; 5-reminder limit; reminder/date-kind
   mismatch 400; subtask rules (same list on move, no grandchildren, no rrule); **isolation: a second user gets 404 on
   every new endpoint** for the first user's lists/tasks/reminders; concurrency test: two parallel completes of the same
   occurrence produce exactly one completion; migration applies cleanly on an empty DB and on a DB at 0001 with users.
8. **`tasks/P1-T2-task-api.REPORT.md`**: what you built, endpoint list, decisions you took (flag them), commands run with
   output tails and test counts.

9. **Issue #10 follow-ups** (small, separate commit `chore(core): ...`, closes #10): fix the generator header
   regeneration recipe (no hard-coded absolute dir; `mktemp -d` or relative + `mkdir -p`); make the provenance header
   reflect the actual inputs (or require backzone/zone.tab); add an explicit, commented `PRODUCT_ALIASES` override for
   `EST5EDT`/`CST6CDT`/`MST7MDT`/`PST8PDT` -> regional zones emitted regardless of tzdata version, and one sentence in
   `docs/domain/recurrence.md` that the server runtime may ship newer tzdata than the table; label the historical
   298-test table in `tasks/P1-T1-core-recurrence.REPORT.md`. The generated table content must stay identical for
   tzdata 2026a (verify byte-for-byte except the header).

## Acceptance criteria (measurable)
- `pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build`, `pnpm lint` pass; `nix flake check` passes (incl. `quality`
  with Postgres and the `nixos`/`nixos-login` VM checks).
- The Phase 1a job-count assertions above pass in an automated test (exact counts, not "at least").
- Every new endpoint has an automated cross-user 404 test.
- No `Date` for calendar logic in new server code (instants from an injected clock converted via Temporal).
- `git diff --check origin/main...HEAD` clean; greps for secrets, IPs, home paths clean.
- Do not use the shared Podman test pod (`dev/testenv/up.sh`); use the test DB mechanism the repo already has.

## Out of scope
Scheduler loop, push subscriptions, Web Push, action tokens, snooze (P1-T3); web UI (P1-T4); tags, folders CRUD, list
CRUD beyond `GET /lists`, smart lists, search endpoints, quick-add parser (Phase 1b).
