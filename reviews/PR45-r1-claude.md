# Review of PR #45 by Claude Opus 5.5

## Summary

The PR adds `POST /api/v1/tasks/:id/reopen` and `POST /api/v1/tasks/:id/duplicate`, the core Zod schemas, docs, isolation cases and a large integration suite. Several parts are solid:

- **Reopen transaction:** lock order matches `docs/CONVENTIONS.md` §1 (users → lists → parent `FOR SHARE` → target `FOR UPDATE` → jobs), `version` and `status` are checked, and the 404 scoping is correct.
- **Future-only jobs:** reminder jobs are regenerated only for future fire times through the new `onlyFutureAfter` option.
- **Series-ended reopen:** restoring `occurrence_count` from the ending completion's snapshot is correct.
- **Duplicate:** the deep copy, the client-UUIDv7 idempotency (pre-write lookup plus `23505` recovery through `resolveExistingCreate`) and the 5-reminder / 50-tag limits follow the existing `POST /tasks` conventions.

The problem is how the PR meets "appends nothing to `task_completions`". It removes the per-occurrence `already_completed` guard and weakens the `DATA-MODEL.md` invariant "at most one current completion per occurrence". It then tries to *infer* "was this reopened?" from the task's current state in `listCompletedView`. That guess is wrong in both directions, and I reproduced both with real PostgreSQL:

1. **Real completions are hidden.** A recurring completion disappears from the Completed view whenever the task's current `(due_date, due_time)` equals the completed occurrence. This happens in normal flows that don't involve reopen at all, and it is a regression from `main`.
2. **Reopened tasks are not dropped.** A reopened dated subtask of a recurring parent stays in the Completed view, and after re-completing it appears twice.

The view/reopen semantics therefore need rework before merge. Recurrence and completions are a critical area.

## Findings

### BLOCKING

**B1. Completed view hides real recurring completions (regression from `main`)**
`apps/server/src/tasks/views.ts:601-605`

- **Cause:** for a completion whose snapshot has an `rrule`, the row is kept only if the occurrence differs from the task's current `due_date`/`due_time`, or if `isCurrentTaskCompletion` holds. `isCurrentTaskCompletion` requires `t.status = 'completed'`. So any open recurring task whose current occurrence equals a past completion's occurrence loses that history entry.
- **Scenario 1, reproduced (no reopen involved):** daily task with `repeatFrom: 'completion'`, due 2026-06-11, completed on 2026-06-10. The next occurrence is computed from the completion day, so the task advances to 2026-06-11 again. `GET /views/completed` returns **0 items** (on `origin/main`: 1 item). Completing a second time the same day is now allowed (on `main` it returned 409), and both completions are invisible.
- **Scenario 2, reproduced:** daily `repeatFrom: 'due'` task due 2026-06-10 is completed and advances to 2026-06-11. `PATCH` `dueDate` back to 2026-06-10. The Completed view drops from 1 item to 0.
- **Fix:** don't infer reopen from "task open on the same occurrence". Either:
  - restrict the exclusion to the reopened series-ending completion: it is the task's latest non-reverted completion/skip **and** `t.occurrence_count = (tc.snapshot->'task'->>'occurrenceCount')::int`. Reopen restores exactly that count, while a normal advance leaves `count = snapshot + 1`, which is true in both scenarios above; or
  - record the reopen explicitly, e.g. a nullable `tasks.reopened_completion_id` set by reopen and cleared on the next complete/skip, or a `kind = 'reopened'` marker if the brief owner accepts it.
- **Tests to add:** both scenarios above as regression tests.

**B2. Reopened dated subtask of a recurring parent stays in the Completed view and is duplicated after re-complete**
`apps/server/src/tasks/views.ts:607-616`

- **Cause:** for a subtask under a recurring parent, a completion is kept whenever `tc.occurrence_date IS DISTINCT FROM p.due_date`. A **dated** subtask stamps its own due date as the occurrence (`service.ts`, `advanceOrCompleteTaskInTx`). If that date differs from the parent's, the row is always kept, so the reopen exclusion never runs.
- **Reproduced:** weekly parent due 2026-06-12 with a subtask due 2026-06-11. Complete the subtask → 1 item. Reopen it → still 1 item (the brief requires it to drop). Re-complete → 2 items for the same subtask and occurrence.
- **Fix:** apply the "parent occurrence moved on" shortcut only to undated subtasks (`(tc.snapshot->'task'->>'dateKind') = 'none'`, or `t.date_kind = 'none'`). Dated subtasks should take the non-recurring path (`isCurrentTaskCompletion`).
- **Tests to add:** this exact case.

### IMPORTANT

**I1. A `DATA-MODEL.md` invariant is relaxed without a recorded decision**
`DATA-MODEL.md:106-109`, `apps/server/src/tasks/service.ts:2183`

