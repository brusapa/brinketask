# P1-T5: Organization backend (folders, lists, tags, move)

Phase 1b, task 5 (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/organization-backend` from `main`. Implementer Gemini 4 Neon;
critical (authorization, reminder jobs, migration) -> reviewers GPT + Claude. Web UI is NOT part of this task (T6).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.1-5.2,
`DATA-MODEL.md` (Organization, Tasks, "Key integrity rules"), `docs/api.md`, and the existing code in
`apps/server/src/db/schema.ts` (folders/lists/list_members already exist; check whether `tags`/`task_tags` exist and
whether lists/folders have `deleted_at`/`version`), `apps/server/src/tasks/{service,routes,reminder-jobs}.ts`,
`packages/core/src/task-schemas.ts`, `packages/core/src/sort-key.ts`. English only; no secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **Migration `0004_organization.sql`** (generated with `pnpm --filter @brinketask/server db:generate`; never edit a
   merged migration): add what is missing per DATA-MODEL (`tags`, `task_tags`, soft delete + `version` columns on folders,
   lists and tags if absent, indexes, the unique `lower(name)` partial index for tags, CHECKs). Keep Inbox invariants.
2. **Core schemas** (`packages/core`): Zod input/response schemas and stable error codes for folders, lists, tags and
   task-tag assignment. Reuse the existing strict-object style; names trimmed, 1-100 chars; colors validated
   (`#RRGGBB` or a fixed palette key; decide, document in `docs/api.md`). Extend `TaskDto` with `tagIds` (or tags) and
   accept tags on task create/patch.
3. **Folders** (one level): `GET/POST /api/v1/folders`, `PATCH/DELETE /api/v1/folders/:id`. Delete leaves its lists with
   `folder_id = null` (same tx). Manual order via fractional `sortKey` (client-provided or appended last; PATCH may move
   with `sortKey`).
4. **Lists**: `POST /api/v1/lists`, `PATCH /api/v1/lists/:id` (name, color, folderId, sortKey, requires `version`),
   `DELETE /api/v1/lists/:id`. Inbox cannot be renamed, deleted, colored into a folder or moved (stable error code).
   A folder must belong to the same owner (otherwise 404). Deleting a list soft-deletes its open tasks and subtasks
   (shared `delete_batch_id` as in task delete) and cancels their pending `reminder_jobs` in the SAME transaction;
   follow the lock-order rules in `docs/CONVENTIONS.md` against the scheduler.
5. **Tags**: `GET/POST /api/v1/tags`, `PATCH/DELETE /api/v1/tags/:id` (unique case-insensitive name per owner among
   non-deleted tags -> `409`), assign/replace tags of a task through task create/PATCH (`tagIds`; every tag must belong
   to the list's owner, otherwise 404; duplicates -> 400). Deleting a tag removes its links, bumps the versions of the
   affected tasks.
6. **Move task between lists**: already supported by `PATCH /tasks/:id {listId}`; add tests for every edge: target is
   foreign (404), target is soft-deleted (404), subtasks move with the parent, pending jobs are untouched, `sortKey`
   reset/validated, tags preserved.
7. **Authorization**: every endpoint returns 404 for rows of other users, tested with two users on EVERY new endpoint.
8. **Tests** (exact counts, fixed clocks, DB integration against Postgres): idempotent retries of creates with client
   UUIDv7 ids (same payload 200, different payload 409), concurrent delete-list vs create-task-in-list, list delete
   cancels exactly N pending jobs, Inbox protection, folder delete, tag uniqueness (case-insensitive), cross-owner tag
   assignment 404, ordering by `sortKey` (`COLLATE "C"`).
9. **Docs**: update `docs/api.md` (new endpoints, errors) and mention the migration in the AGENTS.md key subsystem map if the file list changes.
10. **Report** `tasks/P1-T5-organization-backend.REPORT.md`: what was built, commands + results, deviations, and a
    "self-review against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, `pnpm --filter @brinketask/server exec drizzle-kit check`
pass; DB integration tests pass against a throwaway PostgreSQL (see AGENTS.md); `nix build .#checks.x86_64-linux.quality`
passes (Node exit 139 is hardware noise: retry once). `git diff --check` clean. Diff focused (< ~1200 changed lines
excluding tests, snapshot and lockfile; if larger, stop at a clean boundary and say what remains). Small Conventional
Commits. Do not push or merge.
