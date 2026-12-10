### 1. Violations of `DECISIONS.md` and `SPEC` ↔ `DATA-MODEL` contradictions

1. **[High] Missing per-subscription idempotency** ([DECISIONS.md](../DECISIONS.md#L82) vs. [DATA-MODEL.md §Reminders](../DATA-MODEL.md#L105-L119)): `reminder_jobs` has `idempotency_key`, but `notification_deliveries` has no `UNIQUE(job_id, subscription_id)`. If a send to several devices fails halfway and is retried, devices already notified receive duplicates.  
   *Proposal:* add `UNIQUE(job_id, subscription_id)` to `notification_deliveries` and filter subscriptions already `accepted` on retries.
2. **[Medium] Ambiguous domain conventions and missing `owner_id` in `tasks`** ([DECISIONS.md](../DECISIONS.md#L59-L73) vs. [DATA-MODEL.md](../DATA-MODEL.md#L3-L7)): it does not delimit which tables are "domain" tables (with `updated_at`/`deleted_at`/`version`) and omits `owner_id` in `tasks`.  
   *Proposal:* explicitly enumerate which tables carry those columns (excluding infrastructure/join tables: `sessions`, `oidc_login_states`, `reminder_jobs`, `notification_*`, `task_tags`) and record that ownership of `tasks` is derived from `lists.owner_id` + `created_by`.
3. **[Medium] Contradictory subtask dialog on recurring tasks** ([SPEC-MVP.md §5.2](../SPEC-MVP.md#L58-L59) vs. [§5.4](../SPEC-MVP.md#L80-L81)): §5.2 requires asking "Complete subtasks too?" when completing the parent, while §5.4 automatically unchecks subtasks on recurring tasks.  
   *Proposal:* omit the dialog on recurring tasks and reopen their subtasks directly when the occurrence advances.
4. **[Low] `/healthz` vs. `/readyz` and API client in `core`** ([DECISIONS.md](../DECISIONS.md#L87-L90) vs. [SPEC-MVP.md §3, §6](../SPEC-MVP.md#L20-L140)): `DECISIONS.md` puts DB+scheduler in `/healthz` and the API client in `packages/core`; `SPEC-MVP.md` moves them to `/readyz` and omits the API client.  
   *Proposal:* keep `/healthz` + `/readyz`, include the API client in `packages/core` and sync `DECISIONS.md`.

---

### 2. Errors and gaps in the data model

1. **[High] `UNIQUE` broken by `NULL` in `task_completions`** ([DATA-MODEL.md §Tasks](../DATA-MODEL.md#L79-L83)): in Postgres, `UNIQUE(task_id, occurrence_date, occurrence_time)` allows infinite duplicates for all-day tasks (`occurrence_time IS NULL`). Also, it declares the table immutable but [SPEC-MVP.md §5.4](../SPEC-MVP.md#L90) reverts rows on Undo.  
   *Proposal:* add `reverted_at timestamptz null` and use `UNIQUE NULLS NOT DISTINCT (task_id, occurrence_date, occurrence_time) WHERE reverted_at IS NULL`.
2. **[High] Impossible constraints via `CHECK`** ([DATA-MODEL.md §Organization, §Tasks, §Reminders](../DATA-MODEL.md#L39-L97)): in Postgres a `CHECK` cannot query other rows or tables (`tasks.parent_id` without grandchildren/same list; `reminders` consistent with `tasks.date_kind`), and in `lists` there is nothing preventing Inbox from being put in a folder.  
   *Proposal:* in `lists`, `CHECK (kind <> 'inbox' OR folder_id IS NULL)`; in `tasks`, `CHECK (parent_id <> id)`, `UNIQUE(id, list_id)` + composite FK `(parent_id, list_id) REFERENCES tasks(id, list_id) ON UPDATE CASCADE` and an anti-grandchildren trigger; in `reminders`, validate consistency in the service transaction.
3. **[High] Recurrence (`COUNT`/`UNTIL`), floating zones and DST** ([DATA-MODEL.md §Tasks](../DATA-MODEL.md#L66-L74), [SPEC-MVP.md §5.3–5.4](../SPEC-MVP.md#L73-L88)): it does not define whether skipped overdue occurrences increment `occurrence_count`, nor prevent a UTC `UNTIL` on floating tasks, nor specify whether `offset_minutes` is subtracted before or after the DST adjustment.  
   *Proposal:* require `UNTIL` as a civil date (`YYYYMMDD` without `Z`), count in `COUNT` only completed + recorded skips and compute `fire_at` by subtracting `offset_minutes` from the instant already resolved after applying the DST rule in the effective zone.
4. **[High] `reminder_jobs` queue without recovery or retries** ([DATA-MODEL.md §Reminders](../DATA-MODEL.md#L99-L110)): if the process dies in `sending` state, the job stays blocked; a retry policy and the "reschedule generation" column cited in `idempotency_key` are missing (which must also account for chained snoozes).  
   *Proposal:* add `locked_at` (reclaim after 2 min), `next_retry_at` (3 exponential retries on 5xx/network), `schedule_gen integer` on `tasks` and include `snoozed_from_job_id` in `idempotency_key`.
5. **[High] Security of sessions, OIDC and SW tokens** ([DATA-MODEL.md §Identity, §Reminders](../DATA-MODEL.md#L24-L122), [SPEC-MVP.md §4, §5.6](../SPEC-MVP.md#L33-L108)):
   - A 30-day sliding expiry with no absolute limit or `groups` revalidation gives indefinite access to users removed from `brinketask`.
   - `oidc_login_states` is not bound to an ephemeral cookie (vulnerable to *login CSRF*) nor restricts `redirect_to` (open-redirect).
   - The SW actions endpoint does not clarify its exemption from the CSRF `Origin` check nor the atomic consumption of the token.  
   *Proposal:* add `max_expires_at` (e.g. 30–60 absolute days), an ephemeral `HttpOnly` cookie bound to `state`, validate `redirect_to` as a relative path (`^/[^/]`), periodic purge of expired rows and atomic consumption `UPDATE ... WHERE used_at IS NULL RETURNING *`.
6. **[High] Incomplete `prev_state` for Undo on recurring tasks** ([DATA-MODEL.md §Tasks](../DATA-MODEL.md#L82)): saving only the parent's date/recurrence prevents restoring unchecked subtasks and checklist.  
   *Proposal:* also save the IDs/states of modified subtasks and `checklist_items` and require a matching `tasks.version` to allow Undo (or see §5).
7. **[Medium] Missing indexes and no soft-delete filtering** ([DATA-MODEL.md §Tasks, §Reminders](../DATA-MODEL.md#L77-L115)): the `tasks` indexes do not filter `WHERE deleted_at IS NULL`; indexes are missing on `reminder_jobs(task_id)` and pending `(user_id)` (cancellation and TZ change), `task_completions(completed_by, completed_at DESC)`, `checklist_items(task_id, sort_key)`, `reminders(task_id)`, `push_subscriptions(user_id) WHERE revoked_at IS NULL` and `sessions(expires_at)`.  
   *Proposal:* add these partial and maintenance indexes.
8. **[Medium] Future multi-user on floating tasks and tags** ([DATA-MODEL.md §Organization, §Reminders](../DATA-MODEL.md#L49-L108)): `tags` belong to `owner_id` and floating tasks assume a single `users.time_zone`, which breaks when sharing lists.  
   *Proposal:* document under "Future" that in shared lists `reminder_jobs` will be materialized per member according to their TZ and tags will require list scope.

---

### 3. Unspecified edge cases

1. **[High] Cascading delete** ([SPEC-MVP.md §5.1–5.2](../SPEC-MVP.md#L47-L62)): it does not define what happens when deleting a folder with lists, a list with tasks or a parent with subtasks. *Proposal:* folder → `lists.folder_id = NULL`; list/parent → cascading soft delete, canceling `reminder_jobs` in the same transaction.
2. **[Medium] Time zone on first login and travel/VPN** ([SPEC-MVP.md §5.3](../SPEC-MVP.md#L69-L70), [DATA-MODEL.md](../DATA-MODEL.md#L16)): `users.time_zone` is `NOT NULL`, but the OIDC callback does not receive the browser's TZ; also, auto-updating it with a VPN shifts all floating notices. *Proposal:* create the user with `UTC` (or `BRINKETASK_DEFAULT_TZ`), ask for non-intrusive confirmation before changing TZ and apply the rule `< 1 h` send / `>= 1 h` expire if the recalculation leaves overdue notices.
3. **[Medium] UI response to `409 Conflict`** ([DATA-MODEL.md](../DATA-MODEL.md#L5-L6)): it does not indicate whether the UI reloads, merges or overwrites, nor whether the SW sends `version`. *Proposal:* show a notice with reload in the UI; exempt idempotent SW actions from the `version` check.
4. **[Medium] Changing `date_kind` with active reminders** ([SPEC-MVP.md §5.3, §5.5](../SPEC-MVP.md#L66-L95)): it does not specify what happens when going from `datetime` → `allday` or `none`. *Proposal:* to `none`, delete reminders; between `datetime` and `allday`, require the `PATCH` to send the new reminders (or `400`).
5. **[Medium] Time of "Snooze Tomorrow"** ([SPEC-MVP.md §5.5](../SPEC-MVP.md#L97)): it does not specify at what time it rings tomorrow. *Proposal:* same local time for `datetime` tasks, and `default_allday_reminder_time` for `allday`.
6. **[Medium] Dated subtasks in Smart Lists and recurring tasks** ([SPEC-MVP.md §5.2, §5.7](../SPEC-MVP.md#L57-L117)): it does not clarify whether a dated subtask appears independently in `Today`, nor what happens to its `due_date` when the recurring parent advances. *Proposal:* list dated subtasks in `Today`/`Next 7 Days` with a reference to the parent; on recurring tasks, clear the subtasks' `due_date` when reopening them.
7. **[Low] Editing RRULE and nonexistent tokens in Quick Add** ([SPEC-MVP.md §5.4, §5.7](../SPEC-MVP.md#L83-L122)): it does not specify whether editing the RRULE resets `series_start`/`occurrence_count`, nor whether unknown `#tag` or `^List` are created on the fly. *Proposal:* editing RRULE resets `series_start = due_date` and `occurrence_count = 0`; Quick Add only links existing entities (otherwise they remain as text).

---

### 4. Acceptance criteria and phases

1. **[High] Unverifiable exit in Phase 1a** ([SPEC-MVP.md §9](../SPEC-MVP.md#L171-L175)): "Bruno runs the flow and it works for him" validates neither security nor resilience.  
   *Proposal:* add mandatory tests to the exit: `403` rejection without the `brinketask` group, restart with a pending notice → only 1 delivery, and complete → 0 subsequent deliveries.
2. **[Medium] Phase 0 misaligned with its deliverables** ([SPEC-MVP.md §9](../SPEC-MVP.md#L163-L170)): the spikes (recurrence, Web Push) and Pocket ID HTTPS are not listed in "Exit", while the wireframe blocks technical foundations.  
   *Proposal:* move the wireframe to Phase 1b and require at the exit of Phase 0: `nix flake check` + `nixosTest` with `/readyz` 200, working Podman/Docker, OIDC login on `brinketask.<test-domain>` and a real SW action test.
3. **[Medium] Missing thresholds in Phase 1b and `/readyz`** ([SPEC-MVP.md §6, §9](../SPEC-MVP.md#L140-L180)): "WCAG 2.2 AA target", "no lost notices" and "age of the pending notice" are not measurable.  
   *Proposal:* `/readyz` returns `503` if a pending job exceeds `120 s` (polling 15 s); `axe-core` with 0 critical/serious failures; during the 2 weeks of use, 100 % of due jobs sent to the push provider in `< 60 s` (separating OS/browser failures).

---

### 5. Over-engineering to remove from the MVP

1. **[High] NLP parser for dates/recurrence with live chips** ([SPEC-MVP.md §5.7](../SPEC-MVP.md#L120-L122)): `DECISIONS.md` only requires multi-language design; implementing full NLP consumes weeks and generates false positives.  
   *Proposal:* leave deterministic shortcuts (`#tag`, `!priority`, `^List`) + keyboard pickers and postpone NLP to Phase 2.
2. **[Medium] Fractional indexing in 4 tables** ([SPEC-MVP.md §5.1](../SPEC-MVP.md#L50), [DATA-MODEL.md](../DATA-MODEL.md#L8)): unnecessary complexity in a single-user online MVP.  
   *Proposal:* use `position integer` with steps of 1024 and local reindexing per container.
3. **[Medium] RP-initiated logout and `oidc_id_token_hint`** ([SPEC-MVP.md §4](../SPEC-MVP.md#L37), [DATA-MODEL.md](../DATA-MODEL.md#L27)): stores a sensitive JWT in the DB without `DECISIONS.md` requiring it.  
   *Proposal:* remove the column and do local logout only.
4. **[Medium] `search_vector` triggers over `checklist_items`** ([DATA-MODEL.md §Tasks](../DATA-MODEL.md#L75)): complicates migrations and optimistic concurrency.  
   *Proposal:* `STORED` generated column over `tasks(title, description)` + `pg_trgm` on `title`, and search `checklist_items` with `EXISTS (... ILIKE ...)`.
5. **[Low] Reserved columns without a consumer and Undo on recurring tasks** ([DATA-MODEL.md](../DATA-MODEL.md#L40-L96), [SPEC-MVP.md §5.4](../SPEC-MVP.md#L90)): `default_view`, `assignee_id`, `start_date/start_time` and `trigger_config` can be added later without blocking, and Undo on recurring tasks introduces a high risk of state corruption.  
   *Proposal:* remove those columns until their phases and limit Undo in the MVP to completing/deleting non-recurring tasks.
