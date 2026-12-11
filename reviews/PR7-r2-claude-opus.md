# Review round 2 of PR #7 by Claude Opus 5.5

## Summary

Fix round 1 resolves every round-1 finding and every item in the fix brief. The changes are limited to `nix/tests/nixos-login.nix`, the session race test and the P0-T4 REPORT. No app or module code changed in this round. I rebuilt the VM check twice and ran the full pnpm test suite against a throwaway PostgreSQL. Both pass. The new journal-evidence assertions fire on real traffic: `token_entries=2 callback_entries=2 group_denials=1`. I found no regressions. One optional minor item is below.

## Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| Brief 1 / GPT IMPORTANT / Claude minor 2 | Journal scan misses encoded secrets; can pass on lifecycle messages alone | **Resolved** | `nix/tests/nixos-login.nix:440-516`. Both journals are now scanned for the literal secrets, `base64(client_id:secret)`, its URL-encoded variant, `quote(secret, safe="")`, and the API key in literal, base64 and URL-encoded form. Before scanning, the check requires at least one Pocket ID `HTTP request completed … method=POST … path=/api/oidc/token` entry. It also requires at least one BrinkeTask `request` JSON record with `path=/auth/callback`. In the VM log, Pocket ID's `logfmt` lines carry exactly `method=POST path=/api/oidc/token status=200` (twice), and the app logger in `apps/server/src/app.ts:36-43` emits `msg:"request"` with `path`. So the pre-conditions match real lines, not hypothetical ones. |
| Brief 2 / GPT minor | Cookie values printed in assertion messages | **Resolved** | `summarize_set_cookies` and `summarize_cookie_jar` (`:146-157`) report only names and attribute names. `assert_host_cookie`, bob's checks and the logout checks no longer interpolate headers, jars or values. I grepped the remaining assertion messages: none prints `Set-Cookie`, the jar or a cookie value. |
| Brief 3 / Claude minor 1 | bob's 403 checked only by status | **Resolved** | `:469-478` asserts that `login denied: the user is not in the allowed group` appears exactly once, both as a parsed JSON `msg` and as a raw count. The text matches `apps/server/src/auth/routes.ts:209` verbatim. Both VM runs report `group_denials=1`. |
| Brief 4 / Claude minor 3 | Consent interaction was optional | **Resolved** | `:304` `assert next_location.startswith("/interaction?")` is now unconditional, and the consent block is de-indented. |
| Brief 5 / Claude minor 4 | Race test busy-poll and leaked promises | **Resolved** | `auth.integration.test.ts:598` uses `setTimeout(resolve, 10)`. `:618-636` wraps `sql.begin` in `try/catch` and runs `await Promise.allSettled([first, second])` before rethrowing. `allSettled` accepts the possibly `undefined` entries. The rollback releases the row lock first, so started calls settle. |
| Brief 6 / Claude minor 5 | REPORT stale on push status and CI time | **Resolved** | REPORT line 3 now reads "pushed as PR #7". The CI time (3m26s, run 48776898659) is recorded. A "Fix round 1" section lists the changes, the commands and the commit subjects, with no hashes. |

## New findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **The one-time access token response is still printed on failure** (`nix/tests/nixos-login.nix:278`).
   - **Problem:** `assert status == 201 and isinstance(token_resp, dict), (status, token_resp)` would put a Pocket ID one-time login token into the CI log if the call returned 201 with an unexpected shape. The token is short-lived (16 min) and the VM is ephemeral, so the risk is negligible. It is the one remaining credential-bearing assertion message, and it is outside the brief's cookie scope.
   - **Fix (optional):** Report `status` and `sorted(token_resp.keys())` when it is a dict, otherwise `type(token_resp).__name__`.

## What I verified

| Command | Result |
| --- | --- |
| `git diff 85dac5a HEAD` (full read) plus cross-check with `apps/server/src/app.ts` and `apps/server/src/auth/routes.ts` | Only the test file, the race test and the REPORT changed. The log message and request-log shape match the assertions. |
| `nix build --no-link .#checks.x86_64-linux.nixos-login -L --rebuild` run 1 | Exit 0; script finished in 21.27 s. alice `/api/v1/me=200`, bob `callback=403 /api/v1/me=401`, logout `204` then `401`, `journals ok: token_entries=2 callback_entries=2 group_denials=1 0 secret occurrences`. |
| Same command, run 2 (consecutive) | Exit 0; script finished in 20.79 s; same output. |
| VM log grep for `path=/api/oidc/token` | Two `method=POST … status=200` Pocket ID entries. The pre-condition matches real token requests. |
| `nix flake check -L` | `all checks passed!` (outputs cached after the rebuilds). |
| `pnpm install --frozen-lockfile`; `pnpm -r test` with `BRINKETASK_TEST_DATABASE_URL` pointing at a throwaway PostgreSQL 18.7 (`initdb` in a temp dir, port 55441 on 127.0.0.1, stopped and removed afterwards; Podman test pod not touched) | core 16/16, web 5/5, server 199/199 (14 files), exit 0. |
| `vitest run src/auth/auth.integration.test.ts -t "two eligible requests race"` ×5 | 5/5 passed. |
| `pnpm typecheck` | Exit 0. |
| `eslint` and `prettier --check` on the changed TS file and the REPORT | Clean. |
| Full `pnpm lint` | Exits 1, but all 179 errors are in `spikes/recurrence` and `spikes/webpush`. This PR does not touch those files, and the flake `quality` check passes. |
| `git diff --check origin/main...HEAD` | Clean. |
| Grep of added lines for home paths, emails and non-loopback IPs | Only `127.0.0.1` in the REPORT. |
| `git status` | Clean; nothing modified. |
| `gh pr checks 7` | `nix flake check` is still **pending** on the new head, so the fix round is not yet confirmed in CI. The previous head passed (per REPORT). |

VERDICT: APPROVE
