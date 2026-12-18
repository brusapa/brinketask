# Review of PR #32 by Claude Opus 5.5

## Summary

PR #32 adds four things:
- **30-day trash purge.** It runs in batches, is serialized across instances by a transaction-scoped advisory lock, and runs from the maintenance loop at a configurable interval.
- **Two-user isolation audit.** One table-driven integration test lists every route straight from Hono's `app.routes`. It fails if a concrete route has no case or if any unexpected wildcard route appears.
- **Issue #12.** Nested checklist and reminder create/delete/reorder accept an optional `taskVersion` precondition. Duplicated code was moved into shared `visibleTaskCondition` and `resolveExisting*Create` helpers, and the hanging-gate concurrency test is fixed.
- **Issue #8.** The OIDC test no longer prints credentials in assertion messages, and the P0-T4 report label is corrected.

I checked every acceptance criterion and deliverable in `tasks/P1-T14a-trash-purge-isolation.md` against the code.

**Purge order and cascades match DATA-MODEL:** subtasks → parent tasks → checklist items → lists → folders → tags.
- The parent and list stages only delete rows with no remaining children. This keeps each transaction's cascade small, and it cannot remove a live child, because a list or parent delete soft-deletes its children with the same timestamp.
- Folders release any remaining soft-deleted lists (set `folder_id` to null), locking folders before lists. The "no list in a live folder" rule means a folder with a live list is never purged.
- The self-referencing FKs (`snoozed_from_job_id`, `reverts_id`) always point within the same task, so the cascade removes both rows in one statement and the end-of-statement FK check passes. The test covers this.

**30-day boundary:**
- The cutoff is `Temporal.Instant` minus 720 hours, compared against `timestamptz` with a strict `<`. It does not depend on the time zone or DST.
- The test covers 29d23h, exactly 30d and 30d+1s, across a DST change.

**Restore vs purge:** restore only works within the 60 s undo window, so it cannot overlap with purge-eligible rows (older than 30 days). The test also covers `404` after the purge.

**Concurrency:**
- Each batch first calls `pg_try_advisory_xact_lock`, so a second purger skips the pass instead of waiting.
- Candidate rows are taken with `FOR UPDATE SKIP LOCKED` in `id` order.
- The test runs two purgers on separate pools without sleeps.

**Logging, config and shutdown:**
- Logs contain counts only, and errors go through `summarizeError`.
- `BRINKETASK_PURGE_INTERVAL_SECONDS` (10–86400, default 900) is validated and documented, and the NixOS module can set it through `settings`.
- Shutdown waits for an in-flight pass before closing the DB pool.

**Issue #12:**
- The `taskVersion` check runs after the idempotent-replay lookup, so a client retrying with its original `taskVersion` still gets `200`.
- The `23505` (duplicate key) recovery paths now use a `REPEATABLE READ READ ONLY` snapshot.
- The `action-tokens.ts` change behaves the same as before.

I found no blocking or important problems. The findings below are minor follow-ups.

## Findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **Every purged task triggers full scans of `reminder_jobs` and `tasks`, because the cascade has no usable index.**
   - `apps/server/src/maintenance/trash-purge.ts:157-216`; indexes in `apps/server/drizzle/0002_tasks_and_reminders.sql:118,127`.
   - Deleting a task makes PostgreSQL run cascade queries on:
     - `reminder_jobs.task_id`, which only has partial indexes (`status = 'pending'` / `'dispatching'`);
     - `reminder_jobs.reminder_id`, which has no index at all;
     - `tasks(parent_id, list_id)`, where the only `parent_id` index is partial (`deleted_at IS NULL`).
   - I checked this on a migrated database with `enable_seqscan=off`:
     - `DELETE FROM ONLY reminder_jobs WHERE $1 = task_id` and `... = reminder_id` both still plan a **Seq Scan**.
     - The `tasks` parent cascade falls back to a whole-index scan of `tasks_id_list_id_key`, where `list_id` is not the leading column.
   - A 500-row batch therefore does about 1,500 full scans while holding the advisory lock. `reminder_jobs` is the table that grows forever. This is fine at single-user scale today, but it should be fixed.
   - The stage-2 "no children left" check (`trash-purge.ts:170-173`) has the same index gap.
   - **Fix (follow-up migration):** add plain indexes on `reminder_jobs(task_id)`, `reminder_jobs(reminder_id)` and `tasks(parent_id)`. Alternatively, lower `DEFAULT_PURGE_BATCH_SIZE` until those indexes exist.