- **What changed:** the binding "at most one current (non-reverted) completion/skip per `(task_id, occurrence_date, occurrence_time)`" invariant is replaced by "serialized by `FOR UPDATE` + version/status", and the guard `hasCurrentOccurrenceCompletion` is deleted.
- **Why it matters:** `DATA-MODEL.md` is a source of truth, and the change alters behaviour beyond reopen. Re-completing the same occurrence is now allowed in any situation, as in B1 scenario 1. The B1/B2 bugs come directly from losing a reliable "current completion" definition.
- **Fix:** add a `DECISIONS.md` entry approved by the owner. Preferably keep an explicit invariant: either reopen marks the reopened completion (see B1), or a per-occurrence check runs that ignores completions superseded by a recorded reopen.

**I2. The spec coverage table claims things that aren't true**
`tasks/P1-T19a-reopen-duplicate-backend.REPORT.md` (spec coverage table)

- The row "drops reopened entry from Completed view … done" is false (B2).
- The rows don't follow the `PROCESS.md` format of "one row per requirement of the referenced SPEC sections" (§5.2, §5.4, §5.5). They mirror the brief's deliverables instead.
- The brief's acceptance line "extend the Playwright E2E specs" is silently folded into the deferred UI row.
- **Fix:** correct the statuses after fixing B1/B2. Add rows per SPEC requirement. State explicitly that the E2E work is deferred to T19b and why.

### MINOR

**M1. The duplicate's sort-key advisory lock only serializes duplicates against each other**
`apps/server/src/tasks/service.ts:1855-1859`

- `createTask` (`nextTaskSortKey`) and `PATCH sortKey` don't take this lock. A concurrent append can still get the same key as a duplicate of the last task. This is harmless because ties are broken by `id`, but the comment's "global lock order" claim overstates it.
- **Fix:** either drop the lock, or document its limited scope.

**M2. Duplicating a task can fire a reminder at once**
`apps/server/src/tasks/service.ts:2052`

- Duplicate materializes jobs without `onlyFutureAfter`. A reminder that fired 30 minutes ago on the source is recreated as `pending` on the copy, and the scheduler's 1-hour window sends it straight away.
- **Fix:** pass `onlyFutureAfter: now` for duplicates, as reopen does, and document it.

**M3. Duplicate copies completed subtasks as open; the docs are inconsistent**
`apps/server/src/tasks/service.ts` (`duplicateTask`)

- All non-deleted subtasks are copied, including completed ones, recreated as `open`. The brief's "its subtasks (open)" could also mean "only open subtasks".
- The REPORT says "open subtasks" in one place and "active subtasks" in another.
- **Fix:** pick one meaning, state it in `docs/api.md`, and add a test with a completed subtask.

**M4. The reopen isolation probe sends `version + 1`**
`apps/server/src/isolation.integration.test.ts:976`

- Sending the *correct* version is a stronger check: it proves the 404 isn't produced by a version check.
- The case also doesn't assert that Alice's task is unchanged afterwards (status, version, completions).
- **Fix:** send the correct version and add those assertions.

## What I verified

- **Diff review:** `git diff origin/main...HEAD` — read every change in `service.ts`, `views.ts`, `reminder-jobs.ts`, `routes.ts`, the core schemas, the docs, the isolation test and the REPORT, against the brief, `DATA-MODEL.md` and `docs/CONVENTIONS.md`.
- **Environment:** `nix develop` → `pnpm install --frozen-lockfile --offline` and the core build succeeded.
- **Scratch reproductions on this branch:** I copied the PR's integration-test harness into a temporary untracked test file and ran it with `vitest run` against a throwaway private-socket PostgreSQL. The file was deleted afterwards; `git status` shows no changes to tracked files.
  - **B1 scenario 1** (repeat-from-completion early completion): Completed view showed 0 items; a second same-day completion returned 200 and the view still showed 0 items.
  - **B1 scenario 2** (`PATCH` due date back): 1 item before the patch, 0 after.
  - **B2** (dated subtask of a recurring parent): 1 item after completing, 1 after reopening (should be 0), 2 after re-completing.
  - **Undated subtask:** reopen dropped it correctly; re-complete showed 1 item; undoing the older completion correctly returned `409 cannot_undo`.
- **Same scratch test on `origin/main`** (temporary detached worktree, since removed): B1 scenario 1 showed 1 item, and the second completion returned 409 `already_completed`. That confirms B1 is a regression, while the old 409 was a separate pre-existing problem.
- **Not run, per policy:** the full suite, `nix flake check`, smoke and e2e. `.review-evidence.md` reports the quality check passing, which is consistent with these bugs being uncovered by the existing tests.

VERDICT: CHANGES_REQUESTED
