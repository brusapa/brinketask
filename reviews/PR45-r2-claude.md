# Review round 2 of PR #45 by Claude Opus 5.5

## Summary

Most of the round-1 findings are fixed:

- **B2** is fixed outright.
- **B1** is fixed for the two scenarios I reported.
- **I2, M1, M2, M3 and M4** are all resolved.

The fix has one problem. To avoid a marker column, it infers "this completion was superseded by a reopen" from the task's current recurrence state (`rrule`, `series_start`, `occurrence_count`). That guess is now used in two places: the restored per-occurrence guard (`hasCurrentOccurrenceCompletion`) and the Completed view. It breaks as soon as a reopened task's recurrence is edited.

I reproduced three ordinary user flows that end in a permanent `409 already_completed` on the task's current date. In each one the reopened completion also reappears in the Completed view. This is the case the brief's escape clause covered ("if this cannot be made correct without a marker column, STOP and document it"). It was neither handled nor documented.

## Status of previous findings and fix-brief items

| # | Item | Status | Evidence |
|---|---|---|---|
| B1 / brief 1 | Completed view hid real recurring completions | **Resolved for the reported scenarios** | `views.ts:577-600`: the exclusion is now restricted to the latest + restored-`occurrence_count` marker (with `rrule`/`series_start`/occurrence matching). New test at `reopen-duplicate.integration.test.ts:495` covers early completion with `repeatFrom=completion` and a backdated `PATCH dueDate`. History stays visible and the second completion returns `409 already_completed`. **But see new MINOR N2:** the marker can still match without any reopen. |
| B2 / brief 2 | Reopened dated subtask of a recurring parent kept or duplicated | **Resolved** | `views.ts` ELSE branch now requires `snapshot.task.dateKind = 'none'` for the "parent moved on" shortcut. Dated subtasks fall through to `isCurrentTaskCompletion`. The exact reviewer test is at `:574` (1 → 0 → 1). |
| I1 / brief 3 | Invariant relaxed with no decision recorded | **Partially resolved** | `hasCurrentOccurrenceCompletion` is restored (`service.ts:2140`) and called before the write (`:2288`). `DATA-MODEL.md` and the `DECISIONS.md` "Reopen semantics" entry (`:132`) are added as the brief asked. However, the "superseded" test is only correct while the recurrence is left unchanged (new IMPORTANT N1). |
| I2 / brief 4 | Spec coverage table | **Resolved** | The REPORT table has one row per requirement for §5.2, §5.4 and §5.5. The false status is corrected. The E2E work is explicitly deferred to T19b (issue #41). Note: the §5.4/§5.7 row will need revisiting after N1. |
| M1 / brief 7 | Sort-key advisory lock | **Resolved** | The lock is dropped, and the comment now says ties break by `id` (`service.ts:1856-1858`). |
| M2 / brief 5 | Duplicate fires stale reminders | **Resolved** | `onlyFutureAfter: now` (`service.ts:2055`). The `docs/api.md` sentence is added, with a test at `:1272`. |
| M3 / brief 6 | Which subtasks duplicate copies | **Resolved** | All non-deleted subtasks are copied as `open` with checklist items unchecked. Code comment, `docs/api.md` and REPORT agree, and there is a completed-subtask test. |
| M4 / brief 8 | Reopen isolation probe | **Resolved** | `isolation.integration.test.ts`: the probe sends the correct version and asserts Alice's status, version and completion count are unchanged. |

## New findings (changes since `d106fca`)

### BLOCKING

None.

### IMPORTANT

**N1. After reopen, editing the recurrence leaves the task impossible to complete (`409 already_completed`)**

Where: `apps/server/src/tasks/service.ts:2183-2219` (`hasCurrentOccurrenceCompletion`) and `apps/server/src/tasks/views.ts:577-600` (`isReopenedSeriesEndingCompletion`).

**Cause.** The guard ignores the latest completion only in two cases:
- both the task and the snapshot are non-recurring; or
- the task's current `rrule`, `series_start` and `occurrence_count` equal the snapshot's.

Any recurrence edit after a reopen breaks that equality, because PATCH resets the series. The reopened completion then counts as "current" again for the unchanged occurrence date.

**Reproduced** with a temporary scratch test (now deleted) against a throwaway PostgreSQL:

- **A. Extend an ended series** (a natural flow). Daily `COUNT=1` due 2026-06-01: complete (series ends), reopen, then `PATCH rrule: FREQ=DAILY;COUNT=5`, then complete.
  - Result: **409 `already_completed`**.
  - The Completed view shows the reopened completion again.
- **B. Reopen an ended series and drop the recurrence.** `PATCH rrule: null`, then complete.
  - Result: **409**, and the reopened completion is visible again.
- **C. Reopen a one-off task and make it recurring.** `PATCH rrule: FREQ=DAILY`, then complete.
  - Result: **409**.
  - Here the task is open but its snapshot is non-recurring, so neither exception applies.

In all three cases the user can't complete the task on its current date until they move the due date, and the Completed view is inconsistent with the "reopen drops the entry" contract in `docs/api.md`.

Reopen didn't exist on `main`, so these dead ends are new with this PR. The existing tests miss them because none of them edits the recurrence after a reopen.

**Fix.** Pick one of these:

1. **Without a migration:**
   - In the guard, also ignore the occurrence's latest row when the task is open, that row is the task's latest non-reverted completion/skip, and the snapshot's recurrence identity (`rrule`, `repeatFrom`, `seriesStart`, including null vs non-null) differs from the task's current one. A PATCH that changes recurrence starts a new series, so the old row no longer blocks the new one.
   - Decide with the owner whether the Completed view should keep or hide that row after such an edit, and document the choice in `DECISIONS.md` and `docs/api.md`.
   - Add tests for A, B and C.
2. **With a migration (more robust; also fixes N2):**
   - Record the reopen explicitly, e.g. a nullable `tasks.reopened_completion_id`. Reopen sets it; the next complete, skip or undo clears it.
   - Key both the guard and the view on that column instead of inferring.
   - This needs owner approval under the brief's STOP clause. Document it in the REPORT and `DECISIONS.md`.

### MINOR

**N2. The reopen marker can match without any reopen, hiding history and allowing a duplicate completion of the same occurrence**

Where: `apps/server/src/tasks/views.ts:577-600` and `service.ts:2187-2216`.

**Reproduced.** Daily task with `repeatFrom=due`, due 2026-06-10:

1. Complete it. It advances to 06-11 with count 1.
2. `PATCH { dueDate: '2026-06-10', repeatFrom: 'completion' }`. This restarts the series: `seriesStart = 2026-06-10`, `occurrenceCount = 0`.

Results:
- The 06-10 completion **disappears from the Completed view** (0 items), even though nothing was reopened.
- A second completion of 06-10 returns **200**, which breaks the per-occurrence invariant.
- Afterwards, `hasNewerSameOccurrenceCompletionOrSkip` permanently hides the original completion.

This needs a deliberate edit, so it is unlikely in practice.

**Fix.** Either of these works:
- Option 2 from N1 removes the problem entirely.
- At minimum, add `repeatFrom` to the snapshot comparison in both the guard and the view. Then also document the remaining limitation in the `DECISIONS.md` entry: `rrule` change and change-back with the date set back to the completed occurrence still match.

## What I verified

- **Previous findings and brief:** read `reviews/PR45-r1-claude.md` and the fix brief, then checked each item against the diff (table above).
- **New changes:** reviewed `git diff d106fca..HEAD`, which covers:
  - `service.ts` (new guard, duplicate lock and `onlyFutureAfter`);
  - `views.ts` (`isNewerThanTc`, `hasNewerSameOccurrenceCompletionOrSkip`, `isReopenedSeriesEndingCompletion`, dated-subtask restriction);
  - `isolation.integration.test.ts`, the new integration tests, `DATA-MODEL.md`, `DECISIONS.md`, `docs/api.md` and the REPORT.
- **Scratch reproductions:** I wrote one temporary untracked Vitest file using the PR's harness and ran only that file against a throwaway private-socket PostgreSQL.
  - Scenarios A, B and C each returned 409 `already_completed`.
  - Scenario D (N2) showed the history entry hidden and the second completion returning 200.
  - The file and the database were deleted afterwards. `git status` shows only the pre-existing untracked `.review-evidence.md`.
- **Not run, per policy:** the full suite, `nix flake check`, smoke and e2e. `.review-evidence.md` reports the quality check passing at `ade9c1b`.

VERDICT: CHANGES_REQUESTED
