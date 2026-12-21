# P1-T22a0: Sidebar counts endpoint — Report

Branch: `p1/sidebar-counts`

## What was built

1. **Shared Zod response schema (`packages/core/src/smart-lists.ts`, `packages/core/src/index.ts`, `packages/core/src/smart-lists.test.ts`)**
   - Added strict response schemas `smartCountsSchema` (`SmartCountsDto`) and `countsResponseSchema` (`CountsResponse`) representing `{ smart: { today, tomorrow, next7, inbox }, lists: { [listId]: n }, tags: { [tagId]: n } }` with non-negative integer counts, UUID record keys, and `unknown_field` rejection via `z.strictObject`.
   - Intentionally omitted `completed` (history is unbounded and displays no sidebar badge).
   - Added unit tests covering valid populated and empty payloads as well as rejection of extra keys (including `smart.completed`), negative numbers, non-integers, and non-UUID keys.

2. **Backend endpoint `GET /api/v1/counts` (`apps/server/src/tasks/counts.ts`, `apps/server/src/tasks/views.ts`, `apps/server/src/tasks/routes.ts`)**
   - Extracted and reused existing helpers from `apps/server/src/tasks/views.ts`: `readUserTimeZone`, `loadAccessibleLists` (shared with `loadAccessibleListIds`), `classifyRowSafely` (narrowed to `SmartListCandidateRow`), and `PINNED_DATE_PADDING_DAYS`.
   - Implemented `getSidebarCounts` inside one `REPEATABLE READ READ ONLY` transaction with a constant number of queries (no N+1, no schema change, no migration):
     - Loads profile time zone (`readUserTimeZone`), active accessible lists via `list_members` + `lists.deleted_at IS NULL` (`loadAccessibleLists`), and active caller-owned tags (`tags.owner_id = userId AND tags.deleted_at IS NULL`).
     - Aggregates open top-level non-deleted tasks per accessible list (`parent_id IS NULL`), matching `GET /api/v1/lists/:id/tasks` (including `smart.inbox` from the user's Inbox list and explicit `0` entries for empty accessible lists).
     - Aggregates open non-deleted tasks and subtasks with active parents per active owned tag (`LEFT JOIN tasks parent_task ON parent_task.id = tasks.parent_id AND parent_task.deleted_at IS NULL`), matching `GET /api/v1/tags/:id/tasks` (with explicit `0` entries for unused active tags).
     - Queries narrow date columns for open non-deleted dated tasks (with active parents) up to `today + 6 + PINNED_DATE_PADDING_DAYS` and classifies each row once via `classifyRowSafely` + `isCivilDayInNext7Days`, matching `GET /api/v1/views/today` (`overdue + today`), `GET /api/v1/views/tomorrow`, and `GET /api/v1/views/next7` (including timed tasks earlier today counted in both `today` and `next7`, and UTC fallback for invalid stored zones).
   - Registered `GET /api/v1/counts` in `apps/server/src/tasks/routes.ts` behind `requireUserId` (`401 unauthenticated`) with `Cache-Control: no-store`.

3. **Web API client (`apps/web/src/api/tasks.ts`, `apps/web/src/api/views.ts`, `apps/web/src/api/views.test.ts`)**
   - Added `counts(signal?: AbortSignal): Promise<CountsResponse>` in `apps/web/src/api/tasks.ts` (re-exported from `apps/web/src/api/views.ts`) calling `GET /api/v1/counts` and parsing the response with `countsResponseSchema`.
   - Made no UI changes (left for P1-T22a).
   - Added unit test verifying request URL, `AbortSignal` forwarding, schema parsing, and `401` `ApiError('unauthenticated')` mapping.

4. **Server integration & isolation tests (`apps/server/src/tasks/counts.integration.test.ts`, `apps/server/src/isolation.integration.test.ts`)**
   - Added fixed-clock PostgreSQL integration tests asserting exact parity between `GET /api/v1/counts` and every corresponding existing endpoint (`/views/today`, `/views/tomorrow`, `/views/next7`, `/lists/:id/tasks` for all accessible lists including Inbox, `/tags/:id/tasks` for all owned tags), plus exact expected totals:
     - `401 unauthenticated` without session and `Cache-Control: no-store`.
     - Empty account (`{ smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 }, lists: { [inboxId]: 0 }, tags: {} }`).
     - Seeded multi-list / multi-tag user with overdue all-day, earlier-today timed, today, tomorrow, next7 mid/boundary, beyond-next7, undated, recurring, completed, completed-parent with open subtask, soft-deleted tasks/parents/lists/tags, DB-orphaned subtask, and a second user's data.
     - DST spring-forward (`America/New_York` 2026-03-08 gap and local-day boundary with pinned cross-zone tasks across multiple clock instants) and cross-midnight DST fall-back (`America/Havana` 2026-11-01).
     - Invalid stored task `time_zone` and invalid stored user profile `time_zone` falling back to `'UTC'` with structured warnings and full view parity.
   - Added `GET /api/v1/counts` to the exhaustive route table in `apps/server/src/isolation.integration.test.ts`.

5. **Documentation (`docs/api.md`)**
   - Documented `GET /api/v1/counts`, `CountsResponse`, single-snapshot semantics, parity rules, zero-count keys, exclusion of Completed, and invalid-zone fallback under Smart Lists & Views.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Transactions & concurrency:** Runs in one `REPEATABLE READ READ ONLY` snapshot with a constant number of queries (no locks, no N+1, no torn reads across views/lists/tags).
- [x] **Authorization & isolation:** Scopes lists by active `list_members` (`lists.deleted_at IS NULL`) and tags by `owner_id` (`tags.deleted_at IS NULL`); excludes soft-deleted tasks and subtasks of soft-deleted parents; never leaks another user's IDs or counts; covered by both `counts.integration.test.ts` and `isolation.integration.test.ts`.
- [x] **Schemas, dates & zones:** Uses `z.strictObject` (`CountsResponse`), zero `Date` calendar math, and reuses `views.ts` helpers (`readUserTimeZone`, `loadAccessibleLists`, `classifyRowSafely`, `PINNED_DATE_PADDING_DAYS`); DST/local-day and invalid-zone fallback tested with fixed clocks.
- [x] **Hygiene:** No new dependencies, no migrations/schema changes, no UI changes, diff well under 600 non-test lines (~255 changed lines excluding tests), `git diff --check` clean, no secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-scheme links.

## Commits

- `feat(core): add CountsResponse schema for sidebar counts`
- `feat(server): add GET /api/v1/counts sidebar counts endpoint`
- `feat(web): add api.counts() client for GET /api/v1/counts`
- `test(server): add sidebar counts parity and isolation integration tests`
- `docs(api): document GET /api/v1/counts endpoint`
- `docs(tasks): add P1-T22a0 sidebar counts report`

## Verification

All workspace checks ran inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, throwaway private-socket PostgreSQL `18.7`), plus Node `v26.12.1` native Temporal for `@brinketask/core`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors, 0 warnings, formatting clean) |
| `pnpm test` (unit suite) | Pass (`@brinketask/core`, `@brinketask/web`, `@brinketask/server` unit tests) |
| `pnpm build` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm --filter @brinketask/core test` (Node `v24.22.3`) | Pass — 16 test files, **600 passed** |
| `node node_modules/vitest/vitest.mjs run --root packages/core` (Node `v26.12.1`) | Pass — 16 test files, **600 passed** |
| `pnpm --filter @brinketask/web test` | Pass — 16 test files, **358 passed** |
| `pnpm --filter @brinketask/server test` (throwaway PostgreSQL `18.7`) | Pass — 32 test files, **455 passed** (`counts.integration.test.ts`: 5/5; `isolation.integration.test.ts`: 4/4 across all 53 concrete routes) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `git diff --check` | Pass (clean) |

## Spec coverage

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| `GET /api/v1/counts` returning `{ smart: { today, tomorrow, next7, inbox }, lists: { [listId]: n }, tags: { [tagId]: n } }` (no Completed count) | `apps/server/src/tasks/counts.ts` (`getSidebarCounts`), `apps/server/src/tasks/routes.ts` | `apps/server/src/tasks/counts.integration.test.ts`, `packages/core/src/smart-lists.test.ts` | done |
| Exact parity with existing endpoints (Today = overdue + today, Tomorrow, Next 7 Days, Inbox, lists with top-level subtask rule, tags with open tasks + subtasks) | `apps/server/src/tasks/counts.ts` | `apps/server/src/tasks/counts.integration.test.ts` (`assertFullParity`) | done |
| Reuse `views.ts` helpers (`classifyRowSafely`, `loadAccessibleLists`/`loadAccessibleListIds`, `readUserTimeZone`, `PINNED_DATE_PADDING_DAYS`), local-day boundaries, and invalid-stored-zone fallback | `apps/server/src/tasks/views.ts`, `apps/server/src/tasks/counts.ts` | `apps/server/src/tasks/counts.integration.test.ts` (DST/local-day & invalid stored zone tests) | done |
| Only accessible lists, owned active tags, no deleted lists/tasks/tags, no other user's data | `apps/server/src/tasks/counts.ts` | `apps/server/src/tasks/counts.integration.test.ts`, `apps/server/src/isolation.integration.test.ts` | done |
| Single `REPEATABLE READ READ ONLY` transaction, constant query count (no N+1), no migration / schema change | `apps/server/src/tasks/counts.ts` | `apps/server/src/tasks/counts.integration.test.ts`, `drizzle-kit check` | done |
| Shared Zod response schema `CountsResponse` in `packages/core` | `packages/core/src/smart-lists.ts`, `packages/core/src/index.ts` | `packages/core/src/smart-lists.test.ts` | done |
| Endpoint documented in `docs/api.md` | `docs/api.md` | Reviewed against implementation and `countsResponseSchema` | done |
| Web client `api.counts()` in `apps/web/src/api` typed with `countsResponseSchema`, no UI changes | `apps/web/src/api/tasks.ts`, `apps/web/src/api/views.ts` | `apps/web/src/api/views.test.ts` | done |
| Server DB integration tests: parity across all buckets/lists/tags/subtasks/deletions/other user, DST/local-day boundary, invalid stored zone, 401 without session, empty account | `apps/server/src/tasks/counts.integration.test.ts`, `apps/server/src/isolation.integration.test.ts` | `pnpm --filter @brinketask/server test` (with throwaway PostgreSQL) | done |
| Report `tasks/P1-T22a0-sidebar-counts.REPORT.md` with spec coverage table | `tasks/P1-T22a0-sidebar-counts.REPORT.md` | Verified with `pnpm lint` and `git diff --check` | done |
