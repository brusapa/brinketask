# P1-T22a0 — Sidebar counts endpoint (backend dependency of P1-T22a)

Read first: AGENTS.md, docs/CONVENTIONS.md, DATA-MODEL.md, tasks/P1-T22a-visual-fidelity-lists.md (+ its REPORT on
branch p1/visual-fidelity-lists, "Evidence and required change"). Write everything in English. Self-review against
docs/CONVENTIONS.md before finishing. Keep the diff small (< ~600 changed lines excluding tests).

## Goal
The approved prototype shows open-task counts next to every smart view, list and tag in the sidebar. The web app has
no cheap way to get them. Add ONE authenticated read-only endpoint; no migration, no schema change.

## Deliverables
1. `GET /api/v1/counts` (apps/server/src/tasks/routes.ts + a new `apps/server/src/tasks/counts.ts`) returning
   `{ smart: { today, tomorrow, next7, inbox }, lists: { [listId]: n }, tags: { [tagId]: n } }`.
   - No count for Completed (history is unbounded; the UI shows no badge there).
   - Each number MUST equal the number of task rows the corresponding existing endpoint returns for the same user at
     the same instant: Today = overdue + today (views/today), Tomorrow, Next 7 Days, Inbox = open tasks in the user's
     Inbox list, list = open tasks the list endpoint returns (same subtask rule), tag = tasks the tag endpoint returns.
   - Reuse the existing classification/predicate helpers in views.ts (`classifyRowSafely`, `loadAccessibleListIds`,
     `readUserTimeZone`, same local-day boundaries and invalid-stored-zone fallback). Do not re-implement the date rules;
     extract shared helpers if needed. Only lists accessible to the user, never deleted lists/tasks, no other user's data.
   - One repeatable-read, read-only transaction (like the views). No N+1: at most a constant number of queries.
2. Shared Zod response schema in packages/core (`CountsResponse`), documented in docs/api.md.
3. Web client: `api.counts()` in apps/web/src/api (typed with the core schema). NO UI changes (T22a does the UI).
4. Tests (server integration, fixed clock, DB): for a seeded user with overdue/today/tomorrow/next7/undated/Inbox,
   several lists, tags, subtasks, deleted tasks/lists, tasks of another user, a user in a zone with a DST/local-day
   boundary case, and an invalid stored task zone: assert for EVERY key that the count equals the length of the
   corresponding existing endpoint response (parity test), plus 401 without session and empty-account result.
5. REPORT `tasks/P1-T22a0-sidebar-counts.REPORT.md` with the spec coverage table (requirement | where | tests | status).

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, DB integration tests, `git diff --check` pass; no new
dependencies; no secrets/paths; Conventional Commits.
