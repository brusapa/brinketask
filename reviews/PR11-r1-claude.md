# Review of PR #11 by Claude Opus 5.5

## Summary

PR #11 adds migration `0002_tasks_and_reminders`, the task/checklist/reminder/profile service layer, `/api/v1` routes, reminder-job materialization and 17 Postgres integration tests. It also closes the issue #10 follow-ups.

Most of it is solid:
- **Migration:** matches DATA-MODEL.md. That covers the composite FK with `ON UPDATE CASCADE`, the `parent_id <> id` and no-rrule-on-subtask CHECKs, the no-grandchildren trigger, the generated `search_vector` with its GIN index, the trigram index, all partial indexes, `COLLATE "C"` sort keys, the reminder XOR check, and `reminder_jobs` with a UNIQUE `idempotency_key` and `snoozed_from_job_id`. `drizzle-kit` reports no drift, and upgrading from 0001 is tested.
- **Membership scoping:** every query goes through a `list_members` `EXISTS` check, so another user's resources return 404.
- **Job materialization:** cancel and regenerate always run inside the mutation's transaction. The task row is locked `FOR UPDATE`, and `PATCH /me` and task mutations are serialized through `users` `FOR UPDATE` / `FOR SHARE`.
- **DST and calendar math:** all of it goes through `@brinketask/core`.
- **Phase 1a scenario:** the test asserts exact job counts (2 → 0 old / 2 next → 2 restored).

I found two IMPORTANT defects, both confirmed with a scratch integration test against a real Postgres:
1. Client-supplied IDs on nested resources return a 500 when they collide.
2. A PATCH that re-sends an unchanged `rrule` restarts the series and resets its COUNT.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **A client-supplied ID that collides returns 500 `internal_error`, not a stable error code.**
   - **Where:** `apps/server/src/tasks/service.ts:1838` (`POST /tasks/:id/checklist`), `apps/server/src/tasks/service.ts:2039` (`POST /tasks/:id/reminders`), and `apps/server/src/tasks/service.ts:658` (initial `checklist[].id` in `POST /tasks`).
   - **What happens:** the schemas accept an optional client `id`, but a unique violation (23505) on these inserts is not handled. `createTask` also retries once on 23505 at line 712, then fails the same way.
   - **Observed:**
     - Retrying the same `POST /tasks/:id/checklist` with the same `id` gives `201` then `500`.
     - Same for reminders: `201` then `500`.
     - Bob posting a checklist item with an ID that Alice already uses gives `500`. That breaks the "stable error codes" requirement and acts as a small existence oracle.
     - `POST /tasks` with a colliding `checklist[].id` gives `500`.
   - **Why it matters:** offline and retry clients (the reason client IDs exist) will hit this.
   - **Fix:** under the task lock, select by `id` before inserting, or catch 23505.
     - If the row exists on the same task with the same payload, return it with 200 (idempotent, like `POST /tasks`).
     - Otherwise return 409 `id_conflict`.
     - In `createTask`, only retry when the conflict is on `tasks_pkey`.
     - Add tests for retry and for cross-user collisions.

2. **Re-sending an unchanged `rrule`/`repeatFrom` in `PATCH /tasks/:id` restarts the series and resets COUNT.**
   - **Where:** `apps/server/src/tasks/service.ts:802-836`.
   - **What happens:** any PATCH that *contains* `rrule` or `repeatFrom` sets `series_start = dueDate` and `occurrence_count = 0`, even when the canonical rule is identical.
   - **Observed:** with `FREQ=DAILY;COUNT=3`, completing once gave `occurrenceCount=1, seriesStart=2026-06-01`. A PATCH of `{title, rrule: <same>, repeatFrom: 'due'}` then gave `occurrenceCount=0, seriesStart=2026-06-02`, so the series gains an extra occurrence.
   - **Why it matters:** SPEC §5.4 restarts the series only when the rule is *edited*. A form-based web client (P1-T4) will typically send every field on each save, so this would quietly break COUNT.
   - **Fix:** restart the series only when the canonicalized `rrule` (or `repeatFrom`, if you decide that counts as an edit; please document it) differs from the stored value. Add a regression test.

### MINOR

