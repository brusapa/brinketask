# P1-T19a: Reopen and duplicate tasks (backend) — Report

Branch: `p1/reopen-duplicate-backend` (from `main`)
Implementer: Gemini 4 Neon

## What was built

### 1. Shared Zod input schemas (`@brinketask/core`)
- **`packages/core/src/task-schemas.ts`**, **`packages/core/src/index.ts`**:
  - Added `reopenTaskInputSchema` (`z.strictObject({ version })`, stable codes `invalid_version`, `unknown_field`, `invalid_reopen_input`) and `ReopenTaskInput`.
  - Added `duplicateTaskInputSchema` (`z.strictObject({ id?: uuidv7, title?: taskTitle })`, lowercasing UUIDv7 and rejecting UUIDv4 with `invalid_uuid`, unknown keys with `unknown_field`, blank/overlong titles with `invalid_title`/`title_too_long`) and `DuplicateTaskInput`.
- **`packages/core/src/task-schemas.test.ts`**:
  - Added unit tests covering valid inputs, uppercase UUIDv7 normalization, UUIDv4 rejection, title trimming/bounds, and `unknown_field` rejection for both schemas.

### 2. Reopen endpoint (`POST /api/v1/tasks/:id/reopen`)
- **`apps/server/src/tasks/reminder-jobs.ts`**:
  - Added optional `onlyFutureAfter?: Temporal.Instant` to `materializeReminderJobsForTask` so callers (such as `reopenTask`) cancel any stale pending/dispatching jobs and insert pending jobs **only** for strictly future fire times (`fire_at > onlyFutureAfter`). Past or exact-`now` reminders are skipped and never sent.
- **`apps/server/src/tasks/service.ts`**, **`apps/server/src/tasks/routes.ts`**:
  - Implemented `reopenTask` and mounted `POST /api/v1/tasks/:id/reopen` returning `200 TaskDto` (`Cache-Control: no-store`, session-authenticated, same-origin CSRF protected).
  - Follows the global lock order in one transaction: `users (FOR SHARE)` → `lists (FOR SHARE)` → `parent task (FOR SHARE, if subtask)` → `target task (FOR UPDATE)` → `reminder_jobs` → `notification_deliveries`.
  - Enforces optimistic concurrency (`409 version_conflict` with `currentVersion`), status validation (`409 not_completed` when already open), and active `list_members` isolation (`404 not_found` for nonexistent, soft-deleted, or foreign tasks).
  - Clears `completed_at` and `completed_by`, sets `status = 'open'`, bumps `version` and `updated_at`, and regenerates pending `reminder_jobs` only for strictly future fire times (`onlyFutureAfter: now`).
  - **Series-ended recurring tasks (decision documented):** permitted. Restores the task as `open` on its last occurrence without advancing and restores `occurrence_count` from the ending completion's snapshot (or `max(0, occurrence_count - 1)` fallback) so re-completing ends the series cleanly with accurate `occurrence_count` and `endReason`.
  - **Subtasks under a completed parent (decision documented):** reopening a subtask reopens the subtask alone without modifying the parent.
  - **`task_completions` append-only history & re-completion:** appends nothing to `task_completions`. Updated `advanceOrCompleteTaskInTx` so a reopened task can be completed again cleanly (concurrent double completions remain serialized by `tasks FOR UPDATE` + `version`/`status = 'open'` checks).
- **`apps/server/src/tasks/views.ts`**:
  - Updated `listCompletedView` (`GET /api/v1/views/completed`) to drop reopened entries immediately without mutating `task_completions`: non-recurring tasks/subtasks currently `open` are dropped; for series-ended recurring tasks reopened on their last occurrence, that last occurrence is dropped while earlier completed occurrences remain visible; after a reopen + re-complete cycle (even at the same fixed-clock timestamp), only the latest completion appears.

