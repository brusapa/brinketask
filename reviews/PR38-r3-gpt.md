# Review round 3 of PR #38 by GPT-6

The round-two worker fixture now protects and revokes its session cookie. The separate login spec still has a failure path that leaves an issued session active.

## New findings

**IMPORTANT — `dev/testenv/e2e/login.spec.ts:49`** assigns the cleanup cookie after the callback and header assertions. If the server issues a valid session with an unexpected `SameSite` attribute, for example, the assertion at line 44 fails before assignment. The `finally` block then closes the browser context without revoking the server session. Retrieve the cookie in `finally` when the saved value is missing, before closing the context. Verify with a forced assertion failure immediately after the callback and check that the original cookie receives `401` afterward.

**MINOR — `dev/testenv/e2e/check-artifact-hygiene.mjs:389`** accepts a secret match anywhere in the output directory as proof that the recorder captured the cookie. The generated negative-control spec itself contains both secret literals, so a retained source attachment can satisfy the check even if the scanner misses the recorded calls. Pass the values through the environment, as the positive control does, and require matches in the ZIP’s trace or network records.

## Previous findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| R1 I-1 · Preference restoration and cleanup | Resolved | Cleanup snapshots all seven preferences, restores them using the latest version, and reports accumulated failures after attempting each cleanup step. The new fixture changes preserve that behavior. |
| R1 I-2 · Live notification side effects | Resolved | The live spec checks the send control without activating it. The isolated harness verifies one accepted delivery and checks its payload. |
| R1 I-3 · Date-dependent recurrence Skip | Resolved | The fixed-clock case still checks the exact next date (`2027-02-08`), open status, saved weekdays, and occurrence count. |
| R1 I-4 · One-time login URL in diagnostics | Resolved for the reported path | Navigation errors are sanitized, the login spec disables retained media and traces, and worker login runs outside the recorder. |
| R1 m-1 · SPEC §5.5 audit | Resolved | The report maps trigger types to a database test covering all three storage values, rejection of an unsupported value, and time-only scheduling. |
| R1 m-2 · Civil-day arithmetic | Resolved | The helper adds days with `Temporal.PlainDate`. |
| R2 I-1 and fix brief · Live capture and worker logout | Resolved for the worker fixture | Capture defaults and live-spec settings are off. The fixture checks them before acquiring the cookie and revokes it in `finally`. Verification replays the original cookie and requires `401`. The new IMPORTANT finding concerns the separate login spec. |
| R2 brief · Retained forced-failure check | Implemented | The standalone check forces failures, scans output and retained artifacts for both synthetic credentials, and rejects retained traces or media. The negative-control assertion needs the refinement above. |
| R2 brief · Quality checks, report, and commits | Recorded | Three focused commits contain the fixture fix, verification script, and documentation. The report records three ten-test passes and the supplied head-specific evidence records a passing Nix quality build. |

## Verification

Reviewed `89508c2..d0bc7d1`, starting at the round-two review commit. `git diff --check`, shell syntax checking for the E2E runner, and Node syntax checking for the hygiene script passed. CI was pending in the supplied evidence. No tracked files changed during review.

VERDICT: CHANGES_REQUESTED