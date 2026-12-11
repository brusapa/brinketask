# Review of PR #15 by GPT-6

## Summary

The PR is docs-only, both guides meet their line limits, and the repository map points to existing files. The main changes needed are in the conventions future reviewers will enforce. The guide conflates two authentication replay contracts, applies list membership to resources with a different ownership model, and omits concrete safeguards from prior important findings.

## BLOCKING

None.

## IMPORTANT

- `docs/CONVENTIONS.md:21` gives OIDC state and notification action tokens a shared replay instruction. A repeated OIDC callback must fail with `400`. Only a previously used notification action token returns `200 already_handled`, including after expiry. Split the rule and state both outcomes explicitly. The distinction is enforced at `apps/server/src/auth/routes.ts:137` and `apps/server/src/push/action-tokens.ts:194`.
- `docs/CONVENTIONS.md:33` requires `list_members` scoping for every query, and the checklist repeats it at line 99. Push subscriptions belong to a user. Two users can share a list while their subscriptions must remain private. Limit the membership rule to list-owned resources, and specify authenticated user ownership for subscription reads and revocations, as implemented at `apps/server/src/push/subscriptions.ts:165`.
- `docs/CONVENTIONS.md:3` claims coverage of every important finding, but two actionable regressions are missing. `reviews/PR3-r1-gemini-4-neon.md` requires testing that provider `404` and `410` responses revoke the subscription and prevent another send. `reviews/PR2-r1-gpt-6.2-astra.md` requires bounded iteration when an `UNTIL`-limited recurrence produces no candidate. Add rules requiring both provider statuses to be tested through a subsequent send attempt, and requiring recurrence to terminate at the inclusive civil cutoff even when the final period has no match.
- `tasks/D-T1-agent-context.md:29` makes the required hygiene scan match its own newly added command. The report at `tasks/D-T1-agent-context.REPORT.md:65` checks only three of the four changed files. The match is the pattern itself and exposes no private data, but the stated acceptance command fails. Use equivalent bracket expressions for the literal slashes, then run the scan across the full diff and record the result.

## MINOR

- `docs/CONVENTIONS.md:37` says malformed group claims produce zero database writes. The callback has already consumed the browser-bound login state before it reads the claims. Specify the actual invariant: denial consumes the login state and creates no user, Inbox, membership, or session.
- `tasks/D-T1-agent-context.REPORT.md:64` reports 23 flake checks. `flake.nix` exposes seven check attributes for its single supported system, including the two VM checks. List the seven attributes or omit the count. If 23 refers to assertions within a check, identify them separately.

## What I verified

- `git diff origin/main...HEAD` showed four English Markdown files. `git log --format=%s origin/main..HEAD` showed four focused Conventional Commits. `git diff --check origin/main...HEAD` passed, and `git status --porcelain` was empty.
- `wc -l AGENTS.md docs/CONVENTIONS.md` returned 104 lines each. `git ls-files reviews` listed 58 reviews. The conventions contain 54 imperative bullets across all 12 requested categories and end with eight checklist items.
- Targeted path checks found no missing repository paths in either guide or missing files in the subsystem map. I checked command names and behavior against the package scripts, flake, quality check, and test-environment scripts. The report explicitly marks the pod commands as unverified. No separate `.review-evidence.md` was present.
- I ran the brief’s hygiene expression against the added lines and confirmed the single self-match. I checked the disputed conventions against the callback, action-token and subscription implementations, the API and recurrence references, and the cited reviews. No full suite, build, flake check, smoke test, E2E test, or pod command was run during this review.

VERDICT: CHANGES_REQUESTED