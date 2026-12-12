# P1-T7: Smart lists backend (Today, Tomorrow, Next 7 Days, Completed, tag view, sort)

Phase 1b, task 7 (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/smart-lists-backend` from `main`. Implementer Gemini 4 Neon;
critical (civil-day / time-zone logic) -> reviewers GPT + Claude. Web UI is NOT part of this task (T8).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.2, §5.3, §5.7,
`DATA-MODEL.md` (tasks, `task_completions`, indexes), `docs/api.md`, `docs/domain/recurrence.md`,
`apps/server/src/tasks/{service,routes,snapshot,clock}.ts`, `apps/server/src/org/service.ts`,
`packages/core/src/{dates,task-schemas,time-zone}.ts`. `users.time_zone` already exists (profile zone); T9a (preferences)
is NOT required. English only; no secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **Pure classification in `packages/core`** (new `smart-lists.ts`, exported): given a task's date fields (`dateKind`,
   `dueDate`, `dueTime`, pinned `timeZone`, `dueAt`), a profile zone and an injected `Temporal.Instant` "now", return
   `{ bucket: 'overdue' | 'today' | 'tomorrow' | 'later' | 'none', civilDay: PlainDate | null }`. Rules (SPEC 5.3):
   civil days in the profile zone; floating datetime = wall clock interpreted in the profile zone; pinned task converted
   from its instant to the profile zone first; all-day overdue when date < today; timed overdue when the instant has
   passed; "Next 7 Days" = today..today+6. Never use `Date`. Exhaustive table-driven tests with a fixed clock: DST
   gaps/overlaps, midnight boundaries, pinned zone different from profile zone (both directions), zone change between two
   evaluations, all-day vs timed, overdue timed task earlier today.
2. **Query endpoints** (`apps/server/src/tasks`), all scoped to the caller's accessible lists (404/empty for others,
   never leaking other users' rows), excluding soft-deleted tasks/lists, subtasks included as their own rows with a
   `parent` reference (`{id, title}`) when their own date matches (SPEC 5.2):
   - `GET /api/v1/views/today` -> `{ overdue: Task[], today: Task[] }`
   - `GET /api/v1/views/tomorrow` -> `{ tasks: Task[] }`
   - `GET /api/v1/views/next7` -> `{ days: { date: 'YYYY-MM-DD', tasks: Task[] }[] }` (7 entries, empty days included)
   - `GET /api/v1/views/completed?cursor=&limit=` -> paginated by completion time desc, includes entries from
     `task_completions` of recurring tasks (one entry per completion, with the task title/list) and completed
     non-recurring tasks; cursor-based, stable under concurrent inserts.
   - `GET /api/v1/tags/:id/tasks` -> open tasks with that tag (tag must belong to the caller, else 404).
   - Only OPEN tasks in the first three; completed ones never appear there. Recurring tasks appear by their CURRENT
     open occurrence only.
   - Optional `?sort=manual|date|priority` on every list endpoint above and on `GET /lists/:id/tasks` (default manual =
     existing sortKey order with `COLLATE "C"`); ties break deterministically (`id`). Document the exact orderings.
   - Use SQL to pre-filter by a conservative `due_date` range (indexed) and the core classifier for the exact bucket, or
     compute exact bounds in SQL; justify the choice in the report and make sure a pinned task whose civil date differs
     between its zone and the profile zone is classified correctly at the range edges (widen the SQL range by one day).
   - The "now" and zone come from the injected clock and `users.time_zone` (never the request).
3. **Core response schemas** for the new payloads (strict Zod, shared with the web), stable error codes.
4. **Tests** (DB integration against Postgres, exact counts, fixed clock): each endpoint for each bucket; subtask with its
   own date appears separately with parent reference, without a date it does not; overdue timed vs all-day; pinned task
   across the zone boundary; profile zone change moves a floating task between buckets; completed view includes N
   recurring completions + M one-off completions in the right order and pages correctly across a cursor; tag view; sort
   modes; soft-deleted tasks/lists excluded; two-user isolation on EVERY new endpoint (404 for foreign tag, empty for
   foreign tasks); index use sanity (no seq scan assertion not required, but explain in the report which index serves
   each query and add one if missing via a generated migration `0005_*.sql`).
5. **Docs**: update `docs/api.md` (endpoints, buckets, orderings, pagination) and the AGENTS.md subsystem map if files change.
6. **Report** `tasks/P1-T7-smart-lists-backend.REPORT.md`: what was built, commands + results, deviations, and a
   "self-review against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm --filter @brinketask/server exec drizzle-kit check`
pass; DB integration tests pass against a throwaway PostgreSQL (see AGENTS.md); `nix build .#checks.x86_64-linux.quality`
passes (Node exit 139 is hardware noise: retry once). If a migration is added, `nix/tests/nixos.nix` migration count must
be updated in the same PR. `git diff --check` clean. Diff focused (< ~1000 changed lines excluding tests; if larger, stop
at a clean boundary and say what remains). Small Conventional Commits. Do not push or merge.
