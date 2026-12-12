# Review round 2 of PR #25 by GPT-6

Both previous IMPORTANT findings are resolved. I found one MINOR gap in the new time-zone regression test.

## New findings

**MINOR — The fallback test cannot distinguish preserving the pinned instant from reinterpreting the wall time as UTC.** At `apps/server/src/tasks/views.integration.test.ts:1155`, both interpretations put the fixtures on the same civil day and in the same order. The profile-zone check likewise uses an instant when UTC and the configured profile zone agree on the date. Use a pinned fixture whose stored instant and reinterpreted wall time fall on different profile dates, and set the profile-fallback clock near midnight so UTC and the configured zone have different dates. Assert the exact buckets in each case.

## Previous findings and fix brief

| Previous finding / brief item | Status | Evidence |
| --- | --- | --- |
| GPT IMPORTANT 1 / item 1 — terminal skip and historical recurrence | Resolved | `apps/server/src/tasks/views.ts:602` suppresses fallback rows for matching non-reverted `completed` and `skipped` events. The projection at line 537 reads the rule from the completion snapshot. The API regression at `apps/server/src/tasks/views.integration.test.ts:998` covers both an empty history after a terminal skip and an earlier genuine completion retaining `isRecurring: true` after the rule is cleared. |
| GPT IMPORTANT 2 / item 2 — cursor timestamp bounds | Resolved | `apps/server/src/tasks/views.ts:92` checks canonical microsecond UTC representation and inclusive year bounds before the SQL cast. Route tests at `apps/server/src/tasks/views.integration.test.ts:1113` assert `400 invalid_cursor` for year zero and a leap second, and successful responses at both valid endpoints. |
| GPT MINOR 1 / item 3 — explicit `sort` on Completed | Resolved | `docs/api.md:72` documents chronological ordering and ignored `sort` values. `apps/server/src/tasks/views.integration.test.ts:1086` checks the same ordered IDs for omitted, supported, and unknown values. The report records the spec decision. |
| Claude MINOR 4 / item 4 — invalid stored zones | Resolved | `apps/server/src/tasks/views.ts:139` handles classification per row. `apps/server/src/tasks/service.ts:607` handles invalid profile zones and date sorting. The fallback retains `dueAt`, and warnings omit raw zone values and titles. The integration test exercises Today, Tomorrow, Next 7 Days, tag and list reads, and inspects captured warnings. |
| Claude MINOR 1 / item 5 — cross-list manual order | Resolved | `docs/api.md:63` explains sibling-scoped keys and gives the aggregate ordering as `sortKey ASC`, then `id ASC`. |
| Claude MINOR 5 / item 6 — size deviation and verification output | Resolved | `tasks/P1-T7-smart-lists-backend.REPORT.md` records the size overrun and includes output for typecheck, lint, unit tests, PostgreSQL integration tests, and `drizzle-kit check`. I confirmed the reported 1,373 production and migration lines plus 38 documentation lines. |
| Claude MINOR 2 — Completed DTO string refinements | Open, outside the fix brief | `packages/core/src/smart-lists.ts:372` still uses plain strings for the occurrence date, occurrence time, and completion timestamp. |
| Claude MINOR 3 — multi-user scan cost | Open, outside the fix brief | The report’s index map describes the access paths. The suggested follow-up on global completion scans and unbounded overdue candidates is still undocumented. |

## Verification

I reviewed all seven changed files from `becc130`, the last round-one review commit, through `1cc3ed3`. I traced the changed SQL, cursor validation, logger wiring, fallback sorting, and route assertions. `git diff --check` passed for both the round-two delta and the full PR. The orchestrator’s evidence records a passing Nix quality check covering typecheck, lint, unit tests, PostgreSQL integration tests, and build. No tracked files were modified.

VERDICT: APPROVE