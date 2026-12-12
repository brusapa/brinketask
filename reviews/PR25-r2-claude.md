# Review round 2 of PR #25 by Claude Opus 5.5

## Scope

This round covers the delta since the round-1 review commit `becc130`, which is five commits ending at `1cc3ed3`:

- `4a201cf` fix: completed fallback and cursor bounds
- `c801fe4` fix: per-row time-zone fallback
- `e45fd50` new tests
- `71ed1ae` `docs/api.md`
- `1cc3ed3` report

`origin/main` is an ancestor of `becc130`, so the delta contains only the fix commits.

## Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| GPT IMPORTANT 1 / brief 1 | Completed fallback showed an item after a terminal skip followed by `rrule: null` | ✅ Resolved | See "Completed fallback" below. |
| GPT IMPORTANT 2 / brief 2 | A year-0000 cursor timestamp caused a 500 | ✅ Resolved | See "Cursor timestamp bounds" below. |
| GPT MINOR 1 / brief 3 | Completed silently ignored `sort` | ✅ Resolved | See "Completed ignores `sort`" below. |
| Claude MINOR 4 / brief 4 | One bad stored zone caused a 500 for the whole view | ✅ Resolved | See "Bad stored time zones" below. |
| Claude MINOR 1 / brief 5 | `manual` sort meaning in cross-list views was undocumented | ✅ Resolved | `docs/api.md:63` says that cross-list `manual` compares stored `sortKey` and then `id ASC` as a stable order, not a user-arranged one. It also points clients to `date` or `priority` for a meaningful cross-list order. |
| Claude MINOR 5 / brief 6 | Diff-size overrun not reported; report lacked command output | ✅ Resolved | The report's "Decisions and deviations" section (around line 151) reports 1,411 changed lines with the reasons. The report also lists the new commits. There are no absolute paths, `file://` links or emails in the report or `docs/api.md`. |
| Claude MINOR 2 | Completed item string fields not refined | Not in brief | The orchestrator did not carry this into the fix brief. It is still open and remains non-blocking. |
| Claude MINOR 3 | Global completions index; unbounded overdue pre-filter | Not in brief | The orchestrator did not carry this into the fix brief. It is still open and remains non-blocking. |

### Completed fallback (GPT IMPORTANT 1 / brief 1)

- **Skipped events now exclude fallback rows.** The fallback `NOT EXISTS` in `views.ts` (around line 605) now matches `tc.kind IN ('completed', 'skipped')`, still excluding reverted rows. In the recurring "ended" path (`service.ts` around lines 1999–2027), the `task_completions.completed_at` and `tasks.completed_at` columns are both set from the same `nowTs`. So the terminal skip row always matches.
- **`isRecurring` now comes from the snapshot.** It is read from `tc.snapshot->'task'->>'rrule'` (`views.ts` around line 540). That matches `SnapshotTaskState.rrule` in `snapshot.ts`, which holds the rule as it was before completion. Rows without an object snapshot fall back to the live `t.rrule`.
- **Regression test.** In `views.integration.test.ts`, the test skips the only remaining occurrence and clears the rule, then asserts `{ items: [], nextCursor: null }`. It also completes one occurrence, skips the last one, clears the rule, and checks that a single item with `isRecurring: true` remains.

### Cursor timestamp bounds (GPT IMPORTANT 2 / brief 2)

- **New checks.** `decodeCompletedCursor` (`views.ts` around lines 95–108) now requires the timestamp to be canonical: `instant.toString({ fractionalSecondDigits: 6 }) === t`. It also requires the value to fall within `0001-01-01T00:00:00.000000Z`..`9999-12-31T23:59:59.999999Z`.
- **Year 0 and leap seconds are rejected.** A year-0000 timestamp falls below the lower bound. A `:60` leap second is accepted by Temporal but changes when re-serialized, so the canonical check rejects it. Both ends of the range are valid PostgreSQL `timestamptz` values.
- **Encoder still passes.** The encoder's `to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` output is already in canonical form, so valid cursors still round-trip.
- **Tests.** Year-0000 and leap-second cursors return `400 { error: 'invalid_cursor' }`. Cursors at the upper and lower bounds return 200.

### Completed ignores `sort` (GPT MINOR 1 / brief 3)

- `docs/api.md` states that Completed always orders chronologically and ignores any `sort` parameter.
- The test loops over `sort=date|priority|manual|bogus` and asserts the same chronological IDs every time.
- The report lists this under "Decisions and deviations" (around line 147).

### Bad stored time zones (Claude MINOR 4 / brief 4)

- **User profile zone.** `resolveStoredProfileTimeZone` (`service.ts` around line 607) falls back to `UTC`. It logs only `userId`, the error code and the fallback value.
- **Classification.** `classifyRowSafely` (`views.ts` around line 140) retries a pinned row with `timeZone: 'UTC'` and otherwise skips the row. That retry is correct because pinned classification is driven by `dueAt`, so the zone is only validated.
- **Sorting.** `sortTasksForViewSafely` (`service.ts:628`) handles the `date` sort the same way.
- **Coverage.** All five sorted endpoints and `GET /lists/:id/tasks` go through these helpers.
- **Logging.** Log calls pass `err.code`, never `err.message`. This matters because the message from `validateIanaTimeZone` contains the raw zone. The test asserts that the logs contain no titles and no `Mars/Olympus`.

## New findings in the delta

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **The inner fallback warning bypasses deduplication.** At `apps/server/src/tasks/views.ts:170`, the "skipping task with invalid stored schedule" warning on the UTC-retry path does not check or add to `loggedTaskIds`, unlike the other three warning sites.
   - The practical effect is negligible, because the outer branch has already added the ID.
   - **Fix:** for consistency, either drop the inner log or guard it the same way as the others.

2. **`sortTasksForViewSafely` is defined in `service.ts`.** The helper at `apps/server/src/tasks/service.ts:628` is generic, and `views.ts` imports it from `service.ts`, which is already very large.
   - Its per-item probe, `sortTasksForView([candidate], ...)` at `service.ts:690`, does work correctly. Core's `date` sort computes keys eagerly through `.map(...)`, so validation runs even for a single-element array. The probe only runs on the error path.
   - **Fix (optional, could be a follow-up):** move the helper to a small `tasks/sorting.ts` module next to the view code.

## What I verified

- I read `git diff becc130..HEAD` in full: `routes.ts`, `service.ts`, `views.ts`, `app.ts`, `docs/api.md`, the report and the new integration tests.
- I cross-checked against existing code:
  - `snapshot.ts`, for the `task.rrule` shape;
  - the recurring "ended" skip/complete path in `service.ts`, to confirm the timestamps match;
  - core `sortTasksForView` and `validateIanaTimeZone`, to confirm that `UTC` is accepted and that keys are computed eagerly.
- I ran the views integration test file against a throwaway PostgreSQL on a private socket: **1 file, 7 tests passed.** This includes the new fallback, cursor-bounds, sort-ignored and bad-zone regression tests.
- `git diff --check becc130..HEAD` is clean. The commit subjects follow Conventional Commits.
- As the verification policy requires, I relied on `.review-evidence.md` for the full Nix `quality` check (typecheck, lint, unit + Postgres tests, build). I did not run the full suite, `nix flake check`, smoke or e2e.

VERDICT: APPROVE
