# BrinkeTask REST API (`/api/v1`)

Versioned JSON REST API served by `@brinketask/server`. Request and response Zod schemas are shared in `@brinketask/core` (`packages/core/src/schemas.ts` and `packages/core/src/task-schemas.ts`).

> **Note on OpenAPI:** Automated `/api/v1/openapi.json` generation from the Zod schemas is tracked as a follow-up; this document is the current endpoint reference.

## Common Conventions

- **Authentication:** Stateful `__Host-brinketask-session` cookie resolved on `/api/*`. Unauthenticated requests to protected routes return `401 { "error": "unauthenticated" }`.
- **CSRF protection:** Every mutating request (`POST`, `PATCH`, `PUT`, `DELETE`) must include an `Origin` header matching `BRINKETASK_PUBLIC_URL`; otherwise `403 { "error": "invalid_origin" }`.
- **Authorization & isolation:** Every list, task, subtask, checklist item, and reminder query is scoped by `list_members`. Any resource belonging to a list where the authenticated user is not a member behaves as nonexistent and returns **`404 { "error": "not_found" }`**.
- **Optimistic concurrency:** `PATCH` on tasks/checklist items/reminders, `POST /tasks/:id/complete`, `POST /tasks/:id/skip`, `POST /tasks/:id/restore`, and optional `DELETE /tasks/:id?version=N` check `version`. A stale version returns **`409 { "error": "version_conflict", "currentVersion": <n> }`**. Every mutation monotonically increments `version` and bumps `updatedAt`.
- **Error envelope:** `{ "error": "<stable_snake_case_code>" }` (with optional structured metadata such as `currentVersion`). Unknown request fields are rejected with `400 { "error": "unknown_field" }`. Invalid UUID path parameters return `400 { "error": "invalid_uuid" }`.
- **Time format:** Civil dates use `YYYY-MM-DD`, wall-clock times accept `HH:MM` or `HH:MM:SS` and normalize to `HH:MM:SS`, instants use UTC ISO-8601 (`Temporal.Instant`).

## Endpoints

### Meta & Profile

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/v1/meta` | No | Service name and version (`{ name, version }`). |
| `GET` | `/api/v1/me` | Yes | Current user profile (`{ id, displayName, email, timeZone, locale }`). |
| `PATCH` | `/api/v1/me` | Yes | Update `timeZone` (validated/canonicalized via `normalizeRegionTimeZone`) and/or `locale`. When `timeZone` changes, recomputes `fire_at` in the same transaction for all pending non-snoozed `reminder_jobs` of **floating** tasks (`tasks.time_zone IS NULL`, covering floating datetime and all-day tasks); pinned tasks are untouched. |

### Lists

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/v1/lists` | Yes | Returns `{ lists: ListDto[] }` for all non-deleted lists where the user is a member, ordered with Inbox first, then `sort_key` (`COLLATE "C"`). |
| `GET` | `/api/v1/lists/:id/tasks` | Yes | Returns `{ tasks: TaskDto[] }` containing open, non-deleted top-level tasks in the list (manual `sort_key` order), each hydrated with its non-deleted `subtasks`, `checklist`, and `reminders`. Returns `404` if the list does not exist or the user is not a member. |

### Tasks & Subtasks