2. **Soft-deleted reminders on live tasks are never purged.**
   - `apps/server/src/maintenance/trash-purge.ts:112-118` (doc comment) and the report.
   - DATA-MODEL (§Maintenance, around line 190) says "soft deletes > 30 days" are purged. Checklist items are purged, but reminders are kept forever on purpose, to keep delivery history.
   - The brief only names tasks, lists, folders and tags, so this is allowed. But it contradicts DATA-MODEL, and it was never recorded as a decision.
   - **Fix:** either record the exception in `DATA-MODEL.md`/`DECISIONS.md`, or add a reminder stage. That stage would only purge reminders soft-deleted more than 30 days ago whose `reminder_jobs` are all finished (terminal state).

3. **Action-token cleanup now runs from two loops, with no `ORDER BY` or `SKIP LOCKED`.**
   - `apps/server/src/maintenance/trash-purge.ts:345-361` and `apps/server/src/scheduler/scheduler.ts:253`.
   - `purgeActionTokensBatch` is now called by both the scheduler and the maintenance loop, on every replica.
   - Its `DELETE ... WHERE token_hash IN (SELECT ... LIMIT n)` has no order. Two overlapping runs can lock the same rows in different orders. The risk of a deadlock is low but not zero, and the only cost would be a logged warning.
   - **Fix:** add `ORDER BY token_hash ... FOR UPDATE SKIP LOCKED` to the inner select, or drop the call from one of the two loops.

4. **`visibleTaskCondition` duplicates its SQL instead of composing it.**
   - `apps/server/src/tasks/service.ts:263-282`.
   - The read and write variants repeat the whole `EXISTS` block, which brings back the drift risk issue #12 was meant to remove.
   - **Fix:** build one fragment and add `AND lm.role <> 'viewer'` with `requireWrite ? sql\`...\` : sql\`\``.
   - Also, `tasks/service.ts` (around lines 331-390, 537), `views.ts` and `search.ts` still use `innerJoin(listMembers…)` copies of the membership check. These match the issue's wording, but the report's claim that "all task membership checks use shared `visibleTaskCondition`" overstates it. Reword the report.

5. **Unnecessary non-null assertions.**
   - `apps/server/src/tasks/service.ts:2919` and the matching spot in `createReminder`: `return existing!;`.
   - **Fix:** give `resolveExisting*CreateInTx` overloads (or split the `'not-found'` case into its own helper) so it returns a non-null type.

6. **The report names the wrong branch.**
   - `tasks/P1-T14a-purge-isolation.REPORT.md:3` says `p1/trash-purge-isolation`; the brief says `p1/purge-isolation`.
   - **Fix:** use one name consistently (the PR branch is `p1/trash-purge-isolation`, so update the brief or explain the difference in the report).

## What I verified

- Read `git diff origin/main...HEAD` in full: purge module, maintenance loop, config/main wiring, service/routes/schema changes, isolation test, purge test, nix test diff and report.
- Read the brief, issues #8 and #12 with all their comments (`gh issue view`), the DATA-MODEL maintenance and integrity rules, and the org-service list/folder soft-delete paths. This confirmed that tasks are soft-deleted with their list and that lists are released when their folder is deleted.
- `pnpm install --frozen-lockfile` inside `nix develop`: OK.
- Throwaway private-socket PostgreSQL, then `vitest run src/maintenance/trash-purge.integration.test.ts src/isolation.integration.test.ts src/tasks/tasks.integration.test.ts`: **3 files, 40 tests passed**.
- `vitest run packages/core/src/task-schemas.test.ts`: 13 passed. `vitest run apps/server/src/config.test.ts`: 24 passed.
- `tsc --noEmit` for `apps/server`: exit 0.
- `EXPLAIN` of the queries PostgreSQL runs for the cascade, on a freshly migrated database with `enable_seqscan=off`: Seq Scan on `reminder_jobs` for both `task_id` and `reminder_id`; whole-index scan of `tasks_id_list_id_key` for the `tasks` cascade (MINOR 1).
- `git diff --check origin/main...HEAD`: clean. Grep of the diff for absolute home paths, `file://` and private IPs: no matches.
- Non-test changes are +796/−180 lines, just under the brief's target of about 800.
- The spikes lint exclusion (`eslint.config.js`, `.prettierignore`) is already on `main`, as the report says.
- I did not run the full suite, `nix flake check`, smoke or e2e, as the verification policy says. `.review-evidence.md` records a passing `quality` check.

VERDICT: APPROVE
