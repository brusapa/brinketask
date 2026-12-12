# Review of PR #23 by Claude Opus 5.5

## Summary

PR #23 adds the organization backend: migration `0004_organization.sql`, core schemas for folders, lists and tags (Zod), the folder, list and tag endpoints, task `tagIds`, and stricter cross-list task moves. Overall it is careful work:

- **Authorization:** every new endpoint is scoped by owner or by `list_members`, and foreign rows return `404`.
- **Locking:** `createTask` and `updateTask` now take a consistent order: `users` → `lists FOR SHARE` (sorted) → `tags FOR SHARE` (sorted) → tasks.
- **List delete:** soft-deletes tasks under one `delete_batch_id` and cancels their pending and dispatching jobs in the same transaction. A test checks the exact job and delivery counts.
- **Migration:** matches the updated `DATA-MODEL.md`.
- **Tests:** concurrency is coordinated deterministically with `pg_blocking_pids`.

I found one real gap in the main invariant this task protects ("no live reminders for tasks in a deleted list"). `restoreTask` is not serialized against `deleteList`, and I reproduced the problem against PostgreSQL. The rest are minor.

## Findings

### BLOCKING

None.

### IMPORTANT

**1. `restoreTask` can bring a task back into a list that is being deleted, leaving pending reminder jobs on a deleted list.**
`apps/server/src/org/service.ts:538-549` (`deleteList` locks only *active* tasks) and `apps/server/src/tasks/service.ts:1406-1416` (`restoreTask` → `lockMemberTask`, which checks list membership with a plain `EXISTS` on `lists` and never locks the list row).

- **How it happens:**
  1. `deleteList` takes `lists FOR UPDATE` and runs its `SELECT … tasks … deleted_at IS NULL FOR UPDATE`.
  2. A task deleted within the 10 s undo window is excluded from that set, so it is not locked.
  3. A concurrent `POST /tasks/:id/restore` locks that task row and checks list membership in its own READ COMMITTED snapshot, where `lists.deleted_at` is still `NULL`.
  4. The restore succeeds, regenerates `reminder_jobs` and commits.
  5. `deleteList` then commits.
- **Result:** an active task with `pending` jobs sits in a soft-deleted list. The scheduler (`apps/server/src/scheduler/scheduler.ts:675`) only checks `task.deletedAt` and `status`, so the reminder still fires. The user cannot see or remove the task, because every endpoint returns `404` for a deleted list. This breaks SPEC-MVP §5 ("Deleting a list → its tasks are deleted (soft) and their notifications cancelled, in the same transaction"), the brief's lock-order requirement (deliverable 4), and CONVENTIONS §3.
- **Reproduced:** I wrote a throwaway integration test (since deleted) that runs the `deleteList` steps (list `FOR UPDATE`, active-task `FOR UPDATE`, `UPDATE lists SET deleted_at`) in an open transaction, then calls `restoreTask` and commits. Final state: `task_deleted = null`, `list_deleted` set, `pending = 1`, and the test passed.
- **Fix:** in `restoreTask`, do an unlocked read of `listId` first, as `updateTask` already does. Then call `lockActiveListsForShare(tx, userId, [listId], true)` before `lockMemberTask`, so the order stays users → lists → tasks. Re-check that `task.listId` still matches after taking the lock.
  - Consider doing the same for every `lockMemberTask({ requireWrite: true })` path that creates jobs. For tasks that are already active, the current code is safe because `deleteList` locks the task row.
  - Add a deterministic regression test using the existing `afterListLock` hook, or a hook placed after the task `SELECT`. It should cover both orderings and assert zero pending jobs in the deleted list.

### MINOR

**2. The global lock order in `docs/CONVENTIONS.md` §1 is not updated.**
The report and the code comments (`apps/server/src/org/service.ts:100`, `apps/server/src/tasks/service.ts:1007`) say the order was extended to `users → folders → lists → tags → parent task → …`. `docs/CONVENTIONS.md` §1 still lists only `users → parent task → target task → reminder_jobs …`. CONVENTIONS §12 requires binding docs to be updated in the same PR. **Fix:** add `folders → lists → tags` between `users` and parent task in §1 and in the checklist.

