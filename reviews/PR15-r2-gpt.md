# Review round 2 of PR #15 by GPT-6

## New finding

**IMPORTANT** — `docs/CONVENTIONS.md:22` says `200 already_handled` is returned *only* for a previously used notification action token. An unused token can also produce that response. After successfully consuming it, the handler checks whether the locked job was already handled and returns `already_handled` without applying the action again (`apps/server/src/push/action-tokens.ts:220–231`). The snooze path can return the same result at line 281. Replace the exclusive claim with “Replaying a previously used token returns `200 already_handled`, including after expiry.” Apply the same correction at `tasks/D-T1-agent-context.REPORT.md:76`.

## Previous findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| 1. Separate replay contracts | Partially resolved | `docs/CONVENTIONS.md:21–22` correctly distinguishes an OIDC callback replay (`400`) from a used action-token replay (`200 already_handled`, even after expiry). The new exclusivity claim still needs the correction above. |
| 2. Scope authorization by ownership | Resolved | The rule at `docs/CONVENTIONS.md:34` and checklist at line 102 distinguish list membership from subscription ownership. Subscription reads and revocations filter on the authenticated user at `apps/server/src/push/subscriptions.ts:165` and line 187. |
| 3. Cover push revocation and bounded recurrence | Resolved | `docs/CONVENTIONS.md:90` requires a subsequent send attempt for each of `404` and `410`, matching the integration test at `apps/server/src/scheduler/scheduler-push.integration.test.ts:963`. The rule at `docs/CONVENTIONS.md:54` covers an empty final period. `packages/core/src/recurrence.ts:419` passes `UNTIL` into iteration and line 481 handles exhaustion. |
| 4. Correct the hygiene scan | Resolved | `tasks/D-T1-agent-context.md:29` uses bracketed slashes. I ran the expression against `git diff origin/main...HEAD` and found zero matches across all five files, consistent with `tasks/D-T1-agent-context.REPORT.md:65`. |
| 5. Clarify OIDC group denial | Resolved | `docs/CONVENTIONS.md:38` states that denial consumes login state and creates no user, Inbox, membership, or session. The callback consumes state at `apps/server/src/auth/routes.ts:135` and checks group authorization at line 201 before provisioning. |
| 6. Correct the flake check count | Resolved | `tasks/D-T1-agent-context.REPORT.md:64` lists the seven check attributes declared at `flake.nix:29–35`, including both VM checks. |

## Verification

I reviewed all seven commits from `ea24b06` through `918f434`. The round changed three Markdown files, with six focused fix commits and a report commit. The requested “Fix round 1” section is present. The guides measure 104 and 107 lines, and the conventions contain the reported 57 rules. `git diff --check origin/main...HEAD` passed and the working tree was clean. No `.review-evidence.md` was present. Verification used source inspection and targeted Git and text checks only.

VERDICT: CHANGES_REQUESTED