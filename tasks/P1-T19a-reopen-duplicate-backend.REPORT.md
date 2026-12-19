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
  - Added optional `onlyFutureAfter?: Temporal.Instant` to `materializeReminderJobsForTask` so callers (`reopenTask` and `duplicateTask`) cancel any stale pending/dispatching jobs and insert pending jobs **only** for strictly future fire times (`fire_at > onlyFutureAfter`). Past or exact-`now` reminders are skipped and never sent.
- **`apps/server/src/tasks/service.ts`**, **`apps/server/src/tasks/routes.ts`**:
  - Implemented `reopenTask` and mounted `POST /api/v1/tasks/:id/reopen` returning `200 TaskDto` (`Cache-Control: no-store`, session-authenticated, same-origin CSRF protected).
  - Follows the global lock order in one transaction: `users (FOR SHARE)` → `lists (FOR SHARE)` → `parent task (FOR SHARE, if subtask)` → `target task (FOR UPDATE)` → `reminder_jobs` → `notification_deliveries`.
  - Enforces optimistic concurrency (`409 version_conflict` with `currentVersion`), status validation (`409 not_completed` when already open), and active `list_members` isolation (`404 not_found` for nonexistent, soft-deleted, or foreign tasks).
  - Clears `completed_at` and `completed_by`, sets `status = 'open'`, bumps `version` and `updated_at`, and regenerates pending `reminder_jobs` only for strictly future fire times (`onlyFutureAfter: now`).
  - **Series-ended recurring tasks (decision documented):** permitted. Restores the task as `open` on its last occurrence without advancing and restores `occurrence_count` from the ending completion's snapshot (or `max(0, occurrence_count - 1)` fallback) so re-completing ends the series cleanly with accurate `occurrence_count` and `endReason`.
  - **Subtasks under a completed parent (decision documented):** reopening a subtask reopens the subtask alone without modifying the parent.
  - **`task_completions` append-only history & per-occurrence invariant (`DATA-MODEL.md`, `DECISIONS.md`):** appends nothing to `task_completions`. `advanceOrCompleteTaskInTx` explicitly enforces `hasCurrentOccurrenceCompletion` (at most one current non-reverted, non-superseded completion/skip per `(task_id, occurrence_date, occurrence_time)` with `NULLS NOT DISTINCT` semantics), ignoring only completions superseded by a reopen:
    - for an open non-recurring task or subtask (`task.rrule === null`), prior non-recurring completions (`snapshot.task.rrule === null`) on that task;
    - for an open series-ended recurring task (`task.rrule !== null`), the task's latest non-reverted completion/skip whose `snapshot.task.occurrenceCount` equals the restored `tasks.occurrence_count` (with matching `rrule` and `series_start`, whereas any normal advance leaves `occurrence_count > snapshot.task.occurrenceCount`).
- **`apps/server/src/tasks/views.ts`**:
  - Updated `listCompletedView` (`GET /api/v1/views/completed`) to drop reopened entries without mutating `task_completions` and without hiding non-reopened recurring history:
    - Recurring completions (`snapshot.task.rrule IS NOT NULL`) are excluded **only** when they match the reopened series-ending completion marker (`t.status = 'open'`, matching `rrule`/`series_start`/occurrence, `t.occurrence_count = snapshot.task.occurrenceCount`, and latest non-reverted completion/skip) or have a newer non-reverted completion/skip on the same `(task_id, occurrence_date, occurrence_time)`. Normal advances (including early `repeatFrom = 'completion'` advances to the same date and backdated `PATCH dueDate`) keep `t.occurrence_count > snapshot.task.occurrenceCount` and stay visible.
    - Non-recurring tasks and **dated** subtasks of recurring parents use `isCurrentTaskCompletion` (`t.status = 'completed'`, matching `completed_at`, and latest non-reverted completion), so reopening a dated subtask immediately drops it and re-completing shows exactly one entry.
    - The "parent occurrence moved on" shortcut applies **only** to undated subtasks (`snapshot.task.dateKind = 'none'`) of recurring parents, while still excluding rows superseded by a newer non-reverted completion/skip on the same occurrence.

