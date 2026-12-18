# Review round 2 of PR #32 by Claude Opus 5.5

## Scope

- **Previous round:** reviews committed in `f0939bb` (`docs: add PR 32 round 1 reviews`).
- **New commits reviewed:** `d9a7fe6..0bd4d70` (7 commits).
- **Files changed since round 1:** `trash-purge.ts`, `trash-purge.integration.test.ts`, `isolation.integration.test.ts`, `push/action-tokens.ts`, `config.test.ts`, `compose.yaml`, `nix/tests/module-eval.nix`, `DATA-MODEL.md`, the task brief and the report.

## (1) Status of previous findings and fix-brief items

| # | Source | Status | Evidence |
| --- | --- | --- | --- |
| Brief 1 / GPT I-1 | Unbounded cascade fan-out | **Resolved** | See note A below the table. |
| Brief 2 / GPT I-2 | Isolation audit used counts only | **Resolved** | See note B below the table. |
| Brief 3 / GPT I-3 | Restore contract | **Resolved** | The 60 s undo contract is kept and the restore test is unchanged. The brief deliverable 1 and test item 5 now separate 30-day retention from restore (`200` within 60 s, `409 cannot_restore` while retained, `404` after purge). The report says the same. The post-purge 404 assertion is still there. |
| Brief 4 / GPT minor | Compose does not forward the purge interval | **Resolved** | `compose.yaml:51` now forwards `BRINKETASK_PURGE_INTERVAL_SECONDS: ${BRINKETASK_PURGE_INTERVAL_SECONDS:-900}`. A regex test in `config.test.ts` checks it. A new `module-eval.nix` case checks that the setting passes NixOS assertions and is forwarded as `"300"`. |
| Brief 5 / Claude m-2 | Soft-deleted reminders never purged | **Resolved** | `DATA-MODEL.md` §Maintenance now records that soft-deleted reminders on live tasks are kept on purpose, to keep delivery history. It also lists the purged row kinds and the 720 h cutoff. |
| Brief 6 / Claude m-3 | Action-token cleanup has no order or skip-lock | **Resolved** | `action-tokens.ts:309-323` now uses a CTE with `ORDER BY token_hash ASC LIMIT n FOR UPDATE SKIP LOCKED` followed by `DELETE … USING`. A new test holds a row lock with `lock_timeout = 500ms` set and checks both the skip and the deterministic order. |
| Brief 7 / Claude m-4, m-6 | Report accuracy | **Resolved** | The report now describes the scope correctly: 7 inline uses in `tasks/service.ts` plus the write check in `action-tokens.ts`, while the join-based queries in `service.ts`, `views.ts` and `search.ts` still use joins. I grepped the code and the claim is exact (7 call sites in `service.ts`, 1 in `action-tokens.ts`). The branch name is now `p1/trash-purge-isolation` in both the brief and the report. |
| Claude m-1, m-5 | Indexes; non-null assertions | **Deferred** | The arbitration deferred these to a follow-up issue. They were correctly left untouched. |
| Claude m-4 (part) | `visibleTaskCondition` SQL composition | **Deferred** | Same as above. |

**Note A — fan-out (Brief 1).** `drainTasksBatch` (`trash-purge.ts:128-337`) works as follows:
- It locks the eligible tasks with `FOR UPDATE SKIP LOCKED`.
- It then drains dependents under one shared `remaining` budget, in this order:
  1. tokens
  2. deliveries
  3. `reminder_jobs`, leaf-first, so the `snoozed_from_job_id` self-reference is respected
  4. reminders
  5. `task_completions`, leaf-first, so `reverts_id` is respected
  6. checklist items
  7. `task_tags`
- The task row is deleted only once every dependent type has returned fewer rows than its limit.

Other stages:
- The tags stage drains `task_tags` before deleting the tag.
- The folders stage detaches lists within the same budget.

I checked every FK in `schema.ts`. Once the drains finish, deleting a task, tag or folder cascades nothing further.

The new test uses a tag with 11 `task_tags` and a task with more than 40 dependents (including a 3-deep snooze chain, a revert pair, deliveries and tokens). With `batchSize: 4` and `maxBatchesPerStage: 1`, it asserts:
- every pass deletes between 1 and 4 rows;
- the parent is deleted exactly once, at the end;
- one full multi-batch run drains both graphs.

