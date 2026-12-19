# Review round 4 of PR #38 by GPT-6

## New findings

**IMPORTANT — `dev/testenv/e2e/helpers.ts:291` can still leave an issued session active when the browser rejects the callback cookie.** The new cleanup handles an unexpected `SameSite` value because the browser still stores that cookie. If the callback instead issues the session with a `Domain` attribute or without `Secure`, the browser rejects the `__Host-` cookie. The login spec then fails its header checks, both cookie-jar lookups return empty, and teardown silently skips logout. Capture the session value from the callback’s `Set-Cookie` header before asserting its attributes or status. Keep it out of diagnostics and use it for teardown. Extend the forced-failure check with a rejected cookie and require replay of the issued value to return `401`.

**MINOR — `dev/testenv/e2e/helpers.ts:294` searches cookies from every host visited during OIDC login.** If the application has no stored cookie, this fallback can select a same-named cookie belonging to another host and send its value to the application’s logout endpoint. Remove the unscoped lookup. The callback value and the application-scoped cookie lookup cover the intended credentials.

**MINOR — `dev/testenv/e2e/check-artifact-hygiene.mjs:740` duplicates the login spec’s teardown in a generated test.** Removing the cleanup call from `login.spec.ts` would leave this check green. Exercise the actual login spec against the stub, or extract its callback assertion and cleanup flow into one function used by both tests. Verify that removing cleanup makes the replay check fail.

## Previous findings and fix brief

| Item | Status | Evidence |
| --- | --- | --- |
| R1 I-1 · Preference restoration and cleanup | Resolved | The fixture snapshots all seven preferences, restores against the latest version, and collects failures across cleanup steps. The round-four delta preserves this code. |
| R1 I-2 · Live push side effects | Resolved | The live spec checks the send control without activating it. The isolated harness checks one accepted delivery and its payload. |
| R1 I-3 · Date-dependent recurrence Skip | Resolved | The fixed-clock case checks the exact next date, saved weekdays, open status, and occurrence count. |
| R1 I-4 · One-time login URL in diagnostics | Resolved | Navigation failures are sanitized, worker login runs outside the recorder, and the login spec disables retained traces and media. |
| R1 m-1 · SPEC §5.5 audit | Resolved | The report maps the requirement to a database test covering all three stored trigger types, rejection of an unsupported type, and time-only scheduling. |
| R1 m-2 · Civil-day arithmetic | Resolved | The helper adds days with `Temporal.PlainDate`. |
| R2 I-1 and brief · Live capture and worker logout | Resolved | Capture is disabled and guarded before cookie import. Worker teardown revokes the cookie and checks that replay returns `401`. |
| R2 brief · Retained forced-failure check | Resolved | The script scans output and retained artifacts for both synthetic credentials. Its negative control now requires a match inside ZIP trace or network records. |
| R2 brief · Checks, report, and commits | Resolved | The prior report records three ten-test passes. Separate commits contain the fixture, verification script, and documentation. |
| R3 IMPORTANT and brief item 1 · Post-callback cleanup | Partially resolved | Both login cases invoke cleanup before closing the context. The forced `SameSite` assertion case checks one logout and a `401` on replay of the original callback value. The rejected-cookie case above remains open. |
| R3 MINOR and brief item 2 · Negative-control evidence | Resolved | The generated spec reads both credentials from the environment. Both required matches are filtered to `.trace` or `.network` entries inside ZIP files, so a source attachment alone cannot pass the check. |
| R3 brief · Quality checks, commits, and report | Resolved | The English task report records passing typecheck, E2E TypeScript, lint, ShellCheck, whitespace, and five hygiene checks. Two test commits and a documentation commit separate the changes. |

## Verification

Reviewed `d0bc7d1..4e4d0bd`, using the round-three reviewed head as the baseline. Traced callback issuance, cookie selection, logout, and replay through the changed code. Node syntax checking for the hygiene script and `git diff --check` passed. The supplied head-specific evidence records a passing Nix quality build. The five-check hygiene run is implementer-reported. No tracked files changed during review.

VERDICT: CHANGES_REQUESTED