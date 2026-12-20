# BrinkeTask — Data model (draft v0.1, 2026-12-10)

Postgres. Conventions for the domain tables (`folders`, `lists`, `tags`, `tasks`, `checklist_items`,
`reminders`); the infrastructure/join ones (`sessions`, `oidc_login_states`, `list_members`, `task_tags`,
`task_completions`, `reminder_jobs`, `notification_*`, `push_subscriptions`) carry only what their table states:
- `id uuid` (UUIDv7, can be generated on the client) PK.
- `created_at`, `updated_at timestamptz not null`; `version integer not null default 1` (optimistic
  concurrency: PATCHes send `version`; if it does not match → 409).
- `deleted_at timestamptz null` (soft delete; normal queries filter `deleted_at is null`).
- Manual order: `sort_key text` with fractional indexing (lexicographic order, collation "C").
- Authorization is resolved per **list**: a user accesses a task if they are a member of its list.

## Identity and session

**users**
- id, `oidc_issuer text`, `oidc_subject text` — UNIQUE(oidc_issuer, oidc_subject)
- `email text null`, `display_name text null` (informational, refreshed on login)
- `time_zone text not null` (IANA, e.g. `Europe/Madrid`)
- `locale text not null default 'en'`
- `week_start smallint not null default 1` (1 = ISO Monday)
- `date_format text not null default 'dd/MM/yyyy'` (CHECK `IN ('dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd')`), `time_format_24h boolean not null default true`
- `default_allday_reminder_time time not null default '06:00'`
- `theme text not null default 'system'` (system|light|dark)
- `last_login_at timestamptz`
- `updated_at timestamptz not null default now()`, `version integer not null default 1` (CHECK `version >= 1`; optimistic concurrency on `PATCH /api/v1/me`, not bumped by OIDC login metadata refresh)

**sessions**
- `id text` PK (random token ≥ 256 bits; the **hash** is stored, not the token)
- user_id → users, `created_at`, `last_seen_at`, `expires_at` (sliding), `absolute_expires_at`
  (login + 30 days), `user_agent text`, `ip inet`

