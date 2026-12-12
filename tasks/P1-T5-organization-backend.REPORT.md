# P1-T5: Organization backend — implementation report

Implemented the Phase 1b organization backend for folders (one level), lists, tags, task-tag links, and cross-list task moves on branch `p1/organization-backend`.

## What was built

1. **Migration `0004_organization.sql`** (`apps/server/src/db/schema.ts`, `apps/server/drizzle/0004_organization.sql`):
   - Added `tags` (with `id`, `owner_id`, `name`, `color`, `create_fingerprint`, `created_at`, `updated_at`, `version`, `deleted_at`) and `task_tags` (`PK(task_id, tag_id)`, `ON DELETE CASCADE` on both FKs, index `task_tags_tag_id_idx`).
   - Added `tags_owner_lower_name_key` (`UNIQUE (owner_id, lower(name)) WHERE deleted_at IS NULL`) and `tags_owner_id_idx`.
   - Added `create_fingerprint` on `folders` and `lists`, CHECK constraints (`folders_name_check`, `lists_name_check`, `lists_color_check`, `lists_inbox_not_deleted_check`, `tags_name_check`, `tags_color_check`), and partial indexes (`folders_owner_sort_key_idx`, `lists_owner_sort_key_idx`, `lists_folder_id_idx`, `list_members_user_id_idx`).
   - Preserved all existing Inbox invariants (`lists_one_inbox_per_owner_key`, `lists_inbox_not_in_folder_check`) and added `lists_inbox_not_deleted_check` (`kind <> 'inbox' OR deleted_at IS NULL`).
2. **Core schemas** (`packages/core/src/org-schemas.ts`, `packages/core/src/task-schemas.ts`, `packages/core/src/index.ts`):
   - Added strict-object (`z.strictObject`) input schemas and response DTO schemas for folders, lists, and tags with trimmed 1–100 char names (`invalid_name` / `name_too_long`), 6-digit hex colors `#RRGGBB` normalized to lowercase `#rrggbb` (`invalid_color`), UUIDv7 client create IDs (`invalid_uuid`), and `empty_patch` / `unknown_field` guards.
   - Extended `TaskDto` and `SubtaskDto` with `tagIds: string[]`, and added deduplicated lowercased `tagIds` (`MAX_TAGS_PER_TASK = 50`, `duplicate_tag_ids`, `too_many_tags`) to `createTaskInputSchema` and `updateTaskInputSchema`.