### 3. Duplicate endpoint (`POST /api/v1/tasks/:id/duplicate`)
- **`apps/server/src/tasks/service.ts`**, **`apps/server/src/tasks/routes.ts`**:
  - Implemented `duplicateTask` and mounted `POST /api/v1/tasks/:id/duplicate` accepting an optional JSON body (`{}` or empty body permitted; invalid JSON returns `400 invalid_json`, unknown fields return `400 unknown_field`), returning `201 TaskDto` on creation and `200 TaskDto` on idempotent retry.
  - Follows the global lock order: `users (FOR SHARE)` → `lists (FOR SHARE)` → `tags (FOR SHARE, id ASC)` → `parent task (FOR SHARE, if subtask)` → `source task (FOR SHARE)` → `subtasks (FOR SHARE, id ASC)`. Sort-key ties under concurrent creates/duplicates break deterministically by `id` (consistent with `createTask`).
  - Atomically deep-copies:
    - `title` (`input.title ?? source.title` — no automatic "copy" suffix), `description`, `priority`, `status = 'open'`, `completed_at = null`, `completed_by = null`.
    - Active owner-scoped tags (`task_tags`, preserving the 50-tag limit).
    - Date fields (`dateKind`, `dueDate`, `dueTime`, `timeZone`, `dueAt`).
    - Recurrence (`rrule`, `repeatFrom`), restarting the series (`seriesStart = rrule !== null ? dueDate : null`, `occurrenceCount = 0`).
    - All non-deleted checklist items (all unchecked with `checked = false, checked_at = null`, preserving order).
    - All non-deleted reminders (preserving the 5-reminder limit), materializing pending `reminder_jobs` in the same transaction **only for strictly future fire times** (`onlyFutureAfter: now`) so past or recently-fired reminders on the source do not fire stale notifications immediately on the copy.
    - For top-level tasks: **all non-deleted subtasks (including completed ones)**, recreating each subtask as `open` (`completed_at = null`, `completed_by = null`) under the new parent with its description, priority, date fields, active tags, unchecked checklist items, and reminders (+ future-only pending `reminder_jobs`).
    - For subtasks: duplicated under the same `parentId` and `listId`, placed right after the original subtask.
  - Placement: computes a fractional-indexing `sortKey` strictly between `source.sortKey` and the immediate next non-deleted sibling (`generateKeyBetween(source.sortKey, nextSibling?.sortKey ?? null)`), placing the copy right after the original.
  - Idempotency (same semantics as `POST /api/v1/tasks`): fingerprints `{ op: 'duplicate', sourceTaskId, title }`, checks visible rows in a `REPEATABLE READ READ ONLY` snapshot before write and on `tasks_pkey` (`23505`) recovery: `200` on identical active retry, `409 id_conflict` on visible mismatch/deleted collision, `404 not_found` on foreign source or foreign client `id`.

