# Review of PR #23 by GPT-6

## Summary

The organization endpoints cover folder, list, and tag CRUD, Inbox protection, and two-user `404` isolation. List deletion updates tasks, reminder jobs, and deliveries in one transaction. Two cases need particular attention before merge: restoring a task concurrently can leave a live reminder in a deleted list, and upgrading breaks idempotent retries for existing tasks.

## BLOCKING

None.

## IMPORTANT

1. **Restoring a task can leave it active in a deleted list.** `apps/server/src/org/service.ts:538` selects only active tasks for the delete cascade. `restoreTask` at `apps/server/src/tasks/service.ts:1414` locks the deleted task and checks membership without locking its list. After the cascade selects its tasks, restore can still see the list as active, reopen the omitted task, and regenerate its reminder jobs. Both transactions can commit. Acquire the user and active-list locks before the restore’s task locks, then revalidate the task’s list. Add a two-transaction regression covering both orderings and assert exactly zero active tasks and pending jobs after list deletion.

2. **Existing task-create retries return `409` after upgrade.** `apps/server/src/tasks/service.ts:577` adds `tagIds: []` to the canonical fingerprint even when the request contains no tags. I ran the fingerprint functions from `origin/main` and `HEAD` on the same untagged input and confirmed that the hashes differ. An existing client retry therefore fails the stored-fingerprint comparison. Preserve the previous canonical representation for empty or omitted tags and include sorted IDs for nonempty tags. Add an upgrade test with a pre-0004 fingerprint that expects `200` for the original request and `409` for a changed tag set.

3. **Concurrent appends can produce identical fractional keys.** `apps/server/src/org/service.ts:229` and `apps/server/src/org/service.ts:410` read the current maximum and insert without serializing key allocation. Two distinct creates can both append `a0` to an empty collection. The ID tie-breaker makes reads deterministic, but the core fractional-indexing function throws when asked to insert between those neighbors. Serialize automatic allocation per owner and collection before reading the maximum. Cover two concurrent creates with distinct client IDs and assert that a key can be generated between the results.

4. **A cross-owner move can retain source-owner tags on subtasks.** At `apps/server/src/tasks/service.ts:1297`, supplying `tagIds`, including `[]`, skips cross-owner cleanup entirely. Only the parent’s links are replaced. Even when `tagIds` is omitted, the cleanup uses the active-subtask set from `apps/server/src/tasks/service.ts:1065`, while the composite foreign key also moves soft-deleted children. This violates the list-owner tag invariant for writable shared lists and can surface a source-owner tag ID after restore. Apply ownership cleanup to every moved child independently of parent tag replacement. Test with an editor membership, a tagged child, and a soft-deleted tagged child.

## MINOR

- **The concurrency test can release its gate on an unrelated lock wait.** `apps/server/src/org/org.integration.test.ts:126` accepts any blocked backend in the database. Capture the holder’s backend PID and require that PID in the intended waiter’s `pg_blocking_pids` result before releasing the gate.
- **The documented lock order omits the new organization rows.** `docs/CONVENTIONS.md:7` goes directly from users to tasks. Add folders, lists, and tags in acquisition order, including the sorted-ID rule for locking multiple rows. This gives future restore and move changes the same reference as create and delete.
- **The change exceeds the brief’s size guideline.** `tasks/P1-T5-organization-backend.REPORT.md:80` discloses the overrun. `git diff --numstat` gives 1,632 changed lines after the brief’s exclusions, including the implementation report and prior review. Record the full count and an explicit size exception, or split at the migration/core-schema boundary.

## What I verified

- Inspected `git diff origin/main...HEAD`, the task brief, implementation report, schema, migration, services, routes, and tests. Migration 0004 supplies the tag tables, foreign keys, partial indexes, checks, and Inbox protection. The existing folder and list sort columns use `COLLATE "C"`. The DB tests cover both fresh installation and upgrade from 0003.
- Checked the strict input schemas, name and color normalization, version handling, folder detachment, tag uniqueness and replacement, and foreign-row handling. The integration tests cover foreign and deleted move targets, child movement, explicit and automatic ordering, and preservation of pending jobs and tags on same-owner moves. The API reference and subsystem map are updated.
- Checked the cascade assertions. They verify four newly deleted tasks sharing one batch, preservation of the previously deleted task’s batch, four cancelled jobs, a failed delivery, and two unaffected control jobs. The create-versus-delete test exercises both transaction orderings. The checked-in first review also records a PostgreSQL reproduction of the separate restore race.
- Ran targeted `node --input-type=module` checks against the actual fingerprint and fractional-key functions. The fingerprint comparison returned `false`. Independent appends to the same empty collection produced `a0` twice, and `generateKeyBetween` rejected the equal bounds.
- `git diff --check origin/main...HEAD` and `git diff --check` passed. `git log --format=%s origin/main..HEAD` showed seven Conventional Commit subjects. `git status --short` showed only the supplied untracked evidence file.
- The supplied evidence records a passing Nix quality build, including PostgreSQL integration tests. The implementation report records passing typecheck, lint, unit tests, build, and `drizzle-kit check`. I used that evidence for the full verification runs as requested.

VERDICT: CHANGES_REQUESTED