**3. The diff is over the brief's size budget.**
The report states about 1,457 changed non-test lines against a budget of about 1,200 (`tasks/P1-T5-organization-backend.REPORT.md`, "Diff size note"). The overrun is disclosed, but the brief asked to stop at a clean boundary. **Fix:** none needed now. Note it for the reviewers and keep it in mind for T6.

**4. The `tagIds` hydration has redundant joins.**
At `apps/server/src/tasks/service.ts:357-373`, the `isNull(tags.deletedAt)` filter is redundant because `deleteTag` removes the links. The extra `tasks.deleted_at IS NULL` join also means a deleted task's DTO would show `tagIds: []` even though its links still exist. This is harmless today. **Fix:** optionally drop the redundant filter, or document why it is there.

**5. Moving a task across owners only filters the moved parent's tags.**
At `apps/server/src/tasks/service.ts:1296-1301`, when `tagIds` is sent together with a cross-owner move, only the parent's links are replaced. Subtasks keep tags owned by the source owner. This cannot happen yet with single-owner lists. **Fix:** when sharing arrives, apply the cross-owner strip to subtasks in both branches.

## Acceptance criteria check

| Brief item | Status |
| --- | --- |
| 1. Migration 0004 (tags, task_tags, CHECKs, lower(name) partial unique, indexes, Inbox invariants) | Met. Also adds `lists_inbox_not_deleted_check`. Forward-only like the earlier migrations; `DATA-MODEL.md` is synced. The upgrade path from 0003 with existing data is tested. |
| 2. Core schemas (strictObject, trimmed 1-100, colors, `tagIds` on TaskDto and inputs) | Met. Color format is `#RRGGBB`, normalized to lowercase and documented. |
| 3. Folders CRUD, delete detaches lists in the same tx, fractional sortKey | Met. It also detaches already-deleted lists. |
| 4. Lists CRUD, Inbox protection, same-owner folder, delete cascade + job cancellation in the same tx, lock order | Partly met. The cascade and cancellation work. The lock order with `restoreTask` does not hold (finding 1). |
| 5. Tags CRUD, case-insensitive 409, tag assignment (404 foreign, 400 duplicates), delete bumps task versions | Met. |
| 6. Move-task edge tests (foreign/deleted target 404, subtasks move, jobs untouched, sortKey, tags preserved) | Met. |
| 7. Two-user 404 on every new endpoint | Met (`org.integration.test.ts:1040`). |
| 8. Tests (idempotent retries 200/409/404, concurrent delete-list vs create-task, exactly N jobs cancelled, Inbox, folder delete, tag uniqueness, cross-owner tag 404, COLLATE "C") | Met. |
| 9. Docs (`docs/api.md`, AGENTS.md map) | Met. `CONVENTIONS.md` lock order is missing (finding 2). |
| 10. Report with self-review | Present. Its lock-order claim is broader than what is enforced for restore. |

## What I verified

- `git diff origin/main...HEAD` (21 files) and the commit list: 6 Conventional Commits, matching the report.
- I read `org/service.ts`, `org/routes.ts`, `org-schemas.ts`, the `tasks/service.ts` diff, `restoreTask` and `lockMemberTask`, the scheduler's task check, and the migration SQL against the schema and `DATA-MODEL.md`.
- I checked for deadlocks between `deleteList`, `deleteTag`, `deleteFolder`, `updateList`, `createTask` and `updateTask`:
  - Lists and tags are always locked before tasks.
  - Parent tasks are locked before subtasks, each group sorted by id.
  - There are no `FOR SHARE` → `FOR UPDATE` upgrades.
  - I found no lock cycle.
- `nix develop -c pnpm install --frozen-lockfile --prefer-offline`: OK.
- On a throwaway private-socket PostgreSQL, `vitest run src/org/org.integration.test.ts src/db/db.integration.test.ts src/tasks/tasks.integration.test.ts`: **3 files, 43 tests passed**.
- `packages/core`, `vitest run src/org-schemas.test.ts`: **4 tests passed**.
- Throwaway repro test for finding 1 (deleted afterwards): **passed**, which confirms the race. Final state was `{"task_deleted":null,"list_deleted":"…","pending":1}`.
- `.review-evidence.md`: the orchestrator reports `quality` passing and a clean `git diff --check`. I did not re-run the full suite, the pod or the flake check, as instructed.
- I left no changes in the worktree; `git status` shows only the untracked `.review-evidence.md`.

VERDICT: CHANGES_REQUESTED
