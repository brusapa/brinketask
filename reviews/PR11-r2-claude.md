# Review round 2 of PR #11 by Claude Opus 5.5

## Summary

Fix round 1 resolves all 12 arbitrated items. Every item has a regression test that runs against a real Postgres. The migration was edited in place: it adds `tasks.create_fingerprint`, `tasks.delete_batch_id` and `tasks_delete_batch_consistency_check`. `drizzle-kit` reports no drift and the 0001 → 0002 upgrade test still passes.

I also wrote a throwaway probe test, deleted afterwards. It covered:
- concurrent identical creates
- concurrent nested-ID retries
- subtask-create retries
- equivalent but non-canonical rrule PATCHes
- the new parent `FOR SHARE` → child `FOR UPDATE` lock order under concurrent parent and child completes

The probe found no regressions. Two MINOR, non-blocking notes remain.

## Status of round-1 findings and brief items

| # | Brief item (origin) | Status | Evidence |
|---|---|---|---|
| 1 | Foreign task ID on `POST /tasks` (GPT BLOCKING, Claude m-7) | **Resolved** | The pre-insert lookup is now scoped by membership (`service.ts:664-689`). The retry runs only when `databaseErrorConstraint(error) === 'tasks_pkey'` (`service.ts:792`). If the ID exists but is not visible, the result is `404` (`service.ts:821-824`). The isolation test covers "own Inbox + foreign task ID → 404, nothing created". `docs/api.md` documents the existence signal. Probe: Bob creating with Alice's task ID got `404 not_found`, and so did Bob creating a subtask under Alice's parent. |
| 2 | Client-ID collisions on nested resources returned 500 (both) | **Resolved** | `createChecklistItem` and `createReminder` look up the ID among visible rows under the task lock. They also catch `checklist_items_pkey` / `reminders_pkey` violations and answer 200 / 409 / 404. `createTask` maps inline collisions to 409 if the row is visible, 404 otherwise. Duplicate IDs in one payload return `400 duplicate_checklist_item_ids` / `duplicate_reminder_ids` (`task-schemas.ts:201-233`). The integration test covers retry, other-task, cross-user, inline and duplicate cases. Probe: 3 parallel identical checklist POSTs gave one 201 and two 200; same for reminders. A retry with `atTime: '09:00:00'` vs `'09:00'` returned 200. |
| 3 | Identical create retry returned 409 (GPT) | **Resolved** | A SHA-256 fingerprint of the canonical request is stored in `tasks.create_fingerprint` (`service.ts:498-537`) and compared on retry. The test with reverse sort keys and two reminders passes. Probe: 3 concurrent identical creates with inline checklist and reminder IDs gave 201, 200, 200. The 2 checklist items and exactly 1 pending job were not duplicated. |
| 4 | Undated subtask of a recurring parent could be completed only once (GPT) | **Resolved** | The child's completion row takes the parent's `(due_date, due_time)` (`service.ts:1404-1418`). The parent is locked `FOR SHARE` before the child is locked `FOR UPDATE`. The test completes the child across 2 occurrences and checks undo. Probe: complete child, complete parent, undo parent, complete parent again, complete the reopened child → 200. Five rounds of parent complete running in parallel with three child completes all returned 200, with no deadlock. |
| 5 | Unchanged `rrule` in PATCH restarted the series (Claude) | **Resolved** | `recurrenceChanged` compares the canonical rule and `repeatFrom` (`service.ts:1012-1027`). Otherwise the series only restarts when the due date moves before `seriesStart`, matching the branch for PATCHes without an rrule. The decision is documented in `docs/api.md`. Probe: after one completion of `FREQ=DAILY;COUNT=3`, PATCHing `COUNT=3;INTERVAL=1;FREQ=DAILY` kept `occurrenceCount=1` and `seriesStart=2026-06-01`. |
| 6 | UUIDv7 for client IDs (both minors) | **Resolved** | `uuidv7Schema` covers the create `id` of tasks, checklist items and reminders. `uuidSchema` is unchanged for references and path params. There are core and HTTP tests. |
| 7 | Restore resurrected an independently deleted child (GPT) | **Resolved** | Delete writes one shared `delete_batch_id` (UUIDv7); restore selects children by it and clears it. A CHECK constraint ties the column to `deleted_at`, and DATA-MODEL.md is updated. The same-instant test passes. |
| 8 | Hydration ran outside the authorization snapshot (GPT) | **Resolved** | Every child query in `hydrateTasks` joins `list_members` and `lists` for the caller. The read paths run in `REPEATABLE READ READ ONLY`. A test calls `hydrateTasks` directly with a pre-move row as a non-member. |
| 9 | Undo ignored subtasks created after completion (Claude m-5) | **Resolved** | Undo compares the number of current subtasks with the snapshot and checks each snapshot member, so the two sets must be equal (`service.ts:1862`). A test checks that undo returns 409 and changes nothing. |
| 10 | Job generation invariant (Claude m-3) | **Resolved** | Documented in DATA-MODEL.md (`reminder_jobs.generation` and `notification_action_tokens.generation`) and in `docs/api.md`. A test checks that a title PATCH bumps the version and leaves the pending job unchanged. |
| 11 | Series end with open subtasks (Claude m-4) | **Resolved** | `completeSubtasks` is now optional with no default. On a recurring parent, any value returns `400 complete_subtasks_not_allowed` (`service.ts:1394-1400`). This is documented, and a test covers the series-end case leaving the subtask and its job intact. |
| 12 | Test strength (GPT minor) | **Resolved** | The skip test now asserts the full pending set: 0 pending (2 cancelled) for the skipped occurrence, exactly 2 for the next, plus fire times and generation. The `PATCH /me` test asserts per-task sets, unchanged pinned job IDs and that Bob's floating job is untouched. |
| — | Deferred `taskVersion` precondition (Claude m-6) | **Deferred as arbitrated** | Recorded in the report. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **The `POST /tasks` retry path duplicates list resolution and the membership predicate.**
   - **Where:** `apps/server/src/tasks/service.ts:792-840`. The same `EXISTS (list_members … lists.deleted_at IS NULL)` fragment appears at `:248`, `:586`, `:617`, `:666`, `:796` and `:814`.
   - **Risk:** the `tasks_pkey` retry re-implements parent/list resolution and the fingerprint comparison from `attempt()`. A later change to one copy could silently drift from the other.
   - **Fix:** extract a `visibleTaskCondition(userId)` helper. Also extract one `resolveExistingCreate(tx, userId, input, resolvedListId)` function and use it in both the pre-insert check and the 23505 retry.

