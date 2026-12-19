# Review round 2 of PR #38 by GPT-6

## New finding

**IMPORTANT — `dev/testenv/e2e/helpers.ts:224` exposes a valid session cookie in retained failure traces.** The worker signs in outside the recorder, but each live flow then passes the session cookie to `context.addCookies()` inside a traced context. I reproduced this with the project’s Playwright version and a synthetic cookie. Its value appeared verbatim in `trace.trace`. The worker fixture also finishes without signing out, so someone with a failed test’s trace can reuse the session until it expires. Disable tracing for live flows that import the session cookie and sign out during worker teardown. Verify the fix with a forced failure and scan the retained artifacts for a synthetic cookie value as well as the one-time login URL.

## Round-one findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| I-1 — Preference restoration and cleanup | Resolved | `dev/testenv/e2e/helpers.ts:405` snapshots all seven preferences before mutation. Restoration fetches the latest profile version. Cleanup attempts every tracked deletion and preference restoration, aggregates failures, and accepts a 404 only for a resource explicitly marked for deliberate deletion. |
| I-2 — Live test push | Resolved | The live settings test checks that the send control is visible and enabled without clicking it. `dev/testenv/e2e/midnight-clock.spec.ts:203` requires exactly one accepted delivery and checks the payload in the isolated harness. |
| I-3 — Date-dependent Skip | Resolved | The new task-detail case fixes both clocks, saves the Monday/Wednesday rule, and verifies that Skip advances to `2027-02-08`, leaves the task open, preserves the rule, and increments the occurrence count to one. |
| I-4 — One-time login URL disclosure | Resolved for the reported credential | `dev/testenv/e2e/helpers.ts:114` replaces navigation errors without retaining their cause. The login spec disables trace, screenshot, and video capture. Flow specs redeem the one-time credential in a child process. The session cookie disclosure above occurs after redemption. |
| m-1 — SPEC §5.5 audit | Resolved | The report now maps the trigger-type requirement to `apps/server/src/tasks/tasks.integration.test.ts:2689`. The test exercises all three storage values, rejects an unsupported value, and verifies that only the time reminder gets a job after task-date and profile-zone changes. |
| m-2 — Civil-day arithmetic | Resolved | `dev/testenv/e2e/helpers.ts:491` uses `Temporal.PlainDate.from(isoDate).add({ days })`. |

## Verification

- Reviewed the five fix commits from the last review commit `9a2eaf7` through `263742c`. Diff whitespace, shell syntax, and standalone login-helper syntax checks passed. No tracked files changed.
- The supplied evidence records a passing Nix quality build at the reviewed head. The implementation report records passing Drizzle and format checks and three consecutive ten-test E2E passes. CI was pending in the supplied evidence.

VERDICT: CHANGES_REQUESTED