3. **Folders** (`apps/server/src/org/service.ts`, `apps/server/src/org/routes.ts`):
   - `GET/POST /api/v1/folders`, `PATCH/DELETE /api/v1/folders/:id`.
   - Manual ordering via fractional `sortKey` (`COLLATE "C"`), optimistic concurrency via `version`, idempotent client UUIDv7 retries (`create_fingerprint`), and atomic folder delete setting `folder_id = null` on its lists (bumping active lists' `version` and `updatedAt`) in the same transaction.
4. **Lists** (`apps/server/src/org/service.ts`, `apps/server/src/org/routes.ts`):
   - `POST /api/v1/lists`, `PATCH/DELETE /api/v1/lists/:id` (alongside existing `GET /api/v1/lists` and `GET /api/v1/lists/:id/tasks`).
   - Creating a list atomically inserts the owner's `list_members` row and validates/locks any `folderId` (`FOR SHARE`, owned by caller and non-deleted, else `404`).
   - Inbox protection: `PATCH` (rename, color, folder, reorder) and `DELETE` on the caller's Inbox return `400 { "error": "inbox_immutable" }`; foreign Inbox access returns `404 { "error": "not_found" }`.
   - Deleting a list follows the global lock order (`lists FOR UPDATE` -> active parent `tasks FOR UPDATE` -> active subtasks `FOR UPDATE` -> `reminder_jobs` -> `notification_deliveries`), soft-deleting all non-deleted tasks and subtasks with a shared `delete_batch_id` and cancelling all of their pending/dispatching `reminder_jobs` (and failing non-terminal `notification_deliveries`) in the same transaction.
5. **Tags & task-tag links** (`apps/server/src/org/service.ts`, `apps/server/src/tasks/service.ts`):
   - `GET/POST /api/v1/tags`, `PATCH/DELETE /api/v1/tags/:id`.
   - Enforces case-insensitive uniqueness per owner among non-deleted tags (`409 { "error": "tag_name_conflict" }`), allows case-only self-rename and name reuse after soft-delete.
   - `POST /tasks` and `PATCH /tasks/:id` validate/lock `tagIds` (`FOR SHARE`) against the target list's owner (`404` for foreign or soft-deleted tags; `400 duplicate_tag_ids` for duplicates), hydrate `tagIds` in `hydrateTasks` scoped by active `list_members` and non-deleted tags, and preserve pending `reminder_jobs` when tags change.
   - `DELETE /tags/:id` locks the tag, then affected active parent tasks and subtasks (`ORDER BY id ASC FOR UPDATE`), removes `task_tags` links, and bumps `version` + `updatedAt` on all affected active tasks/subtasks in the same transaction.
6. **Move task between lists & concurrency** (`apps/server/src/tasks/service.ts`):
   - `createTask` and `updateTask` now lock `users` (`FOR SHARE`) -> `lists` (`FOR SHARE`, sorted `id ASC`) -> `tags` (`FOR SHARE`, sorted `id ASC`) -> `tasks`, serializing cleanly with `deleteList` and `deleteTag`.
   - Cross-list moves reset `sortKey` to append at the end of the target list when `sortKey` is omitted (or honor an explicit validated `sortKey`), move subtasks with the parent, preserve tags, and leave pending `reminder_jobs` untouched.
7. **Tests & docs**:
   - Added `packages/core/src/org-schemas.test.ts` (4 tests) and `apps/server/src/org/org.integration.test.ts` (8 integration tests covering CRUD, `COLLATE "C"` ordering, Inbox protection, exact job/delivery cancellation on list delete, deterministic two-way `deleteList` vs `createTask` concurrency via `pg_blocking_pids`, case-insensitive tag uniqueness, tag delete version bumps, all move-task edges, client UUIDv7 idempotency, and a full two-user `404` isolation + auth/CSRF matrix).
   - Updated `apps/server/src/db/db.integration.test.ts` (empty DB -> `0004` and upgrade `0003` with existing data -> `0004`), `apps/server/src/tasks/tasks.integration.test.ts` (`hydrateTasks` isolation check for `tagIds`), `apps/web/src/Workspace.test.tsx` (`tagIds: []` fixture), `docs/api.md`, `DATA-MODEL.md`, and `AGENTS.md`.

## Commit subjects

- `feat(db): add organization migration 0004 for tags, task_tags, and constraints`
- `feat(core): add organization schemas and task tagIds`
- `feat(server): implement folders, lists, tags, and task move/tag integration`
- `test(server): add Postgres integration tests for organization API and migration 0004`
- `docs: document organization endpoints, schema constraints, and subsystem map`
- `docs: add P1-T5 organization backend report`

## Verification commands and results

| Command | Result |
| --- | --- |
| `nix develop -c pnpm typecheck` | Passed (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`). |
| `nix develop -c pnpm lint` | Passed (`eslint . && prettier --check .`). |
| `nix develop -c pnpm test` | Passed (`core`: 11 files / 426 tests; `web`: 7 files / 138 tests; `server` unit: 16 files / 240 tests, 5 DB files skipped without URL). |
| `nix develop -c pnpm build` | Passed (`core`, `server`, `web`). |
| `nix develop -c pnpm --filter @brinketask/server exec drizzle-kit check` | Passed (`Everything's fine`). |
| Throwaway PostgreSQL (`BRINKETASK_TEST_DATABASE_URL`) `pnpm --filter @brinketask/server test` | Passed: 21 test files / 352 tests passed, 0 skipped. |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Passed on first run (typecheck, lint, unit + Postgres integration tests, build). |
| `git diff --check main..HEAD` | Clean (exit 0). |

Selected verbatim output:

```text
brinketask-quality> packages/core test:  Test Files  11 passed (11)
brinketask-quality> packages/core test:       Tests  426 passed (426)
brinketask-quality> apps/web test:  Test Files  7 passed (7)
brinketask-quality> apps/web test:       Tests  138 passed (138)
brinketask-quality> apps/server test:  ✓ src/db/db.integration.test.ts (4 tests) 1490ms
brinketask-quality> apps/server test:  Test Files  21 passed (21)
brinketask-quality> apps/server test:       Tests  352 passed (352)
brinketask-quality> buildPhase completed in 1 minutes 4 seconds
```

```text
No config path provided, using default 'drizzle.config.ts'
Reading config file 'apps/server/drizzle.config.ts'
Everything's fine 🐶🔥
```

## Decisions and deviations

- **Color format decision:** Accepted 6-digit hex strings (`#RRGGBB`, case-insensitive on input, normalized to lowercase `#rrggbb`) and enforced the normalized format with PostgreSQL CHECK constraints (`lists_color_check`, `tags_color_check`), documented in `docs/api.md` and `DATA-MODEL.md`.
- **List delete scope:** Deleting a list soft-deletes all non-deleted tasks and subtasks in the list (both `open` and `completed`, excluding already soft-deleted tasks whose original `delete_batch_id` is preserved) with a shared `delete_batch_id` and cancels all pending/dispatching `reminder_jobs` in the same transaction, preventing dangling non-deleted completed tasks inside a soft-deleted list.
- **Diff size note:** Excluding tests, Drizzle snapshot, and lockfile, the implementation + migration + docs diff is 1,457 changed lines (1,394 excluding docs and `_journal.json`), slightly above the ~1,200-line guideline because all four deliverables (migration, core schemas, org service/routes with full idempotency and lock ordering, and task service integration) form one cohesive vertical unit.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Concurrency & lock ordering:** Extended the global lock order consistently to `users` -> `folders` -> `lists` -> `tags` -> parent `tasks` -> child `tasks` -> `reminder_jobs` -> `notification_action_tokens` -> `notification_deliveries`. Multi-row locks (`lists`, `tags`, parent tasks, subtasks) always lock in deterministic `id ASC` order; no `FOR SHARE` -> `FOR UPDATE` upgrades exist; `deleteList` cancels pending/dispatching jobs and fails non-terminal deliveries via `cancelPendingReminderJobs` without deadlocking the scheduler (`SKIP LOCKED`).
- [x] **Retries & idempotency:** `POST /folders`, `POST /lists`, and `POST /tags` persist `create_fingerprint` from normalized request fields alone, resolve explicit client UUIDv7 IDs in a single `REPEATABLE READ READ ONLY` snapshot before new-create validation, and handle `23505` collisions identically (`200` active match, `409 id_conflict` visible mismatch/deleted, `404 not_found` foreign ID; `tags` handles races across both `tags_pkey` and `tags_owner_lower_name_key`). `createTask` folds sorted `tagIds` into `create_fingerprint`.
- [x] **Transactions & state consistency:** Folder delete + list detachment, list create + owner `list_members` insert, list delete + task/subtask soft-delete (`delete_batch_id`) + reminder job/delivery cancellation, and tag delete + `task_tags` removal + affected task version bumps each execute in a single transaction.
- [x] **Authorization & isolation:** Folder and tag operations scope by `owner_id`; list and task operations scope by active `list_members` (`lists.deleted_at IS NULL`) and list ownership for list management; `hydrateTasks` joins `list_members`, `lists`, and non-deleted `tags`; two-user `404` isolation is verified on every new endpoint.
- [x] **Input validation & API contracts:** All new input schemas use `z.strictObject` with stable snake_case error codes (`invalid_name`, `name_too_long`, `invalid_color`, `empty_patch`, `unknown_field`, `inbox_immutable`, `tag_name_conflict`, `duplicate_tag_ids`, `too_many_tags`); client create IDs require `uuidv7Schema`, lookup/reference IDs use `uuidSchema`, and all UUIDs are lowercased before deduplication/hashing.
- [x] **Time zones & clocks:** No `Date` calendar math introduced; all timestamps come from the injected `InstantClock`.
- [x] **Secrets, logging & error hygiene:** Only `databaseErrorCode` / `databaseErrorConstraint` inspect Postgres errors; no raw DB errors or secrets reach HTTP responses or logs.
- [x] **Tests:** All new tests assert exact counts, exact row state/versions/batch IDs, and use deterministic lock + `pg_blocking_pids` coordination (no sleep-based race ordering).
- [x] **Docs & report hygiene:** `docs/api.md`, `DATA-MODEL.md`, and `AGENTS.md` updated in sync; `git diff --check` clean; diff scan confirmed zero secrets, internal IPs, hostnames, usernames, personal emails, absolute home paths, or filesystem links; `research/` and `spikes/` untouched.
