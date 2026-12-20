# P1-T19a: Reopen and duplicate tasks (backend)

Branch `p1/reopen-duplicate` from `main`. Implementer Gemini 4 Neon. **Critical** (reminders, task state) -> two
reviewers: GPT and Claude. Needed by the task context menu (T19b). Target < ~600 changed lines excluding tests.

Context: v0.1.0 release blockers decided by Bruno on 2026-12-19 after the T14b gap audit (issue #41): the web UI must
cover everything in SPEC-MVP.md §5 plus the approved prototype's context menu and multi-select
(`design/proposals/gemini-a-v2/NOTES.md` items 4-6, `design/ui-decisions.md`). The prototype is a reference for behaviour
and look, not code to port; build with the existing React + shadcn/ui components and design tokens.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.2, §5.4, §5.5, `DATA-MODEL.md` (tasks, `task_completions`, `reminder_jobs`), `docs/api.md`,
`apps/server/src/tasks/{service,routes,reminder-jobs}.ts`.

## Deliverables
1. **`POST /api/v1/tasks/:id/reopen`** `{ version }`: reopens a completed NON-recurring task or subtask (recurring tasks
   never stay completed except at series end: decide and document whether a series-ended task can be reopened — it should,
   restoring it as open on its last occurrence without advancing). Clears `completed_at/completed_by`, regenerates pending
   reminder jobs only for future fire times (past ones are not sent), bumps `version`, appends a durable
   `kind = 'reopened'` reversal row to `task_completions` referencing the superseded completion (omitted only for
   cascade-completed subtasks, which have no completion row of their own; see `DECISIONS.md` and `docs/api.md`) and
   makes the Completed view drop it. Reopening a subtask whose parent is completed
   reopens it alone (document). 409 on stale version; 404 isolation; same transaction rules as complete.
2. **`POST /api/v1/tasks/:id/duplicate`** `{ id? }` (client UUIDv7 for idempotency): atomic copy of a task with title
   (no "copy" suffix decided by the UI: accept optional `title`), description, priority, tags, date fields, recurrence (series
   restarts), checklist (unchecked), reminders (+ jobs) and its subtasks (open), into the same list, placed right after the
   original (note: when pre-existing siblings already share the source's `sort_key`, the copy is placed immediately after
   the tied group, before the next strictly greater key, without re-keying existing siblings — see `docs/api.md`).
   Idempotent like `POST /tasks`. Subtask duplicate stays under the same parent.
3. Core Zod schemas, `docs/api.md`, isolation cases added to the route-enumerating isolation test.
4. **Tests** (integration, fixed clock): reopen with future/past reminders, series-ended reopen, version conflict, two
   users; duplicate deep copy, idempotent retry, reminder jobs created, limits (5 reminders, 50 tags) preserved.
5. `tasks/P1-T19a-reopen-duplicate-backend.REPORT.md`.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, `pnpm --filter @brinketask/web audit:a11y` (UI tasks) and
`nix flake check` pass; extend the Playwright E2E specs in `dev/testenv/e2e/` for the new flows (fixed clock). i18n: every
new string in the catalog. English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional
Commits; do not push or merge. The report ends with the spec coverage table required by `PROCESS.md`
(one row per requirement of the referenced SPEC sections and prototype items). Report with light and dark screenshots for UI work.
