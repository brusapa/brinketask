# Review of PR #32 by GPT-6

## Summary

The purge uses the correct strict 720-hour cutoff, and the router-enumerated audit covers all 43 concrete routes. The main correctness issue is that `batchSize` limits selected parent rows while PostgreSQL can delete an unbounded number of dependent rows in the same transaction. The restore test also exposes a conflict between the task brief and the existing API contract.

## BLOCKING

None.

## IMPORTANT

1. **A single purge candidate can exceed the transaction budget.** At `apps/server/src/maintenance/trash-purge.ts:327`, deleting one tag cascades to every matching `task_tags` row. I reproduced this on PostgreSQL 18 with `LIMIT 1`: one tag deletion removed 10,000 associations in the same transaction. Task deletion at `apps/server/src/maintenance/trash-purge.ts:197` has the same issue for completion and reminder history. A heavily used tag or long-lived recurring task can therefore create a large write transaction even at the smallest batch setting. Drain high-fan-out dependents in bounded batches under an eligible, locked parent, then delete the parent once drained. Add a test with one parent and more dependents than the batch budget.

2. **The isolation audit can miss unauthorized writes that preserve row counts.** At `apps/server/src/isolation.integration.test.ts:1282`, the before/after snapshot counts folders, lists, tags, checklist items, and reminders. For example, a handler could change the foreign tag’s name and then return the expected 404. Both the HTTP assertion and the final snapshot would pass. Compare the targeted rows’ mutable fields and versions before and after each denied mutation, including relevant associations. This would support the report’s claim that the owner’s state remained unchanged.

3. **The restore test encodes the opposite of the brief’s stated pre-purge behavior.** At `apps/server/src/maintenance/trash-purge.integration.test.ts:329`, a correctly versioned restore at 29 days and 23 hours must return `409 cannot_restore` for the test to pass. That matches the existing 60-second undo contract in `docs/api.md:99`, while deliverable 1 says restoration within 30 days keeps working. Resolve this contract explicitly. If 30-day restore is intended, update the service, API reference, and test to require success at 29 days and 23 hours. If the short undo window is intentional, amend the brief to distinguish retention from restoration. Keep the post-purge 404 assertion in either case.

## MINOR

1. **The Compose example does not forward the new setting.** `docs/deployment.md:118` documents `BRINKETASK_PURGE_INTERVAL_SECONDS`, but the application environment at `compose.yaml:50` only forwards the adjacent scheduler toggle. Setting the purge interval in the Compose `.env` therefore leaves the container on its default. Add `BRINKETASK_PURGE_INTERVAL_SECONDS: ${BRINKETASK_PURGE_INTERVAL_SECONDS:-900}` to the application service.

## Verification

- `git diff origin/main...HEAD`, `git log --oneline origin/main..HEAD`, and `git diff --check origin/main...HEAD` confirmed the review scope, Conventional Commits, and clean whitespace. No tracked files were changed during review.
- A foreground PostgreSQL 18 `postgres --single` reproduction confirmed that the tag purge query with `LIMIT 1` reduced 10,000 dependent rows to zero in one statement.
- `gh issue view 8` and `gh issue view 12` confirmed the requested follow-ups. I checked the specified assertion redactions, frozen-tree lint exclusions, report correction, nested version checks, explicit-ID retry handling, shared visibility predicate, and concurrency-gate teardown against the diff.
- I traced the strict cutoff, child-before-parent ordering, advisory lock, preservation of live history and revoked subscriptions, scheduler-independent maintenance startup, interval parsing, and shutdown handling. The integration tests cover the exact cutoff, post-purge 404, and contention between two purgers.
- The supplied evidence records a passing Nix `quality` build covering typecheck, lint, unit and PostgreSQL integration tests, and build. The implementation report records a passing local flake check. `gh pr checks 32` showed the GitHub flake check **pending** at review time. I did not rerun the full suite, pod, smoke, or E2E checks.

VERDICT: CHANGES_REQUESTED