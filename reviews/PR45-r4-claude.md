# Review round 4 of PR #45 by Claude Opus 5.5

## Summary

Round 3 fixes (commits `4aa7c2a`, `6c515e5`, `aa6ecf1` since the last reviews commit `266051b`) address all five arbitration items. The reopen lookup now compares `completed_at` inside PostgreSQL against the locked `tasks` row, and the undo window uses a microsecond-precision instant read from the database. New tests cover both the microsecond reopen/undo path and recovery from `23505 tasks_pkey` when the source task is deleted. I found no regressions and no new blocking or important problems.

## Status of previous findings and brief items

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | IMPORTANT (GPT r3): reopen compared `completed_at` through a millisecond-truncated JS `Date` | **Resolved** | `apps/server/src/tasks/service.ts:1764-1768` adds `innerJoin(tasks, eq(tasks.id, taskCompletions.taskId))` and `eq(taskCompletions.completedAt, tasks.completedAt)`, so no JS `Date` parameter is bound. The `tasks` row is already locked `FOR UPDATE` by `lockMemberTask` in the same transaction, so the joined value is the same value the code checked. `orderBy`/`isCurrentCompletionSql` interpolate Drizzle column objects, which render qualified, so the new join does not create ambiguous `id`/`completed_at` references (and the new test exercises this path). |
| 1 (audit) | Other timestamp comparisons that go through a JS `Date` | **Resolved** | `undoTaskCompletion` (`service.ts:3189`, `:3205`) now reads `to_char(... AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` and passes it to `Temporal.Instant.from`, the same pattern `views.ts:549/586` and `search.ts:185` use. `completions.ts` contains no timestamp comparisons. A grep of `completedAt` comparisons in `tasks/*.ts` found no remaining `eq/lt/gt` against a bound JS `Date`. |
| 1 (test) | Integration test with microsecond fixture | **Resolved** | `reopen-duplicate.integration.test.ts:344-449` stamps both rows with `.123456`, then asserts: the Completed view shows `.123456Z`; the `reopened` marker has the right `reverts_id`, occurrence and snapshot; Completed is empty after reopen; re-completing the same occurrence returns 200; and the undo boundary is inclusive at exactly +60 s and rejects +60 s + 1 µs. The report also cites a negative control showing the test fails with the old JS `Date` comparison. |
| 2 | MINOR (GPT r3): brief said reopen "appends nothing" | **Resolved** | `tasks/P1-T19a-reopen-duplicate-backend.md:19-22` now describes the `kind = 'reopened'` reversal row and the exception for cascade-completed subtasks, which matches `DECISIONS.md` "Reopen semantics". |
| 3 | MINOR (Claude m-1): `toCompletionDto` cast listed only three kinds | **Resolved** | `service.ts:169` now uses `row.kind as CompletionDto['kind']`. |
| 4 | MINOR (Claude m-2): misleading step-4 comment; deleted-source recovery case missing | **Resolved** | The comments at test lines ~2107/2119 are corrected. The new test hook `beforeUniqueViolationRecovery` (`service.ts:1864-1868`, called at `:2262-2264` after the transaction rolls back and before `resolveExistingDuplicate`) lets case 4b soft-delete the source deterministically and assert `404 not_found` plus `recoveryHookRan`. Case 4c covers an already-deleted source with `skipPreWriteRetryLookup`. The hook is optional, test-only and inert in production, the same pattern as `skipPreWriteRetryLookup`. |
| 5 | MINOR (Claude m-3): comment stating the "one completion row per task per transaction" assumption | **Resolved** | `service.ts:1751`. |
| — | Report coverage and counts updated | **Resolved** | REPORT §6 added, commit list extended, and the verification table refreshed. The new file counts (core 16, web 15, server 31) match `git ls-files` exactly; the round-2 row was stale. `reopen-duplicate.integration.test.ts` has 19 top-level `it(` cases, as the report states. |

## New findings (changes since `266051b`)

### BLOCKING
None.

### IMPORTANT
None.

### MINOR
None that require a change. Two observations, no action needed:
- Undo restores `completedAt` values from snapshot ISO strings (`service.ts:3258`, `:3312`) through `instantToDbTimestamp`, which has millisecond precision. This is not a regression: the app only ever writes millisecond timestamps (`nowTs` comes from a JS-epoch instant), so microsecond values only appear in hand-made fixtures or manual database edits.
- GitHub CI (`nix flake check` and the OCI image job) was still **pending** on head `aa6ecf1` when I checked. The orchestrator's evidence records a local `quality` pass. CI must go green before merging, per `AGENTS.md`.

## What I verified

- Read the full diff `266051b..HEAD`: `service.ts`, `reopen-duplicate.integration.test.ts`, the brief and the REPORT.
- Read `completions.ts` to confirm the shared predicate interpolates qualified column objects and is safe under the new join.
- Checked the reopen lock sequence, so the joined `tasks.completed_at` is the locked row's value.
- Checked undo-window precision and the boundary semantics (inclusive at 60 s) against the new assertions.
- Grepped every `completedAt` comparison in `apps/server/src/tasks/*.ts` and every `to_char` timestamp formatter for consistency.
- Confirmed the brief text matches `DECISIONS.md` "Reopen semantics".
- Confirmed the REPORT file counts with `git ls-files` and the test count with a grep.
- Checked `.review-evidence.md` (local `quality` pass, `git diff --check` clean) and `gh pr checks 45` (CI still pending; head matches `aa6ecf1`).
- Following the verification policy, I did not re-run the suite or the database integration tests. `node_modules`/`pnpm` are not present in this checkout, and nothing I found needed a targeted reproduction.

VERDICT: APPROVE
