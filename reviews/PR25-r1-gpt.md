# Review of PR #25 by GPT-6

## Summary

The civil-day classifier, two-day SQL padding, and per-user zone lookup implement the Today, Tomorrow, and Next 7 Days rules. The read paths use repeatable-read snapshots, scope tasks by active list membership, and batch hydration without per-task queries. The Completed keyset predicates match the descending order across both sources and preserve microsecond precision.

I found two correctness issues in Completed. A recurrence edit can make a skipped occurrence appear as completed, and cursor validation accepts a timestamp that PostgreSQL rejects.

## BLOCKING

None.

## IMPORTANT

1. **Clearing recurrence after a terminal skip creates a false completion.** `apps/server/src/tasks/views.ts:527` excludes a fallback task only when it finds a matching `kind = 'completed'` event. Skipping the last occurrence marks the task completed and records a `skipped` event. A subsequent `PATCH` with `rrule: null` makes that task eligible for the one-off fallback. Completed then shows an item for an occurrence the user skipped, contrary to SPEC §5.4. Exclude fallback rows with a matching non-reverted `completed` **or** `skipped` event. Add an API regression that skips the last occurrence, clears the rule, and checks that Completed stays empty. The related projection at `apps/server/src/tasks/views.ts:466` should read recurrence from the completion snapshot so clearing the rule also preserves `isRecurring` on earlier genuine completions.

2. **A malformed cursor can return 500 instead of `400 invalid_cursor`.** `apps/server/src/tasks/views.ts:87` accepts a year-zero timestamp through `Temporal.Instant.from`. The query then passes the original string to PostgreSQL’s `timestamptz` cast, which rejects it. Restrict decoded timestamps to the years the cursor encoder can emit, including a lower bound of `0001`, and add a route test with an otherwise valid cursor asserting the documented status and error code.

## MINOR

1. **Completed silently ignores `sort`.** `apps/server/src/tasks/routes.ts:221` parses only `cursor` and `limit`. The brief asks for optional sorting on every listed endpoint, while SPEC §5.7 explicitly orders Completed by completion date. Keeping chronological pagination is consistent with the spec. Record the exception in the report, document the behavior for an explicit `sort` on Completed, and test it so clients can rely on that decision.

## What I verified

- `git diff origin/main...HEAD`, the task brief, implementation report, and prior review were checked against the endpoint, schema, test, migration, and documentation deliverables. The fixed-clock tests cover DST gaps and overlaps, midnight, pinned conversions in both directions, profile-zone changes, and overdue timed tasks. The integration tests cover independent subtask rows, foreign-tag 404s, cross-user isolation, soft deletes, sort ties, and pagination across inserts.
- A targeted `postgres --single` query using the fallback predicate from `views.ts` returned **one visible item** for a completed task with its rule cleared and a matching terminal `skipped` event. The expected count is zero.
- `node -e "console.log(Temporal.Instant.from('0000-01-01T00:00:00.000000Z').toString())"` succeeded. Casting the same value to `timestamptz` in PostgreSQL 18.7 returned `date/time field value out of range`.
- `git diff --check origin/main...HEAD` passed. `git log --format=%s origin/main..HEAD` showed focused Conventional Commits. The report discloses the diff-size overrun.
- `.review-evidence.md` records passing typecheck, lint, unit tests, PostgreSQL integration tests, build, Nix quality check, and `drizzle-kit check`. Migration `0005` adds the three documented indexes, and the NixOS migration count is six. I used the supplied evidence for those checks and ran only the targeted probes above.

VERDICT: CHANGES_REQUESTED