2. **Retry behaviour after the task changes is correct but undocumented.**
   - **Where:** `docs/api.md` (the `POST /tasks` row).
   - **Behaviour:** because the comparison now uses the stored fingerprint, a retry with the original payload after a later edit returns `200` with the *edited* task (probe: title `edited`). A retry after a soft delete returns `409 id_conflict`.
   - **Why it matters:** both are reasonable idempotency semantics, but offline clients (P1-T4) should know about them.
   - **Fix:** add one sentence: "A retry is matched against the original create payload, not the current state. It returns the current task even if it was edited since, and `409` once the task is deleted."

## What I verified

| Command / check | Result |
|---|---|
| Read every round-1 review and the fix brief. Read the full diff `b6c09df..HEAD` (service, routes, schemas, migration, schema.ts, errors.ts, DATA-MODEL.md, docs/api.md, report, tests). | Mapped every item above to its code and test |
| `pnpm install --frozen-lockfile` (nix dev shell) | ok |
| Throwaway Postgres (`initdb` in a `mktemp -d` dir, Unix socket only, unique port, TCP disabled) with `BRINKETASK_TEST_DATABASE_URL` set: `pnpm -r typecheck`, `pnpm lint`, `pnpm -r test` | All exit 0. Core 418/418, web 6/6, server 17 files / 231/231 (integration tests executed) |
| Scratch probe integration test (untracked, deleted, worktree clean) | Concurrent creates and nested retries, subtask retry, foreign-parent 404, undated child across advance/undo, deadlock probe, canonical-rrule PATCH, retry after edit/delete. Results as cited above |
| `pnpm -r build` | ok |
| `drizzle-kit check` / `drizzle-kit generate` | "Everything's fine" / "No schema changes" |
| `nix build --no-link --rebuild .#checks.x86_64-linux.quality -L` | exit 0. Log shows `tasks.integration.test.ts` (27) and `db.integration.test.ts` (4) running; core 418, server 231, web 6 |
| `nix flake check -L` | exit 0, but it printed "running 0 flake checks", so I built the checks explicitly |
| `nix build --no-link` of `nixos`, `nixos-login`, `format`, `shellcheck`, `module-eval` | exit 0 |
| `git diff --check origin/main...HEAD` | clean |
| Added-line scan for home paths, file URLs, private IPs, private keys, emails | clean |
| Tracked files | unmodified; Postgres cluster stopped and removed |

VERDICT: APPROVE