### 4. Fix round 1 summary (addressing `reviews/PR45-r1-claude.md`)
- **B1 (`views.ts`):** replaced the recurring reopen heuristic with the exact series-ending reopen marker (latest non-reverted completion/skip + `t.occurrence_count = snapshot.task.occurrenceCount` + matching `rrule`/`series_start`/occurrence) plus same-occurrence supersession deduplication; added regression tests for both `repeatFrom = 'completion'` early advance and backdated `PATCH dueDate`.
- **B2 (`views.ts`):** restricted the "parent occurrence moved on" shortcut to undated subtasks (`snapshot.task.dateKind = 'none'`); dated subtasks of recurring parents now take `isCurrentTaskCompletion`. Added the exact weekly-parent + dated-subtask regression test (complete -> 1, reopen -> 0, re-complete -> 1) plus an undated-subtask reopen/advance regression test.
- **I1 (`service.ts`, `DATA-MODEL.md`, `DECISIONS.md`):** restored `hasCurrentOccurrenceCompletion` with the same reopen-superseded marker (no migration), updated `DATA-MODEL.md`, and recorded the decision in `DECISIONS.md` (`Reopen supersedes the series-ending completion without appending a row; Proposed by Hermes 2026-12-19, vetoable by Bruno`).
- **I2 (`REPORT.md`):** rebuilt the spec coverage table with one row per touched requirement of SPEC §5.2, §5.4, §5.5, updated the Completed view status after fixing B1/B2, and explicitly noted that Playwright E2E and UI items are deferred to `P1-T19b` (issue #41, Bruno-approved split).
- **M1 (`service.ts`):** dropped the duplicate-only sort-key advisory lock so `duplicateTask` matches `createTask` (ties break deterministically by `id`).
- **M2 (`service.ts`, `docs/api.md`, tests):** passed `onlyFutureAfter: now` when materializing reminder jobs for duplicated tasks and subtasks; documented in `docs/api.md` and covered with mixed past/exact-`now`/future reminder tests.
- **M3 (`service.ts`, `docs/api.md`, `REPORT.md`, tests):** unified wording across code/docs/report: duplicate copies all non-deleted subtasks (including completed ones), each recreated as `open` with unchecked checklist items; added explicit completed-subtask copy test.
- **M4 (`isolation.integration.test.ts`):** updated the reopen isolation probe to store `comp1.task` as `fixture.aliceCompletedTask`, send its exact completed `version`, and assert Alice's task remains `status: 'completed'`, unchanged `version`, and `task_completions` count `1`.

### 5. Tests & documentation
- **`apps/server/src/tasks/reopen-duplicate.integration.test.ts`**: 12 real-PostgreSQL fixed-clock integration tests covering reopen with mixed past (`> 1 h`, `< 1 h`), exact-`now`, and future reminders; series-ended recurring reopen (`COUNT`, `UNTIL`, double reopen/re-complete/undo/skip); B1/I1 regressions (`repeatFrom = 'completion'` early advance + backdated `PATCH dueDate` keeping history visible and enforcing `409 already_completed`); B2 regressions (dated and undated subtasks of recurring parent); subtask reopen under completed parent (direct + cascade-completed); stale version conflict, open-task `409 not_completed`, concurrent reopen race, soft-deleted task `404`, auth/validation; deep copy of all fields/tags/dates/restarted recurrence/unchecked checklist/reminders+jobs/subtasks and middle/end placement; future-only reminder jobs on duplicate (M2) and completed subtasks copied as open with unchecked checklist (M3); completed task & subtask duplication; idempotent retry (with uppercase UUID normalization, post-edit retry, mismatch/source/deleted `409 id_conflict`, foreign ID `404`, concurrent retry race); 5-reminder & 50-tag limits preserved; and soft-deleted child exclusion + auth/CSRF/body validation.
- **`apps/server/src/isolation.integration.test.ts`**: covers `POST /api/v1/tasks/:id/reopen` (exact completed version + unchanged status/version/completions assertions) and `POST /api/v1/tasks/:id/duplicate` (foreign source task and foreign client `id` probes) in the router-enumerated two-user isolation table.
- **`docs/api.md`**, **`DATA-MODEL.md`**, **`DECISIONS.md`**: documented both endpoints, optimistic concurrency, series-ended reopen, subtask reopen, append-only `task_completions` / per-occurrence invariant / Completed view behavior, future-only reminder jobs on reopen and duplicate, completed subtask duplication, and duplicate idempotency.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Lock order & concurrency (§1):** `reopenTask` locks `users -> lists -> parent -> target -> reminder_jobs -> deliveries`; `duplicateTask` locks `users -> lists -> tags (id ASC) -> parent -> source -> subtasks (id ASC)`. No `FOR SHARE` → `FOR UPDATE` upgrade.
- [x] **Retries & idempotency (§2):** `duplicateTask` fingerprints only canonical request inputs (`{ op: 'duplicate', sourceTaskId, title }`), resolves client UUIDv7 IDs in a single `REPEATABLE READ READ ONLY` snapshot before write and on `23505` `tasks_pkey` collisions (`200` / `409 id_conflict` / `404 not_found`, never `500`).
- [x] **Transactions & state consistency (§3):** domain mutations and `reminder_jobs` updates run in one transaction; `task_completions` remains strictly append-only; `hasCurrentOccurrenceCompletion` enforces per-occurrence uniqueness while ignoring reopen-superseded completions; `reopenTask` bumps `version` (invalidating stale undo tokens); both `reopenTask` and `duplicateTask` schedule strictly future jobs only (`onlyFutureAfter: now`).
- [x] **Authorization & authentication (§4):** all pre-lookups, locks, and hydration scope by active `list_members`; foreign IDs return `404 not_found`; both routes require session auth and same-origin `Origin`.
- [x] **Input validation & API contracts (§5):** `z.strictObject` with stable snake_case error codes; `uuidv7Schema` lowercases client IDs before hashing/DB calls; malformed JSON returns `400 invalid_json`.
- [x] **Time zones & clocks (§6):** zero `Date` calendar math; uses Temporal instants and injected fixed `InstantClock`s in tests.
- [x] **Error hygiene (§7):** no raw DB errors, secrets, tokens, or private data in logs, responses, or tests.
- [x] **Docs & hygiene (§12):** `docs/api.md`, `DATA-MODEL.md`, and `DECISIONS.md` updated in the same branch; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-URI links.

## Commits

1. `feat(core): add reopen and duplicate task input schemas`
2. `feat(server): add task reopen and duplicate endpoints`
3. `test(server): cover task reopen, duplicate, and two-user isolation`
4. `docs: document task reopen and duplicate API contracts`
5. `docs(tasks): add P1-T19a reopen and duplicate backend report`
6. `docs(reviews): PR45 r1 Claude review`
7. `fix(server): tighten reopen Completed view, per-occurrence guard, and duplicate jobs`
8. `test(server): add PR45 r1 regression and isolation tests`
9. `docs: sync DATA-MODEL, DECISIONS, API docs, and T19a report for PR45 r1`

## Verification commands and results (after fix round 1)

Executed inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, PostgreSQL `18.7`):

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors/warnings) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm build` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm -r test` (with throwaway PostgreSQL `BRINKETASK_TEST_DATABASE_URL`) | Pass: `@brinketask/core` 15 files / 597 tests; `@brinketask/web` 14 files / 271 tests; `@brinketask/server` 29 files / 430 tests (0 failed, 0 skipped) |
| `nix fmt -- --fail-on-change` | Pass (`formatted 0 files (0 changed)`) |
| `git diff --check` | Pass (clean) |