### 3. Duplicate endpoint (`POST /api/v1/tasks/:id/duplicate`)
- **`apps/server/src/tasks/service.ts`**, **`apps/server/src/tasks/routes.ts`**:
  - Implemented `duplicateTask` and mounted `POST /api/v1/tasks/:id/duplicate` accepting an optional JSON body (`{}` or empty body permitted; invalid JSON returns `400 invalid_json`, unknown fields return `400 unknown_field`), returning `201 TaskDto` on creation and `200 TaskDto` on idempotent retry.
  - Follows the global lock order: per-collection sort-key advisory lock (`pg_advisory_xact_lock`) → `users (FOR SHARE)` → `lists (FOR SHARE)` → `tags (FOR SHARE, id ASC)` → `parent task (FOR SHARE, if subtask)` → `source task (FOR SHARE)` → `subtasks (FOR SHARE, id ASC)`.
  - Atomically deep-copies:
    - `title` (`input.title ?? source.title` — no automatic "copy" suffix), `description`, `priority`, `status = 'open'`, `completed_at = null`, `completed_by = null`.
    - Active owner-scoped tags (`task_tags`, preserving the 50-tag limit).
    - Date fields (`dateKind`, `dueDate`, `dueTime`, `timeZone`, `dueAt`).
    - Recurrence (`rrule`, `repeatFrom`), restarting the series (`seriesStart = rrule !== null ? dueDate : null`, `occurrenceCount = 0`).
    - Active checklist items (all unchecked with `checked = false, checked_at = null`, preserving order).
    - Active reminders (preserving the 5-reminder limit) and materialized pending `reminder_jobs` in the same transaction.
    - For top-level tasks: active subtasks created `open` under the new parent with their description, priority, date fields, active tags, unchecked checklist items, and reminders + pending `reminder_jobs`.
    - For subtasks: duplicated under the same `parentId` and `listId`, placed right after the original subtask.
  - Placement: computes a fractional-indexing `sortKey` strictly between `source.sortKey` and the immediate next non-deleted sibling (`generateKeyBetween(source.sortKey, nextSibling?.sortKey ?? null)`), placing the copy right after the original.
  - Idempotency (same semantics as `POST /api/v1/tasks`): fingerprints `{ op: 'duplicate', sourceTaskId, title }`, checks visible rows in a `REPEATABLE READ READ ONLY` snapshot before write and on `tasks_pkey` (`23505`) recovery: `200` on identical active retry, `409 id_conflict` on visible mismatch/deleted collision, `404 not_found` on foreign source or foreign client `id`.

### 4. Tests & documentation
- **`apps/server/src/tasks/reopen-duplicate.integration.test.ts`**: 9 real-PostgreSQL fixed-clock integration tests covering reopen with mixed past (`> 1 h`, `< 1 h`), exact-`now`, and future reminders; series-ended recurring reopen (`COUNT` and `UNTIL`); subtask reopen under completed parent (direct + cascade-completed); stale version conflict, open-task `409 not_completed`, concurrent reopen race, soft-deleted task `404`, auth/validation; deep copy of all fields/tags/dates/restarted recurrence/unchecked checklist/reminders+jobs/open subtasks and middle/end placement; completed task & subtask duplication; idempotent retry (with uppercase UUID normalization, post-edit retry, mismatch/source/deleted `409 id_conflict`, foreign ID `404`, concurrent retry race); 5-reminder & 50-tag limits preserved; and soft-deleted child exclusion + auth/CSRF/body validation.
- **`apps/server/src/isolation.integration.test.ts`**: added `POST /api/v1/tasks/:id/reopen` and `POST /api/v1/tasks/:id/duplicate` (including foreign source task and foreign client `id` probes) to the router-enumerated two-user isolation table.
- **`docs/api.md`** & **`DATA-MODEL.md`**: documented both endpoints, optimistic concurrency, series-ended reopen, subtask reopen, append-only `task_completions` / Completed view behavior, and duplicate idempotency.