Subtasks are tasks with `parentId` set (max depth 1 — no grandchildren; always in their parent's list; cannot have `rrule`).

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/tasks` | Yes | Create a task or subtask. Accepts optional client-generated UUIDv7 `id`, `listId` (optional when `parentId` is set — inherits parent's list), `parentId`, `title`, `description`, `priority` (`0\|1\|3\|5`), `sortKey`, date fields (`dateKind`, `dueDate`, `dueTime`, `timeZone`), recurrence (`rrule`, `repeatFrom`), optional initial `checklist` and `reminders` (max 5; each item/reminder accepts an optional client-generated UUIDv7 `id`, duplicate IDs in the same payload return `400 duplicate_checklist_item_ids` or `400 duplicate_reminder_ids`). Validates `assertHasOccurrence` for recurring tasks, computes `due_at` for pinned tasks, and materializes pending `reminder_jobs` in the same transaction. **Idempotent on retry:** repeating the same client `id` on a visible task with the same normalized payload returns `200` with the existing task; same `id` on a visible task with a different payload (or an inline checklist/reminder `id` colliding with a visible row) returns `409 { "error": "id_conflict" }`; colliding with a task, checklist item, or reminder ID in a list the caller cannot see returns `404 { "error": "not_found" }` (note: any non-`201` response on create inherently signals that the supplied ID exists, which is mitigated by UUIDv7 randomness). A retry is matched against the original normalized create request payload, not the current state (or a parent task's current list). `listId` is compared as sent; for a subtask, omitting it and sending the parent's list are different payloads, so clients must resend the exact original body. It returns the current task even if it (or its parent) was edited or moved to another visible list since, and `409 id_conflict` once the task is deleted (including cascade-deleted with its parent). Returns `201` on new creation. |
| `GET` | `/api/v1/tasks/:id` | Yes | Fetch a single non-deleted task (`TaskDto`) with its `subtasks`, `checklist`, and `reminders`. Returns `404` if not found or not a list member. |
| `PATCH` | `/api/v1/tasks/:id` | Yes | Update task fields. Requires `version`. Supports `title`, `description`, `priority`, `listId` (moves parent and all subtasks atomically; `400 cannot_move_subtask_independently` on subtasks; `404` if target list is foreign), `sortKey`, date fields (`dateKind`, `dueDate`, `dueTime`, `timeZone`), recurrence (`rrule`, `repeatFrom`; restarts `seriesStart = dueDate` and `occurrenceCount = 0` only when the canonicalized `rrule` differs from the stored rule or `repeatFrom` changes — re-sending identical values is a no-op for the series; moving `dueDate` before `seriesStart` without a recurrence change re-anchors `seriesStart` to the new `dueDate` while preserving `occurrenceCount`), and optional full `reminders` replacement. Changing `dateKind` to `'none'` soft-deletes reminders and cancels pending jobs; switching between `'allday'` and `'datetime'` without replacing incompatible reminders returns `400 incompatible_reminder_kind`. Recalculates `due_at` for pinned tasks and atomically cancels/regenerates pending `reminder_jobs`. |
| `DELETE` | `/api/v1/tasks/:id` | Yes | Soft-deletes the task and its active subtasks (tagging them with a shared `delete_batch_id`), bumps `version`, and cancels all pending `reminder_jobs` in the same transaction. Accepts optional `version` via `?version=N` or JSON body `{ "version": N }`. Returns `200 { id, version, deletedAt }`. |
| `POST` | `/api/v1/tasks/:id/restore` | Yes | Undo a soft delete. Body: `{ "version": N }` (must match the deleted task's `version`, else `409 version_conflict`). Allowed within **60 s** of `deleted_at` (else `409 cannot_restore`). Restores the task and only the subtasks cascade-deleted in the same deletion batch (`delete_batch_id`), clearing `delete_batch_id`, bumping `version`, and regenerating pending `reminder_jobs`. Independently deleted subtasks remain deleted. Returns `200 TaskDto`. |

### Completion, Skip & Undo

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/tasks/:id/complete` | Yes | Body: `{ "version": N, "completeSubtasks"?: boolean }`. Locks the task (`FOR UPDATE`), verifies at most one current completion/skip for `(task_id, occurrence_date, occurrence_time)` (`NULLS NOT DISTINCT`), appends a `task_completions` row (`kind: 'completed'`) with full `snapshot`. For non-recurring tasks: marks completed (plus open subtasks if `completeSubtasks: true`, or leaves subtasks and their pending jobs untouched when omitted/`false`) and cancels pending jobs. For recurring tasks: passing `completeSubtasks` (either `true` or `false`) returns `400 { "error": "complete_subtasks_not_allowed" }`; otherwise advances via `nextOccurrence`, unchecks checklist items, reopens and civil-day-shifts dated subtasks (rescheduling their reminders), cancels old pending jobs, and creates pending jobs for the next occurrence — or on series end completes the parent for good (`seriesEnded: true`, `endReason`) while leaving open subtasks and their pending reminder jobs untouched (same as `completeSubtasks: false` for a non-recurring parent). Returns `200 { task, completion, seriesEnded, endReason? }`. |
| `POST` | `/api/v1/tasks/:id/skip` | Yes | Body: `{ "version": N }`. Recurring tasks only (`400 not_recurring` otherwise). Appends a `task_completions` row (`kind: 'skipped'`) so `COUNT` consumes, advances the task/subtasks/checklist/jobs identically to complete (or ends the series). Returns `200 { task, completion, seriesEnded, endReason? }`. |
| `POST` | `/api/v1/tasks/:id/undo` | Yes | Body: `{ "completionId": "<uuid>" }`. Inserts an append-only `kind: 'reverted'` row referencing `completionId` and restores task, subtasks, checklist items, and pending `reminder_jobs` from `snapshot` (bumping `version` monotonically). Allowed only within **60 s** of completion/skip, if not already reverted, if `task.version === snapshot.taskVersion + 1`, and if the set of non-deleted subtasks and their versions still match the completion snapshot (no subtask added, deleted, or edited since completion); otherwise `409 { "error": "cannot_undo" }`. Returns `200 { task, reversion }`. |

### Checklist Items (nested under tasks)

Every checklist mutation locks the owning task (`FOR UPDATE`) and bumps `task.version`, returning `taskVersion` alongside the item(s).

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/tasks/:id/checklist` | Yes | Body: `{ id?, text, checked?, sortKey? }` (`id` must be UUIDv7). Appends a checklist item and returns `201 { item, taskVersion }`. Repeating the same `id` on the same visible task with the same payload returns `200 { item, taskVersion }` (idempotent); colliding with a visible item on another task or with a different payload returns `409 { "error": "id_conflict" }`; colliding with an item on a foreign task returns `404 { "error": "not_found" }`. |
| `PATCH` | `/api/v1/tasks/:id/checklist/:itemId` | Yes | Body: `{ version, text?, checked?, sortKey? }`. Updates text, checked state, or manual order (`sortKey`). Returns `200 { item, taskVersion }`. |
| `DELETE` | `/api/v1/tasks/:id/checklist/:itemId` | Yes | Soft-deletes the checklist item. Returns `200 { id, deletedAt, taskVersion }`. |
| `POST` | `/api/v1/tasks/:id/checklist/reorder` | Yes | Body: `{ itemIds: string[] }` (complete ordered list of active checklist item IDs on the task). Reassigns balanced fractional sort keys. Returns `200 { items, taskVersion }`. |

### Reminders (nested under tasks)

Every reminder mutation locks the owning task (`SELECT ... FOR UPDATE`), validates `date_kind` compatibility (`400 incompatible_reminder_kind`) and the 5-reminder limit (`400 too_many_reminders`), bumps `task.version`, and cancels/regenerates pending `reminder_jobs` in the same transaction.

**Reminder job `generation` invariant:** `reminder_jobs.generation` records `tasks.version` at the last schedule-affecting change (forming part of `idempotency_key`). Non-schedule edits (such as title, description, priority, sort key, or checklist mutations) bump `tasks.version` without touching pending jobs. Job liveness is determined solely by `reminder_jobs.status` (every schedule-affecting change cancels/regenerates pending jobs in the same transaction), **not** by `generation = tasks.version`. Notification action tokens (P1-T3) carry `tasks.version` at send time and become a no-op if it differs from the current `tasks.version` (the task advanced or was edited).

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/v1/tasks/:id/reminders` | Yes | Body: `{ id?, kind: 'offset', offsetMinutes }` or `{ id?, kind: 'allday', daysBefore, atTime? }` (`id` must be UUIDv7). Returns `201 { reminder, taskVersion }`. Repeating the same `id` on the same visible task with the same payload returns `200 { reminder, taskVersion }` (idempotent); colliding with a visible reminder on another task or with a different payload returns `409 { "error": "id_conflict" }`; colliding with a reminder on a foreign task returns `404 { "error": "not_found" }`. |
| `PATCH` | `/api/v1/tasks/:id/reminders/:reminderId` | Yes | Body: `{ version, kind: 'offset', offsetMinutes }` or `{ version, kind: 'allday', daysBefore, atTime? }`. Returns `200 { reminder, taskVersion }`. |
| `DELETE` | `/api/v1/tasks/:id/reminders/:reminderId` | Yes | Soft-deletes the reminder and updates pending `reminder_jobs`. Returns `200 { id, deletedAt, taskVersion }`. |
| `POST` | `/api/v1/tasks/:id/reminders/:reminderId/snooze` | Yes | Body: `{ preset: '10m' \| '1h' \| 'tomorrow', jobId?: string }`. Creates exactly one new pending `reminder_jobs` row (`snoozed_from_job_id` set, deterministic `idempotency_key`, same occurrence) using `@brinketask/core`'s `computeSnoozeFireAt` (Tomorrow = civil day after the action at the fired reminder's wall-clock time, or user's default all-day reminder time for all-day tasks, in the task's effective zone). Durably marks the source job handled (`handled_at`), invalidates unused notification action tokens of the snoozed job, and closes any remaining non-terminal deliveries. Requires the target job to belong to the task's current occurrence (`409 stale_occurrence` otherwise) and to have already fired (`dispatching`, `done`, or `pending` with `fire_at <= now`; otherwise `409 not_fired`). When `jobId` is omitted, resolves the occurrence's snooze chain (from root firing through any snooze children) to the latest fired job (including a completed firing even if a newer future pending generation exists); if the chain's last link is an unfired pending snooze child (`fire_at > now`), returns `200 { status: 'already_handled', jobId, fireAt }`. Concurrent/repeat snooze of the same fired job (with or without `jobId`) returns `200 { status: 'already_handled', jobId, fireAt }`. Does not change `tasks.version`. Returns `404` for foreign tasks/reminders. |

