# Review of PR #7 by Claude Opus 5.5

## Summary

The PR adds `checks.<system>.nixos-login`, a single-node NixOS VM test that runs the unmodified nixpkgs `services.pocket-id` together with `services.brinketask`. It drives a real OIDC authorization-code + PKCE login with no browser. It also ships the issue #6 follow-ups: IPv6 zone handling in `client-ip.ts`, a deterministic session-race test, and the doc fixes.

I checked the brief's acceptance criteria one by one. All are met. CI on the PR head is still pending, so the "passes in GitHub Actions" point is not confirmed yet.

What the VM test exercises:
- **Real Pocket ID package.** The evaluated node uses `pocket-id` **2.19.3** from the pinned nixpkgs.
- **Secrets through the modules' own options.** Pocket ID gets its keys through `services.pocket-id.credentials`, which become `LoadCredential=` entries. BrinkeTask is configured only through module options; its `settings` hold no secrets, and the client secret comes from `environmentFile`.
- **No test-only bypass.** Neither `nix/module.nix` nor any app source changes, apart from the issue #6 `client-ip.ts` fix.

Why the assertions can't pass vacuously:
- **403 for bob.** In `routes.ts`, the callback returns 403 only on the group-membership check. The Pocket ID client is deliberately not group-restricted, so bob's 403 really comes from BrinkeTask's `groups` claim check.
- **Cookies.** The session cookie is checked for the `__Host-` prefix, HttpOnly, Secure, SameSite=Lax, `Path=/` and no `Domain`.
- **Database state.** User, Inbox, owner-membership and session counts are checked with SQL.
- **Logout.** It checks both directions: logout without `Origin` is rejected with 403 and keeps the session; with the correct `Origin` it returns 204, deletes the row, and the old cookie then gets 401, including a replay of the raw token.
- **Journals.** The check fails if a journal is empty and treats any secret occurrence as an error.

The issue #6 changes are correct:
- **`normalizeAddress`.** It now rejects anything `isIP` rejects before stripping a zone. Malformed zoned hops end the `X-Forwarded-For` walk.
- **Race test.** It is deterministic in practice. Both requests read the stale row (plain `SELECT` is not blocked by `FOR UPDATE`), and both `UPDATE`s queue behind the held row lock. PostgreSQL's tuple-lock queue then makes the first waiter win. The test would fail if the `last_seen_at <= cutoff` predicate were removed, because two bumps would be written.

## Findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **bob's 403 is checked only by status code** (`nix/tests/nixos-login.nix:342`).
   - **Problem:** Today the callback returns 403 only from the group check. A future middleware or CSRF change that also returns 403 on `/auth/callback` would let this assertion pass for the wrong reason.
   - **Fix:** In `cmd_check_journals` (or a new step), assert that the `brinketask.service` journal contains `login denied: the user is not in the allowed group` exactly once, or assert a marker of the forbidden error page in the 403 body.

2. **The journal secret scan only looks for the plaintext secret** (`nix/tests/nixos-login.nix:386-399`).
   - **Problem:** The client secret goes over the wire as `client_secret_basic`, i.e. base64 of `client_id:secret`, or URL-encoded in a form body. If a debug log ever printed the `Authorization` header or the token request body, the current `journal.count(secret)` would not catch it.
   - **Fix:** Also count `base64(f"{CLIENT_ID}:{secret}")` and `urllib.parse.quote(secret)` for the client secret.

3. **The consent interaction is optional in the flow driver** (`nix/tests/nixos-login.nix:279`).
   - **Problem:** The client is seeded with `skipConsent: False`, and the REPORT documents the `/interaction` → consent → `/authorize?interaction=` sequence as verified against v2.19.3. The `if next_location.startswith("/interaction?")` branch lets the test silently accept a different flow. That weakens its value as a pin of the production IdP's behaviour.
   - **Fix:** Assert `next_location.startswith("/interaction?")` unconditionally and drop the `if`.

