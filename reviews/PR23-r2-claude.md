# Review round 2 of PR #23 by Claude Opus 5.5

## Scope

The previous review round ended at commit `c370a81` (`docs: add PR 23 round 1 GPT review`). I reviewed only `git diff c370a81..HEAD`, which covers commits `3b81919` through `6dd14e7` and touches 7 files:

- `org/service.ts`
- `tasks/service.ts`
- `tasks/reminder-jobs.ts`
- `org/org.integration.test.ts`
- `docs/CONVENTIONS.md`
- `nix/tests/nixos.nix`
- the task report

## Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Claude I-1 / GPT I-1: `restoreTask` was not serialized against `deleteList` | **Resolved** | See "Item 1 detail" below the table. |
| 2 | GPT I-2: `createTask` fingerprint compatibility | **Resolved** | See "Item 2 detail" below the table. |
| 3 | GPT I-3: concurrent automatic sort-key allocation | **Resolved** | See "Item 3 detail" below the table. |
| 4 | GPT I-4 / Claude m-5: cross-owner move tag cleanup | **Resolved** | See "Item 4 detail" below the table. |
| 5 | GPT m-1: concurrency gate could release on an unrelated lock wait | **Resolved** | `waitForBlockedWaiter(holderPid)` now requires `holderPid = ANY(pg_blocking_pids(a.pid))`. Every hook (`afterListLock`, `afterActiveTasksLock`, `afterSortKeyLock`) passes `pg_backend_pid()`. |
| 6 | Claude m-2 / GPT m-2: CONVENTIONS lock order | **Resolved** | `docs/CONVENTIONS.md` §1 and the checklist now list `users → folders → lists → tags → parent task → target/child task → …`. They add the ascending-`id` rule for multiple rows of one kind and the rule to take the advisory lock first. |
| 7 | CI: NixOS migration count | **Resolved** | `nix/tests/nixos.nix:180` now expects `5` and also checks that `tags` and `task_tags` exist. A grep for `__drizzle_migrations` finds no other hard-coded count in `.nix`/`.sh` files; the DB integration tests compute their counts. |
| 8 | Claude m-3 / GPT m-3: size exception | **Resolved** | The report now records the full `git diff --numstat` total (6,147 changed lines), the historical non-test count, and an explicit size exception with its reason. |
| 9 | Claude m-4: redundant hydration filter | **Resolved** | The `tags` join and the `tags.deleted_at` filter are removed (`tasks/service.ts:356-370`). It is safe: `deleteTag` deletes every `task_tags` row for the tag in the same transaction (`org/service.ts:793`), so a soft-deleted tag never has links. |

### Item 1 detail: `restoreTask` vs `deleteList`

`restoreTask` (`tasks/service.ts:1428-1500`) now locks in this order:

1. It locks `users FOR SHARE`. This step moved ahead of the task locks.
2. It does an unlocked read of the task's `listId`/`parentId`, scoped to membership.
3. It calls `lockActiveListsForShare(..., true)`, which runs `FOR SHARE` with `deleted_at IS NULL`.
4. It locks the parent `FOR SHARE`, then the target task `FOR UPDATE` (via `lockMemberTask`), then revalidates `task.listId === taskMeta.listId`.

How the two orderings play out:

- **`deleteList` first:** restore blocks on the list row. After `deleteList` commits, READ COMMITTED re-checks the row and excludes it, so restore returns `404`.
- **Restore first:** `deleteList` waits for the list `FOR UPDATE` lock. Its active-task `SELECT` then sees the restored task, and `deleteList` soft-deletes it and cancels its jobs.

A side benefit: the parent `FOR SHARE` lock is now taken before the target `FOR UPDATE`. Before this change it came after, which broke the documented order.

The regression test (`org.integration.test.ts:649`) covers both orderings and asserts 0 active tasks and 0 pending/dispatching jobs in both. Without the list lock, ordering 1 would never block, so `waitForBlockedWaiter` would time out. The test therefore really guards the fix.

### Item 2 detail: fingerprint compatibility

`tagIds` is now left out of the canonical form when it is absent or empty. Non-empty tag sets add sorted IDs as the last key (`tasks/service.ts:540-576`).

I compared this with `origin/main`'s `computeCreateTaskFingerprint`. The key set and key order are identical when no tags are sent, so the hash is byte-for-byte the same as before.

The test at `org.integration.test.ts:1369` builds the old canonical form by hand and inserts a legacy row. It checks three requests with the same ID:

- `tagIds` omitted → `200`
- `tagIds: []` → `200`
- non-empty `tagIds` → `409 id_conflict`

### Item 3 detail: sort-key allocation

When `sortKey` is omitted, `createFolder` and `createList` take `pg_advisory_xact_lock(hashtextextended('brinketask:sort_key:<collection>:<owner>', 0))` before any row lock. That includes `lockOwnerFolderForShare` in `createList`. Tags have no sort key (none in migration 0004), so they need no lock.

I found no lock cycle. Only the create paths take this advisory lock, and they take it before anything else. No other path holds an org or user row lock and then asks for it.

The test at line 782 uses distinct client IDs. It asserts the keys are `['a0','a1']` and that `generateKeyBetween` works between them.

### Item 4 detail: cross-owner move

The subtask lock for moves now selects every child, including soft-deleted ones, in `id ASC` order (`tasks/service.ts:1070-1077`). Cross-owner cleanup now runs independently of `tagIds`:

- **Parent:** cleaned only when `tagIds` is omitted. A sent `tagIds` was already checked against the target owner by `lockOwnerTagsForShare(tx, targetListOwnerId, …)` at line 1051.
- **Children:** every moved child is always cleaned.

The version bump applies only to active children. This keeps the undo `version` check valid for soft-deleted children.

The test at line 1166 covers an editor membership and three cases: `tagIds` omitted, `[]`, and replaced. In each case it checks the active and soft-deleted child links, then restores the soft-deleted child and confirms no source-owner tag comes back.

## New findings in the round-1 fix diff

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**m-1. A concurrent parent move makes restore return a misleading `version_conflict`.**
`apps/server/src/tasks/service.ts:1480-1482`

- **How it happens:** a concurrent move of the parent cascades to soft-deleted children through the composite FK. If that move commits between the unlocked `taskMeta` read and `lockMemberTask`, the `listId` check fails. Restore then returns `409 version_conflict` with `currentVersion` equal to the version the client already holds, because soft-deleted children are deliberately not version-bumped.
- **Impact:** the window is tiny and a retry succeeds. The response is still semantically odd.
- **Fix:** either retry the `taskMeta` read and list lock once on a mismatch, or return a distinct code such as `409 conflict`/`cannot_restore`, and add a one-line comment explaining the case.

**m-2. `getBackendPid` is duplicated.**
`apps/server/src/org/service.ts:108-111` and `apps/server/src/tasks/service.ts:648-651`

- **Impact:** none functionally. The `Tx` type was widened with `execute` (`reminder-jobs.ts:15`) partly to support this helper.
- **Fix:** export it once, for example from `org/service.ts` next to the other shared lock helpers, or from a small `db` utility, and import it in `tasks/service.ts`.

## What I verified

- **Code read:** `git log --oneline origin/main..HEAD` and `git diff c370a81..HEAD`, all 7 files. I read the full new `restoreTask`, the `updateTask` move and tag cleanup, `lockActiveListsForShare`, `createFolder`/`createList`, `deleteList` hooks, `deleteTag` link removal, and the old `computeCreateTaskFingerprint` from `origin/main`.
- **Lock order:** I checked the new paths for deadlocks:
  - Restore runs users → list `FOR SHARE` → parent `FOR SHARE` → target `FOR UPDATE` → children, consistent with `deleteList` and `deleteTask`.
  - The advisory lock comes first in the create paths and nowhere else.
  - The cross-owner move locks children `id ASC` after the parent.
  - I found no `FOR SHARE` → `FOR UPDATE` upgrades.
- **Test strength:** each new concurrency test's gate requires the holder PID, so each would time out without its fix.
- **Integration tests:** on a throwaway private-socket PostgreSQL, `vitest run src/org/org.integration.test.ts`: **1 file, 12 tests passed**.
- **Hygiene:**
  - `git diff --check origin/main...HEAD`: clean.
  - Only `nixos.nix` hard-codes a migration count.
  - I added no absolute paths or private data.
- **Evidence and CI:** `.review-evidence.md` records a passing Nix `quality` build at head `6dd14e7`. `gh pr checks 23` still showed `nix flake check` as **pending** when I checked, so CI must confirm the NixOS VM test before merge. As instructed, I did not run the pod, smoke, e2e, flake check, or the full suite.
- **Worktree:** left unchanged; `git status` shows only the untracked `.review-evidence.md`.

VERDICT: APPROVE