**oidc_login_states** (ephemeral, TTL 10 min, deleted when consumed)
- `state text` PK, `browser_binding_hash text` (hash of the value of the initiating browser's transient cookie),
  `nonce`, `pkce_verifier`, `redirect_to` (local path only), `expires_at`

## Organization

**folders**
- id, owner_id → users, `name` (CHECK trimmed 1..100 chars), `sort_key` (`COLLATE "C"`), `create_fingerprint text null` (+ conventions)
- Partial index `(owner_id, sort_key) WHERE deleted_at IS NULL`

**lists**
- id, owner_id → users, `folder_id null` → folders, `name` (CHECK trimmed 1..100 chars), `color text null` (CHECK `#rrggbb` lowercase hex), `sort_key` (`COLLATE "C"`), `create_fingerprint text null`
- `kind text not null default 'normal'` (normal|inbox); partial UNIQUE (owner_id) WHERE kind='inbox';
  CHECK (kind <> 'inbox' OR folder_id IS NULL); CHECK (kind <> 'inbox' OR deleted_at IS NULL)
- Partial indexes `(owner_id, sort_key) WHERE deleted_at IS NULL`, `(folder_id) WHERE deleted_at IS NULL AND folder_id IS NOT NULL`

**list_members** (multi-user from day 1; in the MVP only the owner's row exists)
- list_id → lists, user_id → users, `role text` (owner|editor|viewer), `created_at`
- PK(list_id, user_id); index `(user_id)`
- Note: `folders` and list `sort_key` are **per user**; when sharing arrives, the recipient will need their
  own placement → future table `list_placements(user_id, list_id, folder_id, sort_key)`. In the MVP the
  `lists` fields are used (decision to review in phase 2, documented here so it is not forgotten).

**tags**
- id, owner_id → users, `name` (CHECK trimmed 1..100 chars), `color text null` (CHECK `#rrggbb` lowercase hex), `create_fingerprint text null` (+ conventions)
- Partial UNIQUE `(owner_id, lower(name)) WHERE deleted_at IS NULL`; partial index `(owner_id) WHERE deleted_at IS NULL`

**task_tags**
- task_id → tasks (`ON DELETE CASCADE`), tag_id → tags (`ON DELETE CASCADE`), PK(task_id, tag_id); index `(tag_id)`

## Tasks

**tasks**
- id, list_id → lists, `parent_id null`; ownership is derived from the list (there is no owner_id in tasks)
- UNIQUE(id, list_id) + composite FK (parent_id, list_id) → tasks(id, list_id) ON UPDATE CASCADE (a subtask is
  always in its parent's list); CHECK (parent_id <> id); trigger that prevents grandchildren.
- `created_by` → users
- `title text not null`, `description text not null default ''`
- `priority smallint not null default 0` (0 none, 1 low, 3 medium, 5 high — TickTick-like values)
- `status text not null default 'open'` (open|completed), `completed_at timestamptz null`, `completed_by null`
- `sort_key`
- Date:
  - `date_kind text not null default 'none'` (none|allday|datetime)
  - `due_date date null` (allday and datetime: civil date)
  - `due_time time null` (datetime only: wall-clock time)
  - `time_zone text null` (null = floating → user's zone; IANA value = pinned)
  - `due_at timestamptz null` (pinned only: computed instant, denormalized; recalculated when
    date/time/zone/recurrence change)
- Recurrence:
  - `rrule text null` (RRULE RFC 5545 without DTSTART; DTSTART = the series' date)
  - `repeat_from text null` (due|completion)
  - `series_start date null` (the series' original DTSTART, base for COUNT)
  - `occurrence_count integer not null default 0` (consumed occurrences, for COUNT)
- `create_fingerprint text null` (SHA-256 of canonical normalized `POST /tasks` or `POST /tasks/:id/duplicate` payload for idempotent retries)
- `delete_batch_id uuid null` (shared UUIDv7 recorded on a soft-deleted task and any subtasks cascade-deleted in
  the same operation so restore only resurrects children from that delete; cleared on restore;
  CHECK `deleted_at IS NOT NULL OR delete_batch_id IS NULL`)
- `search_vector tsvector` STORED generated column over title + description (GIN index); trigram index on
  title. Checklist matches are unioned as candidate task IDs (via `checklist_items_text_trgm_idx`, no triggers)
  with title/description candidates rather than a correlated `OR EXISTS`, which would otherwise prevent
  PostgreSQL from combining the three GIN indexes and force a sequential scan on `tasks`.
- Indexes (partial WHERE deleted_at IS NULL): (list_id, status, sort_key), (list_id, due_date),
  (list_id, due_date) WHERE status='open' AND due_date IS NOT NULL,
  (list_id, completed_at DESC, id DESC) WHERE status='completed' AND completed_at IS NOT NULL,
  (parent_id), (due_at) WHERE due_at is not null.
- Subtasks cannot have `rrule` (CHECK `parent_id is null or rrule is null`).

**task_completions** (append-only: never updated or deleted)
- id, task_id → tasks, `occurrence_date date null` (null for undated tasks except undated subtasks of a recurring
  parent, which inherit the parent's current occurrence date/time), `occurrence_time time null`,
  `completed_at timestamptz not null`, `completed_by` → users
- `kind text` (`completed|skipped|reverted|reopened`); `reverts_id null` → `task_completions` (required `NOT NULL`
  for `kind IN ('reverted', 'reopened')` and `NULL` for `kind IN ('completed', 'skipped')`, enforced by
  `task_completions_reverts_check` and partial unique index `task_completions_reverts_id_key` on `reverts_id`
  `WHERE reverts_id IS NOT NULL` so at most one reversal or reopen marker can reference a given completion)
- `snapshot jsonb not null`:
  - for `completed`/`skipped`: previous state of the task, subtasks, checklist and pending reminders/notifications,
    + `taskVersion` at the time of completion (Undo only if the task is still at `taskVersion + 1`);
  - for `reverted`: `{ "revertedFromVersion": <version before undo> }`;
  - for `reopened`: minimal `{ "taskVersion": <version before reopen> }` (with `completed_at` = reopen time,
    `completed_by` = caller, and `occurrence_date`/`occurrence_time` copied from the superseded completion).
- **"Current completion"** (one shared SQL predicate `isCurrentCompletionSql` used by the per-occurrence guard,
  Completed view, undo eligibility, and reopen's completion lookup): `kind IN ('completed', 'skipped')` AND no row
  with `kind IN ('reverted', 'reopened')` referencing it via `reverts_id`.
- At most one current completion/skip per `(task_id, occurrence_date, occurrence_time)`, with `NULLS NOT DISTINCT`
  semantics; guaranteed in the transaction with `FOR UPDATE` on `tasks` plus the per-occurrence guard (covered by
  concurrency tests). Reopening a completed task via `POST /tasks/:id/reopen` appends a durable `kind = 'reopened'`
  row referencing the current completion it supersedes (cascade-completed subtasks have no `task_completions` row of
  their own and append nothing). Re-completing or skipping a reopened task appends a fresh `completed`/`skipped` row:
  history stays strictly append-only and fully explains the timeline.
- Completed view: current `kind = 'completed'` rows (no `reverted` or `reopened` row referencing them) plus fallback
  completed non-recurring `tasks` rows without a matching current `completed`/`skipped` row (such as subtasks
  cascade-completed via `completeSubtasks: true`). Indexes `(completed_by, completed_at DESC)` and partial
  `(completed_at DESC, id DESC) WHERE kind='completed'`.

**checklist_items**
- id, task_id → tasks, `text`, `checked boolean`, `checked_at null`, `sort_key`; index `(task_id, sort_key)`;
  partial trigram GIN index `(text gin_trgm_ops) WHERE deleted_at IS NULL` for checklist search.

## Reminders and notifications

**reminders** (definition, relative to the task)
- id, task_id → tasks
- `trigger_type text not null default 'time'` (time|location|wifi — only time in the MVP)
- `offset_minutes integer null` (datetime: minutes before; 0 = at time)
- `days_before integer null` + `at_time time null` (allday: N days before at HH:MM; creating/updating with omitted/`null` `at_time` snapshots `users.default_allday_reminder_time` so subsequent default changes only affect new reminders, while `null` remains supported in schema/core as fallback to the user preference)
- Local consistency CHECK (offset_minutes xor days_before/at_time). Consistency with the task's `date_kind` and the
  maximum of 5 are validated in the app with `SELECT … FOR UPDATE` on the task.
- Index (task_id). Configuration columns for location/wifi will be added with their migration.

**reminder_jobs** (scheduler queue; one row per concrete firing)
- id, reminder_id → reminders, task_id, user_id
- `occurrence_date date not null`, `occurrence_time time null` (the occurrence it belongs to)
- `fire_at timestamptz not null` (computed with the effective zone)
- `status text` (pending|dispatching|done|cancelled|expired) — `done` when all its sends have finished (including mixed delivery sets where at least one delivery was `accepted` even if another device's retry later expired); `expired` only when overdue > 1 h with zero `accepted` deliveries (either discarded at claim time with 0 deliveries or finalized with an `expired` delivery and no `accepted` delivery)
- `claimed_at timestamptz null`, `claim_expires_at null` (if the process dies, the job is claimed again),
  `handled_at timestamptz null` (set durably under the job lock when the notification is snoozed or completed,
  preventing delayed sibling retries from minting usable tokens or sending)
- `generation integer not null` (= `tasks.version` at the last schedule-affecting change; part of the
  `idempotency_key`. Job liveness is decided by `status` — every schedule-affecting change cancels/regenerates
  pending jobs in the same transaction — NOT by `generation = tasks.version`. Non-schedule edits such as title,
  description, priority, sort key, or checklist mutations bump `tasks.version` without touching pending jobs.)
- `snoozed_from_job_id null` → reminder_jobs (snooze chain); partial unique index
  `(snoozed_from_job_id) WHERE snoozed_from_job_id IS NOT NULL` (enforces a 1-to-1 snooze chain: at most one
  snoozed child per source job)
- `idempotency_key text UNIQUE` = hash(reminder_id, occurrence, generation, snoozed_from_job_id)
- Index (task_id) WHERE status='pending' (cancellation); partial indexes `(task_id)` and `(claim_expires_at)`
  WHERE status='dispatching' (cancellation and lease recovery).
- Partial index (fire_at) WHERE status='pending'; index (user_id) WHERE status='pending' (recalculate on
  zone change); index `(user_id, fire_at)` (caller-scoped notification report range queries across all statuses).
- They are created/cancelled in the same transaction as the task change (cancelling non-terminal deliveries of
  cancelled jobs in the same transaction). When `users.time_zone` changes, pending non-snoozed `fire_at` values of
  floating datetime and all-day tasks (`tasks.time_zone IS NULL`) are recalculated in bounded set-based batches in the
  same transaction (`disambiguation: 'compatible'`; jobs > 1 h overdue transition to `expired` and are logged;
  `dispatching` jobs and snooze chains `snoozed_from_job_id IS NOT NULL` are untouched — preserving relative offsets
  for `10m`/`1h` snoozes, while `tomorrow` snoozes remain frozen instants computed at snooze time).
- The scheduler: `SELECT … WHERE status='pending' AND fire_at <= now() ORDER BY fire_at
  FOR UPDATE SKIP LOCKED LIMIT n`; overdue by > 1 h → `expired`.

**push_subscriptions**
- id, user_id → users, `endpoint text not null`, `p256dh text`, `auth text`, `user_agent text`,
  `device_label text null`, `created_at`, `last_success_at null`, `failure_count smallint`, `revoked_at null`
- `platform text default 'webpush'` (webpush|fcm|unifiedpush — provider abstraction)
- Partial unique index `(endpoint) WHERE revoked_at IS NULL` (enforces uniqueness among active subscriptions
  while retaining revoked rows so `notification_deliveries` keeps its FK history intact across revocation and
  cross-user device reassignment).
- Index (user_id) WHERE revoked_at IS NULL.

**notification_deliveries** (one row per notification × device; it is also the unit of sending and retry)
- id, job_id → reminder_jobs, subscription_id → push_subscriptions; UNIQUE(job_id, subscription_id);
  index `(subscription_id)`
- `status text` (pending|sending|accepted|gone|failed), `attempts smallint`, `next_retry_at null`,
  `claim_expires_at null` (claimable after 2 min), `first_attempt_at null` (timestamp of the first send claim),
  `sent_at null` (provider acceptance timestamp), `status_code int null`, `error text null`
- `tag text` stable per job (the browser replaces duplicates if a retry arrives twice)
- `clicked_at null` (timestamp of the first notification body click via `POST /api/v1/notification-clicks`),
  `actioned_at null`, `action text null` (timestamp and action name recorded independently when an action button
  is applied via `POST /api/v1/notification-actions`; stale actions invalidate sibling tokens without writing
  `action` or `actioned_at`)
- On 404/410 → `push_subscriptions.revoked_at` (not deleted: the history references it).

**notification_action_tokens** (actions from the Service Worker without a cookie)
- `token_hash text` PK, user_id, job_id → reminder_jobs (`ON DELETE CASCADE`),
  `delivery_id` → notification_deliveries (`ON DELETE CASCADE`, identifies which device delivery to record
  `clicked_at` or `actioned_at`/`action` on), `generation integer` (= `tasks.version` at send time),
  `allowed_actions text[]`, `expires_at` (24 h), `used_at null`
- Indexes `(job_id)`, `(delivery_id)`, `(expires_at)`, and `(used_at) WHERE used_at IS NOT NULL`.
  Tokens issued for earlier send attempts of the same delivery stay valid until any token of the job is used
  (actioned or snoozed) or expires — so a notification already delivered on an ambiguous earlier attempt stays
  usable even if a later retry fails — while using any token invalidates all unused sibling tokens of the same
  job (both other attempts of the same delivery and other devices). Hash-only storage is preserved.
- Atomic consumption: `UPDATE … SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now()`
  + check that `generation` = current `tasks.version` (otherwise no-op: the task advanced or was edited), in the
  same transaction as the action; then all tokens of the same job (siblings) are marked used. Replay → 200
  "already handled" response with no effects.

## Future (do not create in the MVP, reserved only)
- `list_placements` (per-user placement of shared lists).
- `api_tokens` (PAT for Hermes/MCP: hash, scopes, expires_at, last_used_at).
- `tasks.assignee_id`, `tasks.start_date/start_time`, `lists.default_view`, `reminders.trigger_config`,
  RP-initiated logout.
- When sharing lists: `reminder_jobs` are materialized per member with each one's zone (floating tasks
  mean "at 9 wherever you are"); tags, per user today, will need a decision on their scope.
- Maintenance: periodic purge of expired sessions and OIDC states (index sessions(expires_at)), expired/old-used
  action tokens and soft-deleted trash rows > 30 days (720 hours: subtasks, parent tasks, standalone checklist
  items, lists, folders and tags). Soft-deleted `reminders` on live tasks are intentionally kept and are **not**
  purged by maintenance so `reminder_jobs` and `notification_deliveries` delivery history stays intact until the
  owning task itself is purged.
- `change_log` / sync cursor for Android offline.
- `attachments`, `comments`, `habits`, `focus_sessions`.

## Key integrity rules (mandatory tests)
- Membership: `lists.folder_id` must be a folder of the same owner; `task_tags` only links tags of the list's
  owner (validated in app + tests). Creating a user = a transaction that creates user + Inbox + `list_members(owner)`.
- Soft delete of a list → soft deletes its tasks and cancels their notifications; of a parent → children. Purge at 30 days in
  order children → parents → lists (FK ON DELETE CASCADE after soft delete).
- No endpoint returns/modifies rows of lists where the user is not a member (404).
- A subtask is always in the same list as its parent; no grandchildren.
- Inbox: exactly one per user; not deletable.
- Complete/delete/change date/recurrence → pending reminder_jobs cancelled or regenerated atomically.
- Undo of completing a recurring task restores exactly the previous state (prev_state).