## Spec coverage table

One row per requirement of `SPEC-MVP.md` §5.2, §5.4, and §5.5 touched by this task, plus the associated UI/E2E items from the brief:

| Requirement | Where implemented | Test(s) | Status |
| --- | --- | --- | --- |
| **SPEC §5.2 — Task fields (`title`, `description`, `list`, `priority`, `tags`, `date`, `recurrence`, `reminders`, `status`, `completed_at`)** preserved/reset across reopen and duplicate (`title` optional override with no server "copy" suffix; `status = 'open'`, `completed_at`/`completed_by` cleared; 50-tag limit preserved) | `apps/server/src/tasks/service.ts` (`reopenTask`, `duplicateTask`), `apps/server/src/tasks/routes.ts`, `packages/core/src/task-schemas.ts` (`reopenTaskInputSchema`, `duplicateTaskInputSchema`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts`, `packages/core/src/task-schemas.test.ts` | done |
| **SPEC §5.2 — Subtasks (one level, inherit parent's list, own date and reminders):** reopening a subtask whose parent is completed reopens it alone; duplicating a top-level task copies all non-deleted subtasks (including completed ones) as `open`; duplicating a subtask keeps the same `parent_id` and `list_id` right after the original | `apps/server/src/tasks/service.ts` (`reopenTask`, `duplicateTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (direct + cascade subtask reopen, completed subtask deep copy, subtask duplication) | done |
| **SPEC §5.2 — Checklist items (text + checked + order, no date):** duplicating a task or subtask copies all non-deleted checklist items unchecked (`checked = false`, `checked_at = null`) preserving order | `apps/server/src/tasks/service.ts` (`duplicateTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| **SPEC §5.2 — Soft delete scoping:** reopen and duplicate reject soft-deleted tasks with `404 not_found`, and duplicate excludes soft-deleted subtasks, checklist items, and reminders | `apps/server/src/tasks/service.ts` (`reopenTask`, `duplicateTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| **SPEC §5.2 — Edit conflict (`409` by `version`) & Undo window invalidation:** `POST /tasks/:id/reopen` requires matching `version` (`409 version_conflict` with `currentVersion`), rejects open tasks (`409 not_completed`), and bumps `version` (invalidating prior `undo` tokens) | `apps/server/src/tasks/service.ts` (`reopenTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (stale version, open task, concurrent race, stale undo token) | done |
| **SPEC §5.2 / §5.1 — Manual order with fractional indexing (`sort_key`):** `POST /tasks/:id/duplicate` inserts the copy right after the original among non-deleted siblings via `generateKeyBetween` | `apps/server/src/tasks/service.ts` (`duplicateTask`) | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (middle and end sibling placement for tasks and subtasks) | done |
| **SPEC §5.2 / §4 — Two-user isolation & client UUIDv7 idempotency:** foreign tasks and foreign client IDs return `404 not_found` without mutating Alice's state; duplicate retries with client UUIDv7 return `201`/`200`/`409 id_conflict` | `apps/server/src/tasks/service.ts` (`reopenTask`, `duplicateTask`, `computeDuplicateTaskFingerprint`, `resolveExistingCreate`) | `apps/server/src/isolation.integration.test.ts`, `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| **SPEC §5.4 — Series-ended recurring tasks:** reopening a series-ended recurring task (`COUNT` or `UNTIL`) restores it as `open` on its last occurrence without advancing and restores `occurrence_count` from the ending completion's snapshot so re-completing/skipping ends cleanly | `apps/server/src/tasks/service.ts` (`reopenTask`), `docs/api.md`, `DECISIONS.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (`COUNT`, `UNTIL`, double reopen/re-complete/undo/skip) | done |
| **SPEC §5.4 / §5.7 — Append-only `task_completions`, per-occurrence uniqueness & Completed view:** reopen appends nothing to `task_completions`; `hasCurrentOccurrenceCompletion` enforces at most one current completion/skip per `(task_id, occurrence_date, occurrence_time)` while ignoring reopen-superseded completions; Completed view drops reopened non-recurring tasks, reopened dated/undated subtasks, and reopened series-ending occurrences while keeping non-reopened recurring history (incl. `repeatFrom = 'completion'` early advances and backdated `PATCH dueDate`) | `apps/server/src/tasks/service.ts` (`hasCurrentOccurrenceCompletion`, `advanceOrCompleteTaskInTx`), `apps/server/src/tasks/views.ts` (`listCompletedView`), `DATA-MODEL.md`, `DECISIONS.md`, `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (B1/I1, B2 dated & undated subtask, series-ended reopen/re-complete/undo/skip), `apps/server/src/tasks/views.integration.test.ts` | done |
| **SPEC §5.4 — Recurrence series restart on duplicate:** duplicating a recurring task copies `rrule` and `repeat_from` and restarts `series_start = due_date`, `occurrence_count = 0` | `apps/server/src/tasks/service.ts` (`duplicateTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| **SPEC §5.5 — Multiple reminders per task (max 5):** duplicate preserves up to 5 active reminders per task and per subtask and continues enforcing the 5-reminder cap | `apps/server/src/tasks/service.ts` (`duplicateTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` | done |
| **SPEC §5.5 — Transaction-atomic future-only reminder job scheduling (no stale past notifications):** both `reopenTask` and `duplicateTask` materialize pending `reminder_jobs` in the same transaction with `onlyFutureAfter: now` (`fire_at > now`), skipping past (`> 1 h` and `< 1 h`) and exact-`now` reminders | `apps/server/src/tasks/reminder-jobs.ts` (`materializeReminderJobsForTask` `onlyFutureAfter`), `apps/server/src/tasks/service.ts` (`reopenTask`, `duplicateTask`), `docs/api.md` | `apps/server/src/tasks/reopen-duplicate.integration.test.ts` (mixed past/exact-`now`/future tests for both reopen and duplicate + subtasks) | done |
| **T19a brief / SPEC §5.2 — Web UI context menu & multi-select** (`design/proposals/gemini-a-v2/NOTES.md` items 4–6), UI i18n catalog strings, `audit:a11y`, and light/dark screenshots | Web UI (out of scope for backend task T19a) | Owned by follow-up UI task `tasks/P1-T19b-context-menu-multiselect.md` | deferred (issue #41, Bruno-approved split into backend T19a + UI T19b) |
| **T19a brief acceptance — Playwright E2E specs (`dev/testenv/e2e/`)** for reopen and duplicate user flows | E2E requires the web UI context menu (`Reopen` / `Duplicate`) | Owned by follow-up UI task `tasks/P1-T19b-context-menu-multiselect.md` (T19b owns the UI and Playwright E2E flows) | deferred (issue #41, Bruno-approved split; deferred to T19b) |