**Note B — isolation audit (Brief 2).** The audit no longer compares counts:
- `snapshotAliceMutableState` reads 16 tables of Alice's data with full mutable columns, versions, `updated_at`/`deleted_at`, and `task_tags` rows that involve either Alice's tasks or Alice's tags.
- `snapshotBobCrossRefBaseline` covers Bob's target rows.
- Both are compared before and after every route case.
- `POST /push/subscriptions` asserts its one expected change (`revoked_at` on Alice's shared-endpoint row) inline.
- A negative-control test shows that count-preserving tampering is detected: tag rename, task title edit, checklist toggle, cross-user tag link, and reminder offset change.

## (2) Review of new changes

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **The folders stage can now spin without progress when a soft-deleted list is row-locked by another transaction.**
   - **Where:** `apps/server/src/maintenance/trash-purge.ts:470-509`.
   - **Cause:** the detach step now uses `FOR UPDATE SKIP LOCKED` on `lists`. In round 1 the `UPDATE` waited for the lock instead.
   - **Scenario:**
     1. A folder older than 30 days still has a soft-deleted list.
     2. Another transaction holds that list's row lock.
     3. The detach skips the list, so `NOT EXISTS (… l.folder_id = f.id)` keeps the folder in place.
     4. `hasMore = deleted.length < locked.length` is therefore `true` on every batch.
     5. The stage re-locks the same folder and repeats empty transactions until `maxBatchesPerStage` (100) is reached, all while holding the advisory lock.
   - **Impact:** the loop is bounded and causes no data harm; the folder is purged on a later pass.
   - **Fix:** in this stage, report `hasMore` only when progress was made, for example `hasMore = (detached.length > 0 || deleted.length > 0) && (deleted.length < locked.length || locked.length === batchSize)`. Alternatively, drop `SKIP LOCKED` from the detach, as before (the folder is already locked first, so the lock order stays folders → lists).

2. **The doc comment claims a strict per-transaction row budget that the lists stage does not meet.**
   - **Where:** `apps/server/src/maintenance/trash-purge.ts:344-348` ("every transaction deletes/modifies at most `batchSize` total rows").
   - **Cause:** the report's Fix round 1 item 1 makes the same claim. Stage 4 deletes up to `batchSize` lists, and each list deletion still cascades to `list_members` (`schema.ts:166`, `ON DELETE CASCADE`). A full batch therefore removes at least 2 × `batchSize` rows today, and more once lists are shared.
   - **Impact:** this fan-out is small (the number of members per list), so it is not the unbounded case GPT I-1 described, but the claim is overstated.
   - **Fix:** either reword the comment and the report to say "bounded by `batchSize` plus per-list membership rows", or drain `list_members` inside the budget the same way `task_tags` is drained.

3. **The token-hash ordering in the new action-token test is only partly meaningful.**
   - **Where:** `apps/server/src/maintenance/trash-purge.integration.test.ts` (the action-token test).
   - **Cause:** the inserted hashes (`tok-hash-a/b/c`) are not real SHA-256 hex values. The skip-lock and ordering assertions are still valid for this purpose.
   - **Fix:** no action needed. This is a note only.

## What I verified

- Read the fix brief and both round-1 reviews in full.
- Read the full diff `f0939bb..HEAD` for every changed file.
- Read the final `trash-purge.ts` end to end.
- FK check against `apps/server/src/db/schema.ts`:
  - `list_members` → `lists` cascade;
  - tokens → jobs/deliveries cascade;
  - deliveries → jobs cascade;
  - jobs → reminders/tasks cascade;
  - self-references with no action;
  - `task_tags` → tasks/tags cascade;
  - `folder_id` with no action.
  - Result: after draining, deleting a task, tag or folder cascades nothing more. Lists still cascade to `list_members` (MINOR 2).
- Lock safety of the drain:
  - Parents locked with `FOR UPDATE` block new FK-referencing inserts, because `FOR KEY SHARE` conflicts with them.
  - Each drain step makes progress; `hasMore` ends the loop in every stage except the skip-locked folder case (MINOR 1).
  - A commit always happens before `reminder_jobs` is locked when tokens or deliveries were deleted in the same transaction.
- Compared the round-1 folder stage (`git show f0939bb:…`) with the new one to confirm MINOR 1 is a regression from this round.
- Confirmed the scope of the `visibleTaskCondition` claim by grep:
  - 7 call sites in `tasks/service.ts` and 1 in `push/action-tokens.ts`;
  - the remaining `innerJoin(listMembers…)` queries are as the report describes.
- `git diff --check f0939bb..HEAD`: clean.
- Searched the new diff for home paths, `file://` and private IPs: no matches. The only IP is the existing loopback push endpoint in the test fixture.
- Commits since round 1 are Conventional Commits, one per brief item.
- Did not rerun tests, as the verification policy says. `.review-evidence.md` records a passing Nix `quality` check on head `0bd4d70`, which matches the checked-out HEAD.

VERDICT: APPROVE