## Diff size (excluding tests)

`git diff --stat main..HEAD -- ':!*test*'`: 8 files changed, 600 insertions(+), 54 deletions(-) (within the ~600-line target).

## Self-review against `docs/CONVENTIONS.md`

- [x] **Lock order & concurrency (§1):** `reopenTask` locks `users -> lists -> parent -> target -> reminder_jobs -> deliveries`; `duplicateTask` acquires the sort-key advisory lock before row locks, then `users -> lists -> tags (id ASC) -> parent -> source -> subtasks (id ASC)`. No `FOR SHARE` → `FOR UPDATE` upgrade.
- [x] **Retries & idempotency (§2):** `duplicateTask` fingerprints only canonical request inputs (`{ op: 'duplicate', sourceTaskId, title }`), resolves client UUIDv7 IDs in a single `REPEATABLE READ READ ONLY` snapshot before write and on `23505` `tasks_pkey` collisions (`200` / `409 id_conflict` / `404 not_found`, never `500`).
- [x] **Transactions & state consistency (§3):** domain mutations and `reminder_jobs` updates run in one transaction; `task_completions` remains strictly append-only; `reopenTask` bumps `version` (invalidating stale undo tokens) and schedules strictly future jobs only.
- [x] **Authorization & authentication (§4):** all pre-lookups, locks, and hydration scope by active `list_members`; foreign IDs return `404 not_found`; both routes require session auth and same-origin `Origin`.
- [x] **Input validation & API contracts (§5):** `z.strictObject` with stable snake_case error codes; `uuidv7Schema` lowercases client IDs before hashing/DB calls; malformed JSON returns `400 invalid_json`.
- [x] **Time zones & clocks (§6):** zero `Date` calendar math; uses Temporal instants and injected fixed `InstantClock` in tests.
- [x] **Error hygiene (§7):** no raw DB errors, secrets, tokens, or private data in logs, responses, or tests.
- [x] **Docs & hygiene (§12):** `docs/api.md` and `DATA-MODEL.md` updated in the same branch; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-URI links.

## Commits

1. `feat(core): add reopen and duplicate task input schemas`
2. `feat(server): add task reopen and duplicate endpoints`
3. `test(server): cover task reopen, duplicate, and two-user isolation`
4. `docs: document task reopen and duplicate API contracts`
5. `docs(tasks): add P1-T19a reopen and duplicate backend report`

## Verification commands and results

