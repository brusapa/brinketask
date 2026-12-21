# Review of PR #52 by GPT-6

## Summary

The counts match the corresponding endpoints for accessible lists, owned tags, and smart views. Today includes overdue tasks, Next 7 Days uses the profile-zone civil day, and recurring tasks contribute only their current open occurrence. Completed is omitted as the brief requires. The endpoint uses one read-only repeatable-read transaction with at most six data queries, independent of the number of lists, tags, or tasks.

## Findings by severity

**BLOCKING:** None.

**IMPORTANT:** None.

**MINOR — `apps/server/src/tasks/counts.integration.test.ts:619`.** The invalid-zone test captures warnings from `/counts` and all comparison endpoints in the same log buffer. A view can therefore satisfy the warning assertion even if `/counts` stops emitting it. Issue the `/counts` request alone, assert its warnings immediately, then run the existing parity comparison. Apply the same ordering to the invalid-profile-zone case.

## Verification

- `git diff origin/main...HEAD` and `git diff --numstat origin/main...HEAD` confirmed 339 changed lines excluding tests, with no migration, database schema, dependency, or UI changes. The shared schema, typed web client, English API documentation, and report coverage table are present.
- Compared the count predicates with the list, tag, and smart-view implementations. List and Inbox counts include open top-level tasks. Tag and dated counts include eligible subtasks. Membership, tag ownership, and soft-deletion filters scope the results. A targeted `rg` check of the migrations confirmed that the composite foreign key keeps each subtask in its parent’s list.
- Inspected the fixed-clock parity tests for every returned key, including empty lists and tags, unauthenticated requests, two-user isolation, deleted rows, DST transitions, pinned tasks, and invalid stored zones.
- `git diff --check origin/main...HEAD` and `git diff --check` passed. `git log --format=%s origin/main..HEAD` confirmed all six commits use Conventional Commits.
- The supplied orchestrator evidence records a passing Nix quality check covering typecheck, lint, unit and PostgreSQL integration tests, and build. The implementation report records five passing counts integration tests and four passing isolation tests. I did not rerun the full suite.

VERDICT: APPROVE