3. **Pending `reminder_jobs.generation` falls behind `tasks.version`.** Title, description, priority and sortKey edits bump the version without regenerating jobs: `scheduleAffected` at `apps/server/src/tasks/service.ts:968`. Checklist create/update/delete/reorder does the same. Observed: after a title PATCH the task is at version 2 and its pending job has generation 1. This is fine if P1-T3 validates action tokens against `reminder_jobs.generation`, or deliberately against `tasks.version` ("the task was edited" ⇒ no effect, SPEC §5.5). Please record which one in DATA-MODEL.md or `docs/api.md`, so P1-T3 does not build on an unstated invariant.

4. **Series end ignores open subtasks.** At `apps/server/src/tasks/service.ts:1382`, completing the last occurrence completes the parent but leaves open subtasks open, with their pending reminder jobs still live. Observed: `seriesEnded=true`, parent `completed`, subtask `open`, job `pending`. `completeSubtasks` is also silently ignored for recurring tasks. Decide on the behaviour, either honouring `completeSubtasks` here or documenting it, and add a test.

5. **Undo does not notice subtasks created after the completion.** Creating a subtask does not bump the parent's `version`, so the check at `apps/server/src/tasks/service.ts:1611` passes. The loop at `apps/server/src/tasks/service.ts:1624` only checks subtasks that were in the snapshot. Observed: after complete, add a subtask dated 2026-06-08, then undo. The parent goes back to 2026-06-01 and the new subtask stays on 2026-06-08. Either reject undo when current non-deleted subtasks are not in the snapshot (`cannot_undo`), or bump the parent's version when a subtask is created or deleted.

6. **Nested mutations have no optimistic concurrency on the task.** Checklist create/delete/reorder and reminder create/delete take no task `version`, yet they bump it. Consider an optional `taskVersion` in the request body that returns 409 on mismatch, consistent with brief deliverable 2.

7. **Existence of another user's task ID is revealed.** `POST /tasks` with another user's task `id` returns 409 `id_conflict`, not 404 (`apps/server/src/tasks/service.ts:605`). This is flagged as decision 4 in the report, and the risk is low given UUIDv7's random bits. Just noting that it deviates from "behaves as nonexistent".

8. **`uuidSchema` accepts any UUID version.** At `packages/core/src/task-schemas.ts:22` it is `z.uuid()`, while the brief and DATA-MODEL specify client-generated UUIDv7. Consider `z.uuidv7()` for client-supplied `id` fields; keep path params generic.

## What I verified

| Command | Result |
|---|---|
| `git diff --stat origin/main...HEAD`, full read of the migration, `schema.ts`, `service.ts`, `reminder-jobs.ts`, `routes.ts`, the `app.ts` diff, `task-schemas.ts` and the tests | Reviewed against DATA-MODEL.md, SPEC §4/§5.2–5.5 and DECISIONS "Recurrence engine" |
| `nix build .#checks.x86_64-linux.quality -L` | exit 0. Log: core 416/416, web 6/6, server 17 files / 221 tests passed, including `tasks.integration.test.ts` (17) and `db.integration.test.ts` (4), so the integration tests were not skipped |
| `nix build .#checks.x86_64-linux.nixos .#checks.x86_64-linux.nixos-login` | exit 0 (VM test runs) |
| Throwaway Postgres (`initdb` in a `mktemp -d` dir, Unix socket only, unique port), `BRINKETASK_TEST_DATABASE_URL` set, then `pnpm -r typecheck` and `vitest run` in `apps/server` | typecheck done; **17 files / 221 tests passed** |
| Scratch probe integration test (untracked, deleted afterwards; worktree clean) | Confirmed findings 1, 2, 3, 4 and 5 as described. Also confirmed: a 6-reminder PATCH returns 400 `too_many_reminders`; moving a parent cascades `list_id` to its subtasks; moving into another user's list returns 404 |
| `drizzle-kit check` / `drizzle-kit generate` | "Everything's fine" / "No schema changes" (migration SQL matches `schema.ts`) |
| `pnpm lint`, `pnpm -r build` | Prettier clean; all builds done |
| `git diff --check origin/main...HEAD` | clean |
| Diff grep for home paths, private IPs and private keys | clean |
| `Date` audit in `apps/server/src/tasks` | only the epoch-ms DB binding in `clock.ts`; no calendar logic |
| Issue #10 diff | `mktemp -d` recipe, inputs-aware provenance header, unconditional `PRODUCT_ALIASES`, tzdata-skew sentence, historical label. The generated table's only changes are in the header |

VERDICT: CHANGES_REQUESTED