Executed inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, PostgreSQL `18.7`) and via Nix flake checks:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors/warnings) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm build` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm -r test` (with throwaway PostgreSQL `BRINKETASK_TEST_DATABASE_URL`) | Pass: `@brinketask/core` 15 files / 597 tests; `@brinketask/web` 14 files / 271 tests; `@brinketask/server` 29 files / 427 tests (0 failed, 0 skipped) |
| `nix fmt -- --fail-on-change` | Pass (`formatted 11 files (0 changed)`) |
| `nix flake check --no-write-lock-file -L` | Pass (`all checks passed!` in `2m47s`: `brinketask`, `quality`, `format`, `shellcheck`, `actionlint`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |

## Spec coverage table

| Requirement | Where implemented | Test(s) | Status |
| --- | --- | --- | --- |
| `POST /api/v1/tasks/:id/reopen` `{ version }`: reopen completed non-recurring task or subtask, clear `completed_at`/`completed_by`, bump `version` (T19a #1, SPEC §5.2) | `apps/server/src/tasks/service.ts` (`reopenTask`), `apps/server/src/tasks/routes.ts`, `packages/core/src/task-schemas.ts` (`reopenTaskInputSchema`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `packages/core/src/task-schemas.test.ts` | done |
| Reopen series-ended recurring task as `open` on its last occurrence without advancing, restoring `occurrence_count` (T19a #1, SPEC §5.4) | `apps/server/src/tasks/service.ts` (`reopenTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (`COUNT` and `UNTIL` cases) | done |
| Reopen regenerates pending `reminder_jobs` only for strictly future fire times (`fire_at > now`; past ones not sent) in the same transaction (T19a #1, SPEC §5.5) | `apps/server/src/tasks/reminder-jobs.ts` (`materializeReminderJobsForTask` `onlyFutureAfter`), `apps/server/src/tasks/service.ts` (`reopenTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (`> 1 h` past, `< 1 h` past, exact `now`, future reminders) | done |
| Reopen appends nothing to `task_completions` history, drops reopened entry from Completed view, and allows re-completing cleanly (T19a #1, SPEC §5.2/§5.4/§5.7) | `apps/server/src/tasks/service.ts` (`reopenTask`, `advanceOrCompleteTaskInTx`), `apps/server/src/tasks/views.ts` (`listCompletedView`), `docs/api.md`, `DATA-MODEL.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `apps/server/src/tasks/views.integration.test.ts` | done |
| Reopening a subtask whose parent is completed reopens it alone (T19a #1, SPEC §5.2) | `apps/server/src/tasks/service.ts` (`reopenTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (direct + cascade-completed subtasks) | done |
| Reopen optimistic concurrency (`409 version_conflict`), open-task guard (`409 not_completed`), and two-user isolation (`404 not_found`) (T19a #1, #3, SPEC §4/§5.2) | `apps/server/src/tasks/service.ts` (`reopenTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `apps/server/src/isolation.integration.test.ts` | done |
| `POST /api/v1/tasks/:id/duplicate` `{ id?, title? }`: atomic deep copy (title with optional override & no server suffix, description, priority, tags, date fields, restarted recurrence, unchecked checklist, reminders + jobs, open subtasks + their children) in same list right after original (T19a #2, SPEC §5.2/§5.4/§5.5) | `apps/server/src/tasks/service.ts` (`duplicateTask`), `apps/server/src/tasks/routes.ts`, `packages/core/src/task-schemas.ts` (`duplicateTaskInputSchema`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `packages/core/src/task-schemas.test.ts` | done |
| Duplicate subtask stays under same parent, placed right after original subtask (T19a #2, SPEC §5.2) | `apps/server/src/tasks/service.ts` (`duplicateTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| Duplicate idempotency with client UUIDv7 (`201`/`200`/`409 id_conflict`/`404 not_found`), concurrent retry safety, and two-user isolation (T19a #2, #3, SPEC §4/§5.2) | `apps/server/src/tasks/service.ts` (`duplicateTask`, `computeDuplicateTaskFingerprint`, `resolveExistingCreate`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `apps/server/src/isolation.integration.test.ts` | done |
| Duplicate preserves limits (5 reminders, 50 tags) and excludes soft-deleted children (T19a #4, SPEC §5.2/§5.5) | `apps/server/src/tasks/service.ts` (`duplicateTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| Core Zod schemas, `docs/api.md`, `DATA-MODEL.md`, and route-enumerating isolation test coverage (T19a #3) | `packages/core/src/task-schemas.ts`, `packages/core/src/index.ts`, `docs/api.md`, `DATA-MODEL.md`, `apps/server/src/isolation.integration.test.ts` | `packages/core/src/task-schemas.test.ts`, `apps/server/src/isolation.integration.test.ts` | done |
| Task context menu (`Reopen`, `Duplicate`, quick dates, priority, Move to, Tags, Add subtask, Copy link, Delete), list/folder context menu, multi-select & bulk actions, UI i18n, a11y audit, light/dark screenshots, and Playwright E2E flows (`design/proposals/gemini-a-v2/NOTES.md` items 4–6) | Web UI (out of scope for backend task T19a) | Covered by follow-up UI task `P1-T19b` | deferred with issue #41 (tracked in `tasks/P1-T19b-context-menu-multiselect.md`) |
