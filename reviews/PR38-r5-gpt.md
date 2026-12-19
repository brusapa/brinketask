# Review round 5 of PR #38 by GPT-6

## New finding

**IMPORTANT — `dev/testenv/e2e/helpers.ts:334` skips logout for an already-captured session if the browser context becomes unavailable.** Teardown now awaits `context.cookies(origin)` before attempting to revoke any callback credentials. If the browser disconnects after the callback, that lookup throws and the issued server session remains active. Previously, a saved cookie bypassed the lookup. A targeted reproduction using the current helper, one captured credential, and a rejecting cookie lookup confirmed zero revocation calls. Handle the scoped lookup failure separately, attempt logout for every captured credential, and report any cleanup errors afterward. Add a regression check that forces the lookup to reject and requires replay of the captured value to return `401`.

## Previous findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| R1 I-1 · Preference restoration and fixture cleanup | Resolved | Cleanup snapshots all seven preferences, restores them with the latest version, and collects failures across cleanup steps. |
| R1 I-2 · Live push side effects | Resolved | The live spec checks the send control without activating it. The isolated harness verifies one accepted delivery and its payload. |
| R1 I-3 · Date-dependent recurrence Skip | Resolved | The fixed-clock case checks the exact next date, saved weekdays, open status, and occurrence count. |
| R1 I-4 · One-time login URL in diagnostics | Resolved | Navigation failures are sanitized, worker login runs outside the recorder, and the login spec disables retained traces and media. |
| R1 m-1 · SPEC §5.5 audit | Resolved | The audit maps trigger types to a database test covering all three storage values, rejection of an unsupported value, and time-only scheduling. |
| R1 m-2 · Civil-day arithmetic | Resolved | The helper adds days with `Temporal.PlainDate`. |
| R2 I-1 and brief · Live capture and worker logout | Resolved | The worker checks capture settings before cookie import, revokes its session in teardown, and verifies `401` on replay. |
| R2 brief · Retained forced-failure check | Resolved | The hygiene script scans child output and retained artifacts for both synthetic credentials. |
| R2 brief · Checks, commits, and report | Resolved | The task report records three ten-test passes. Separate commits contain the fixture fix, hygiene check, and documentation. |
| R3 IMPORTANT and brief item 1 · Post-callback assertion failure | Resolved for the reported failure | Both login cases use `runLoginCallbackFlow`. The forced `SameSite` assertion failure exercises its `finally` block and requires `401` on replay. |
| R3 MINOR and brief item 2 · Trace negative control | Resolved | The generated test reads credentials from the environment, and the scanner requires matches inside ZIP `.trace` or `.network` entries. |
| R3 brief · Quality checks, commits, and report | Resolved | The report records typecheck, E2E TypeScript, lint, ShellCheck, whitespace, and hygiene checks. Two test commits and a documentation commit contain the work. |
| R4 IMPORTANT and brief item 1 · Browser-rejected callback cookie | Resolved for the reported failure | The shared flow captures nonempty `Set-Cookie` values before checking status or attributes. The hygiene check establishes that the browser jar is empty for both rejected-cookie variants and requires `401` on replay of each issued value after teardown. |
| R4 MINOR and brief item 2 · Cross-host cookie lookup | Resolved | Teardown queries only `context.cookies(origin)`. The scope check verifies that the application credential is revoked while the foreign credential remains active. |
| R4 MINOR and brief item 3 · Duplicated teardown | Resolved | The live login spec and generated failure cases call the same `runLoginCallbackFlow`. The report records that removing its cleanup made replay return `200` and fail the check. |
| R4 brief · Quality checks, commits, and report | Resolved | The updated task report records the requested checks and both mutation controls. The delta contains two focused test commits and one documentation commit. |

## Verification

Reviewed `4e4d0bd..d9d9540`, using the head recorded in round 4. `git diff --check` and the Node syntax check for the hygiene script passed. The cookie-lookup reproduction ran in the foreground. The supplied head-specific evidence records a passing Nix quality build. The five callback cases and mutation-control results are implementer-reported. No tracked files changed during this review.

VERDICT: CHANGES_REQUESTED