### Web Push & Notification Actions

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/v1/push/config` | Yes | Returns `200 { configured: boolean, publicKey: string \| null }`. |
| `POST` | `/api/v1/push/subscriptions` | Yes | Body: `{ endpoint, keys: { p256dh, auth }, deviceLabel?, userAgent? }`. Returns `503 { error: 'push_not_configured' }` if VAPID is not configured. Validates HTTPS endpoint syntax and P-256/auth keys. Idempotent on active `endpoint` for the same user (`200` on update, `201` on create). If another user previously held an active subscription for `endpoint`, that prior row is revoked (`revoked_at = now`, never deleted so delivery history stays intact) and a fresh active row is created for the caller. Returns `{ subscription }` without key material. |
| `GET` | `/api/v1/push/subscriptions` | Yes | Lists the caller's active (`revoked_at IS NULL`) push subscriptions (`200 { subscriptions }`). Returns `503 push_not_configured` if VAPID is unconfigured. |
| `DELETE` | `/api/v1/push/subscriptions/:id` | Yes | Revokes (`revoked_at = now`, never deletes) the caller's active subscription (`200 { id, revokedAt }`). Returns `404 not_found` for foreign, nonexistent, or already revoked subscriptions, and `503 push_not_configured` if VAPID is unconfigured. |
| `POST` | `/api/v1/push/test` | Yes | Sends a test notification to all of the caller's active subscriptions through the same provider + outbound-policy pipeline (including 404/410 revocation and `last_success_at`/`failure_count` updates), without creating a `reminder_jobs` row. Returns `200 { attempted, accepted, failed, gone, results }`, or `503 push_not_configured` if VAPID is unconfigured. |
| `POST` | `/api/v1/notification-actions` | Action token (no cookie) | Cookie-free endpoint called by the Service Worker. Rejects foreign `Origin` headers (`403 invalid_origin`) while allowing an absent `Origin` header. Body: `{ token, action }` where `action` is one of `complete`, `snooze_10m`, `snooze_1h`, `snooze_tomorrow`. Unknown/malformed/expired-unused tokens return `401`; unsupported or disallowed actions return `400`. Atomically consumes the single-use token in one transaction, verifies `generation === tasks.version` (else `200 { status: 'stale' }` with no task effects), applies `complete` (same code path as `POST /tasks/:id/complete`; non-recurring parent with open subtasks returns `200 { status: 'needs_app', taskId, url }` without consuming effects) or snooze, invalidates all sibling tokens of the same job, and records `clicked_at`/`action` on the delivery. Any already-used token (including sibling tokens and replays after expiry) returns `200 { status: 'already_handled' }` with no effects. |