4. **Race test: unbounded busy-poll, and leaked promises on timeout** (`apps/server/src/auth/auth.integration.test.ts:575-600`, `618-629`).
   - **Busy-poll:** `waitForBlockedUpdates` loops on `setImmediate` and sends hundreds of catalog queries per second for up to 5 s.
   - **Leaked promises:** if it throws inside `sql.begin`, `first`/`second` are left un-awaited, which can surface as noise from a later test.
   - **Fix:**
     - Poll on a short fixed interval (about 10 ms). This is a readiness poll, not sleep-based ordering, so the brief still allows it.
     - Wrap the wait in `try/catch`, and on failure `await Promise.allSettled([first, second])` before rethrowing.

5. **The REPORT is stale on push status** (`tasks/P0-T4-nixos-pocket-id-test.REPORT.md:3`).
   - **Problem:** It says "Branch `p0/nixos-pocket-id` (not pushed)", but the branch is pushed and open as PR #7. It also does not record a CI run time for the new check, which the brief asks for ("Report its wall-clock time" in CI context).
   - **Fix:** Update the line, and add the CI time for `nixos-login` once the run finishes.

## What I verified

| Command | Result |
| --- | --- |
| `git diff origin/main...HEAD` (full read) and code paths in `apps/server/src/auth/routes.ts`, `apps/server/src/auth/sessions.ts`, `apps/server/src/http/client-ip.ts` | The only 403 in the callback is the group check. `nix/module.nix` and app auth code are unchanged. |
| `nix eval --raw .#checks.x86_64-linux.nixos-login.nodes.machine.services.pocket-id.package.version` | `2.19.3` |
| `nix eval --json …services.brinketask.settings` | Only issuer, client id, allowed group and log level; no secrets |
| `nix eval --json …systemd.services.pocket-id.serviceConfig.LoadCredential` | `ENCRYPTION_KEY_FILE` and `STATIC_API_KEY_FILE` from `/run/secrets/*` |
| Pocket ID 2.19.3 `src` from nixpkgs: grep `ALLOW_INSECURE_CALLBACK_URLS`, one-time-access-token, secret prefix | The setting exists (its default is `true`, so the test's explicit `false` is meaningful). The endpoints used exist. Prefix logic matches the seed's clean-up. |
| `nix build --no-link .#checks.x86_64-linux.nixos-login -L --rebuild` (run 1) | Passed. Script 22.90 s, wall clock 24.2 s. All subtests passed: alice `/api/v1/me=200`, bob `callback=403`, logout `204` then `401`, `journals ok: 0 secret occurrences`. |
| Same command (run 2, consecutive) | Passed. Script 19.87 s, wall clock 21.1 s. |
| `nix flake check` | `all checks passed!` |
| `pnpm install --frozen-lockfile` then `pnpm -r test` against a throwaway PostgreSQL 18 (`initdb` in a temp dir, port 55437, bound to 127.0.0.1, removed afterwards; Podman test pod not touched) | core 16/16, web 5/5, server 199/199 (14 files), exit 0 |
| `vitest run src/auth/auth.integration.test.ts -t 'two eligible requests race'` ×5 | 5/5 passed |
| `vitest run src/http/client-ip.test.ts` | 17/17 passed |
| `node -e` probe of `net.isIP` on `192.0.2.1%bad:port`, `fe80::1%`, `fe80::1%a%b`, `::ffff:1.2.3.4%eth0` | 0, 0, 0, 6, so the new `normalizeAddress` behaves as the tests expect |
| `git diff --check origin/main...HEAD` | Clean |
| grep of added lines for home paths, non-documentation IPv4 literals and auth-bypass keywords | Nothing found (only loopback and RFC 5737 documentation addresses) |
| P0-T3 REPORT "Fix round 1" | No commit hashes left; the remaining hex strings are an image digest and an upstream revision |
| `gh pr checks 7` | `nix flake check` still pending on the PR head, so not yet confirmed in CI |

VERDICT: APPROVE
