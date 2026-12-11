# Review of PR #7 by GPT-6

## Summary

Both VM rebuilds passed against nixpkgs Pocket ID 2.19.3 and the production BrinkeTask module. The test drives a real authorization-code flow with PKCE, reaches BrinkeTask’s group check, verifies the session cookie on the wire, and proves logout invalidates the original token. I found no test-only bypass in the app or module. One security assertion needs strengthening before merge.

## Findings by severity

### IMPORTANT

- `nix/tests/nixos-login.nix:398` — The journal scan misses the form in which the app actually sends its client secret. BrinkeTask uses `ClientSecretBasic` at `apps/server/src/auth/oidc.ts:96`. If either service logged the complete `Authorization` header, the journal would contain recoverable credentials while `journal.count(secret)` would still return zero. Add the Base64 encoding of the fixture’s `client_id:client_secret` to the values checked in both journals. Also require a token-request log entry from Pocket ID and a callback log entry from BrinkeTask before scanning. The current nonempty check can be satisfied by systemd lifecycle messages alone.

### MINOR

- `nix/tests/nixos-login.nix:147` — A cookie assertion failure prints complete `Set-Cookie` headers, including the session token, into the CI log. Other assertions dump the cookie jar. Report the cookie name, match count, and attribute names, and omit cookie values from failure messages.

## What I verified

- `git diff origin/main...HEAD` and the task report show both services use their public module options. PostgreSQL is provisioned by `database.createLocally`, and the services receive credentials through files. The single-VM loopback topology satisfies the app’s issuer policy. I also checked the one-time-token and consent routes in the pinned Pocket ID source.
- `nix build --no-link .#checks.x86_64-linux.nixos-login -L --rebuild` passed twice consecutively in **47.0 s** and **22.9 s** wall-clock. Both runs verified member identity and cookie attributes, one user and one Inbox, and a 403 **at the app callback** for the nonmember after Pocket ID issued a code. User and session counts stayed at one after denial. Logout rejected a missing Origin, accepted the correct Origin, deleted the session row, and returned 401 on replay. Both journal scans passed for the literal fixture values.
- `pnpm install --frozen-lockfile` and `pnpm -r test` passed against a fresh PostgreSQL instance. All **220 tests** passed, including both malformed-zone cases. The focused race test passed **5/5** consecutive runs. It observes both database lock waits before releasing the row and counts actual writes. The temporary database was stopped.
- `nix flake check -L` passed locally with cached check outputs. `gh pr checks 7` still showed the GitHub Actions check pending at review time.
- `git diff --check origin/main...HEAD` passed. The added address literals were limited to loopback and documentation ranges. I found no private credential, home path, or auth bypass in the diff. The earlier report’s commit references, the test-environment README, the deployment instructions, and the new timing report cover the requested documentation changes. The tracked checkout remained clean.

VERDICT: CHANGES_REQUESTED