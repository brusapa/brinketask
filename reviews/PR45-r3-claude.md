# Review round 3 of PR #45 by Claude Opus 5.5

## Summary

**Approve.** Fix round 2 replaces the inferred reopen marker with a durable one, as the arbitration decided. Reopen now appends a `kind = 'reopened'` row to `task_completions`, and that row references the completion it supersedes. One shared predicate defines a "current completion", and the per-occurrence guard, the Completed view, undo eligibility and reopen's own completion lookup all use it. This removes the heuristics behind my round-2 N1/N2 and GPT's blocking findings B1/B2: those paths no longer depend on recurrence fields the user can edit.

The duplicate fixes (tag-lock check, authorizing the source before idempotency) and the documentation items are also in place. I found no blocking or important regressions, only three minor points.

## Status of previous findings and brief items

| # | Item | Status | Evidence |
|---|---|---|---|
| Brief: design decision | Durable `reopened` marker, migration, shared predicate | **Resolved** | See the four rows below. |
| ↳ Migration | New constraint values | **Resolved** | `0009_task_completions_reopened.sql` replaces `task_completions_kind_check` (adds `'reopened'`). It also replaces `task_completions_reverts_check`: `reverts_id` must be NOT NULL for `reverted` and `reopened` rows, and NULL otherwise. `schema.ts:362-369` matches. |
| ↳ One reversal per completion | Uniqueness | **Resolved** | The existing partial unique index `task_completions_reverts_id_key` now also stops a completion from being both reverted and reopened. |
| ↳ Migration tests and counts | Upgrade path | **Resolved** | `db.integration.test.ts` adds a 0008 → 0009 upgrade test with negative cases. `nix/tests/nixos.nix:219` now expects 10 migrations and asserts the new constraint. The journal `when` values increase monotonically. |
| ↳ Shared predicate | "Current completion" in one place | **Resolved** | `completions.ts` (`isCurrentCompletionSql`) is used by the guard (`service.ts:2280-2296`), both branches of the Completed view (`views.ts:556`, `:604`), undo (`service.ts:3174-3189`) and reopen's lookup (`service.ts:1751-1773`). |
| ↳ Marker row contents | Fields of the `reopened` row | **Resolved** | `service.ts:1798-1809`: occurrence copied from the superseded row, `completed_at` = now, `completed_by` = caller, `snapshot = { taskVersion }`. It is skipped for cascade-completed subtasks, which have no row of their own; this is documented. |
| ↳ Undo after reopen | Returns 409 | **Resolved** | Undo now returns `409 cannot_undo` once the completion is no longer current. The version check also blocks it independently. |
| ↳ Docs | DATA-MODEL, API, DECISIONS | **Resolved** | `DATA-MODEL.md` (task_completions section), `docs/api.md` (complete, reopen, undo, Completed view) and `DECISIONS.md` (old entry struck through and marked superseded) are all updated. |
| Claude r2 N1 (A/B/C) | Recurrence edit after reopen → permanent 409 | **Resolved** | The guard only checks the predicate now. Test `reopen-duplicate.integration.test.ts:573` covers all three cases: extend COUNT, drop the rule, make a one-off recurring. Each one re-completes with 200, and the Completed view's IDs are asserted exactly. |
| Claude r2 N2 | Marker matched without any reopen | **Resolved** | Same test, cases D1 (repeatFrom flip plus backdate) and D2 (rule round-trip plus backdate). History stays visible and a second completion returns `409 already_completed`. |
| GPT r2 B1 | Recurrence edits block a reopened task | **Resolved** | Same as N1. |
| GPT r2 B2 | Completed view resurrects superseded completions | **Resolved** | The view's heuristic CASE block is removed; superseded rows are filtered by marker identity. The undated-subtask route (reopen, then the parent advances without re-completion) is tested at `:817`, and earlier genuine occurrences stay visible. |
| GPT r2 I1 / brief I1 | Reopen overwrote a restarted counter | **Resolved** | `stillInEndedSeries` (`service.ts:1778-1792`) requires the same `rrule` and `repeatFrom` and `task.occurrenceCount > snapshot.occurrenceCount`. A recurrence PATCH resets the count to 0, so restore is skipped. Test `:894` covers the new series keeping its full COUNT=3, plus a title-edit control that does restore. |
| GPT r2 I2 / brief I2 | Duplicate drops a concurrently added tag | **Resolved** | Tags are read joined with active/owner status. An active owner-scoped tag missing from the locked set makes the transaction retry (up to 4 times, then `409 version_conflict`), which keeps the `tags → tasks` lock order. Test `:1900` uses a deterministic `afterTagLock` hook (a pattern also used in `scheduler.ts` and `org/service.ts`) for a title+tag PATCH on both the parent and a subtask. |
| GPT r2 I3 / brief I3 | Client ID resolved before authorizing the source | **Resolved** | `resolveExistingDuplicate` (`service.ts:1862-1926`) authorizes source write access, and the parent's visibility, first, in a repeatable-read snapshot. It runs both before the write and in the `tasks_pkey` 23505 recovery. Tests (`:1963` and `isolation.integration.test.ts:1007`) cover: foreign source + own ID → 404; missing source → 404; retry after source deletion → 404; viewer → 403. |
| GPT r2 I4 / brief I4 | Spec coverage table | **Resolved** | The REPORT has one row per requirement for SPEC §5.2, §5.4 and §5.5, prototype items 4, 5 and 6, and the deliverables. Statuses are honest: the UI and E2E work is marked deferred to T17, T18 or T19b (issue #41). |
| GPT r2 M1 / brief M1 | Placement with existing sort-key ties | **Resolved** | The weaker guarantee is documented in `docs/api.md`, in the task brief and in a code comment (`service.ts:2037-2039`), with a test at `:2042`. |
| Brief: tests against the new marker | Coverage | **Resolved** | See the rows above. The reopen test at `:203` also asserts that the durable row is appended. |

## New findings (changes since `bbc7a3a`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **`toCompletionDto` still narrows `kind` to the old three values.**
   - Where: `apps/server/src/tasks/service.ts:169`, which casts with `row.kind as 'completed' | 'skipped' | 'reverted'`.
   - Problem: the core schema (`task-schemas.ts:505`) now includes `'reopened'`. No current endpoint returns a `reopened` row through this function, but the stale cast would hide a type mismatch if one ever did.
   - Fix: cast to `CompletionDto['kind']`, or drop the cast.

2. **The test comment for the 23505 recovery path describes a case it doesn't exercise.**
   - Where: `reopen-duplicate.integration.test.ts`, test "authorizes active source write access…", step 4.
   - Problem: the comment says "delete source between tag lock and insert -> must still return 404". The test actually covers recovery with an active source (200, `created: false`) and then a viewer probe. Recovery after the source is deleted is implemented but not tested, and the comment has a leftover "Even better: …" remark.
   - Fix: either add the case (call `duplicateTask` with `skipPreWriteRetryLookup: true` after soft-deleting `aliceTask2` and expect 404), or correct the comment.

3. **Reopen's completion lookup has no defined behaviour if two current rows share `completed_at`.**
   - Where: `service.ts:1751-1773`.
   - Problem: the lookup orders by `completed_at DESC, taskVersion DESC, id DESC`. It is correct today, because one transaction never inserts two completion rows for the same task.
   - Fix: none required. A one-line comment stating that assumption would help future readers.

## What I verified

- **Previous findings and brief:** read `reviews/PR45-r2-claude.md`, `reviews/PR45-r2-gpt.md` and the round-2 fix brief, then checked each item against `git diff bbc7a3a..HEAD`. `bbc7a3a` is the last `reviews/` commit; the diff covers the five fix commits.
- **New code reviewed line by line:**
  - Migration 0009, `schema.ts` and `completions.ts`.
  - In `service.ts`: `reopenTask`, `resolveExistingDuplicate`, the `duplicateTask` tag check and retry, `hasCurrentOccurrenceCompletion` and `undoTaskCompletion`.
  - The `views.ts` Completed view.
  - The core schema enum, `nixos.nix`, and the docs and REPORT.
- **Other readers of `task_completions`:**
  - `trash-purge.ts` drains leaf-first on any `reverts_id` reference, so it is compatible with `reopened` rows.
  - No web code switches on `kind`.
  - I checked every other path that sets a task back to `open` (recurring advance, subtask shift, undo) and found none that should need a marker.
- **PATCH recurrence semantics (`service.ts:1259-1345`):** a rule or `repeatFrom` change, or dropping the date or rule, resets `occurrence_count` to 0. A plain due-date move keeps it. Together these confirm that the `stillInEndedSeries` heuristic is sound.
- **Hygiene:** `git diff --check bbc7a3a..HEAD` is clean. No absolute paths, `file://` links or private IPs appear in the diff.
- **Not run, per the verification policy:** the full suite, `nix flake check`, the pod, smoke and E2E. Dependencies are not installed in this checkout, and no suspicion needed a targeted run. `.review-evidence.md` records a passing Nix `quality` check on this head (core 597, web 271, server 437 including the DB integration tests). CI on the new head was still pending there.

VERDICT: APPROVE
