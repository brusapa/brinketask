# Review round 3 of PR #15 by GPT-6

## New findings

No BLOCKING, IMPORTANT, or MINOR findings in `918f434..ca38ec0`.

## Previous findings and fix brief

| Finding or brief item | Status | Evidence |
| --- | --- | --- |
| Round 2 IMPORTANT and sole fix-brief item — `already_handled` exclusivity | Resolved | Both `docs/CONVENTIONS.md:22` and `tasks/D-T1-agent-context.REPORT.md:76` now say that replaying a used token returns `200 already_handled`, including after expiry. This matches the handler, which checks `usedAt` before expiry at `apps/server/src/push/action-tokens.ts:195`. The wording also accommodates the handled-job and snooze outcomes at lines 231 and 282. |
| Round 1 IMPORTANT — separate replay contracts | Resolved | `docs/CONVENTIONS.md:21–22` gives each credential its own rule. A repeated OIDC callback fails with `400`. Replaying a used notification action token returns `200 already_handled`. |
| Round 1 IMPORTANT — scope authorization by ownership | Resolved | `docs/CONVENTIONS.md:34` and its checklist at line 102 distinguish list membership from authenticated-user ownership for subscription reads and revocations. |
| Round 1 IMPORTANT — push revocation and recurrence cutoff | Resolved | `docs/CONVENTIONS.md:90` requires testing that each provider response (`404` and `410`) prevents a subsequent send. Line 54 requires iteration to stop at the inclusive civil `UNTIL` cutoff even when the final period has no match. |
| Round 1 IMPORTANT — self-matching hygiene scan | Resolved | `tasks/D-T1-agent-context.md:29` uses bracketed slashes. The expression returned zero matches across all added lines in `origin/main...HEAD`, including the newly tracked review. |
| Round 1 MINOR — OIDC group denial | Resolved | `docs/CONVENTIONS.md:38` states that denial consumes login state and creates no user, Inbox, membership, or session. |
| Round 1 MINOR — flake check count | Resolved | `tasks/D-T1-agent-context.REPORT.md:64` lists the seven check attributes declared at `flake.nix:29–35`, including both VM checks. |

## Verification

I reviewed the single commit since the round 2 baseline, `ca38ec0`. It changes one sentence in the conventions and one in the task report, and records the round 2 review. I checked the revised wording against the action-token handler and confirmed the other round 1 fixes were unchanged.

`git diff --check origin/main...HEAD` and `git diff --check` passed. The working tree was clean. No `.review-evidence.md` was present. Verification used source inspection and targeted Git and text checks.

VERDICT: APPROVE