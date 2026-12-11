# Review of PR #5 by Gemini 4 Neon

## Summary

PR #5 implements OIDC login (Authorization Code + PKCE S256 via `openid-client` v6), PostgreSQL-backed sessions, group-based admission (`403` with zero DB writes for non-members), Drizzle schema/migrations for `users`, `sessions`, `oidc_login_states`, `folders`, `lists`, and `list_members`, global CSRF `Origin` enforcement, trusted-proxy client IP resolution, periodic expiry purging, minimal login/logout web UI, unit/integration/Playwright E2E tests, NixOS VM test coverage, and documentation/decision updates.

The overall architecture, schema fidelity to `DATA-MODEL.md`, atomic single-use state consumption, explicit JWKS signature verification (`enableNonRepudiationChecks`), session rotation/expiry math, and test suite are strong. However, there is **1 blocking security vulnerability** (an open redirect bypass in `sanitizeRedirectTo` via dot-segment normalization) and **2 important findings** (unconditional clearing of the login binding cookie and unvalidated IdP error handling on `/auth/callback`, plus a missing NixOS module guard against leaking `BRINKETASK_OIDC_CLIENT_SECRET` into the Nix store).

---

## Findings

### BLOCKING

1. **Open redirect via dot-segment normalization in `sanitizeRedirectTo`** — `apps/server/src/auth/redirect.ts:15-28`
   - **Problem:** `sanitizeRedirectTo` checks `!value.startsWith('/') || value.startsWith('//')` *before* resolving dot segments with `new URL(value, BASE)`, and then returns `${url.pathname}${url.search}${url.hash}` without re-checking whether the normalized `url.pathname` starts with `//`. Inputs such as `/.//evil.example`, `/..//evil.example`, `/a/..//evil.example`, `/%2e//evil.example`, and `/%2e%2e//evil.example` pass every check and normalize to `url.pathname === '//evil.example'`. After callback completion, `apps/server/src/auth/routes.ts:225` emits `302` with `Location: //evil.example` (protocol-relative open redirect).
   - **Fix:** Validate the normalized pathname after `new URL(value, BASE)` as well, and ensure the returned string is idempotent when re-parsed against `BASE`:
     ```ts
     if (url.origin !== BASE) return DEFAULT_REDIRECT;
     if (!url.pathname.startsWith('/') || url.pathname.startsWith('//')) return DEFAULT_REDIRECT;
     if (url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return DEFAULT_REDIRECT;
     const normalized = `${url.pathname}${url.search}${url.hash}`;
     if (new URL(normalized, BASE).origin !== BASE) return DEFAULT_REDIRECT;
     return normalized;
     ```
     Add regression cases (`/.//evil.example`, `/..//evil.example`, `/a/..//evil.example`, `/%2e//evil.example`, `/%2e%2e//evil.example`) to `apps/server/src/auth/redirect.test.ts`.

### IMPORTANT

2. **Callback unconditionally clears the login binding cookie and trusts `error=` before verifying `loginState`** — `apps/server/src/auth/routes.ts:117-144`
   - **Problem:**
     1. `clearLoginBindingCookie(c)` is called unconditionally at line 118 before `consumeLoginState` validates the callback. Although `consumeLoginState` prevents a foreign request from burning the DB row, browsers still process `Set-Cookie` on cross-site subresource responses (e.g., an embedded image pointing to `/auth/callback`) even when the request did not send the `SameSite=Lax` cookie. Any third-party page can therefore delete a user's in-flight `__Host-brinketask-login` cookie and abort an active login.
     2. `if (idpError !== undefined)` (lines 127-137) runs before `if (!loginState)` (lines 138-144), allowing unauthenticated forged links (`/auth/callback?error=access_denied`) to render the IdP-denied error page without any valid bound `state`.
   - **Fix:** Check `if (!loginState)` immediately after `consumeLoginState` (before handling `error=`, since RFC 6749 §4.1.2.1 requires the IdP to echo `state` on error responses too), and only call `clearLoginBindingCookie(c)` once `loginState` is non-null:
     ```ts
     if (!loginState) {
       logger.info(
         { hasState: state !== undefined, hasBinding: binding !== undefined },
         'login callback with an unknown, expired, used or foreign state',
       );
       return errorPage(c, 400, errorPages.expired);
     }
     clearLoginBindingCookie(c);

     const idpError = c.req.query('error');
     if (idpError !== undefined) { ... }
     ```
     Add integration tests in `apps/server/src/auth/auth.integration.test.ts` asserting that (a) a callback with a missing or mismatched binding cookie does not send `Set-Cookie` for `__Host-brinketask-login`, and (b) `?error=access_denied` without a valid bound state returns the expired/invalid-state error instead of the IdP error page.

3. **NixOS module does not block `BRINKETASK_OIDC_CLIENT_SECRET` in `services.brinketask.settings`** — `nix/module.nix:160-163`
   - **Problem:** `nix/module.nix` explicitly asserts `!(cfg.settings ? DATABASE_URL)` so database credentials cannot accidentally end up in the world-readable Nix store unit file. This PR adds `BRINKETASK_OIDC_CLIENT_SECRET` to `SECRET_VARIABLES` (`apps/server/src/config.ts:12`), but `nix/module.nix` has no matching assertion for `BRINKETASK_OIDC_CLIENT_SECRET`.
   - **Fix:** Extend the assertion in `nix/module.nix` to reject both `DATABASE_URL` and `BRINKETASK_OIDC_CLIENT_SECRET` in `cfg.settings`, add a test case in `nix/tests/module-eval.nix`, and update the `settings` option documentation in `docs/deployment.md:223`.

### MINOR

4. **Defense-in-depth on `allowInsecureRequests` for HTTP issuers and discovered endpoints** — `apps/server/src/auth/oidc.ts:46-58`
   - **Problem:** `OidcProvider.discover()` enables `client.allowInsecureRequests` whenever `issuer.protocol === 'http:'` without re-verifying that `issuer` is a loopback host (relying solely on `loadConfig` in `apps/server/src/config.ts:166-171`). In addition, `allowInsecureRequests` sets `tlsOnly = false` on the `openid-client` `Configuration`, which permits plaintext HTTP for discovered `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, and `jwks_uri` even if a misconfigured local IdP advertised a non-loopback `http://` URL.
   - **Fix:** Share `isSecureOrLoopback` between `config.ts` and `oidc.ts`, enforce it inside `OidcProvider.discover()` before passing `allowInsecureRequests`, and verify after discovery that all advertised endpoint URLs (`authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, `jwks_uri`) satisfy `isSecureOrLoopback`.

5. **Redundant session DB lookup/bump on `/auth/*` routes** — `apps/server/src/app.ts:76`
   - **Problem:** `app.use('/auth/*', resolveSession)` queries `sessions` (and may update `last_seen_at`) on `/auth/login`, `/auth/callback`, and `/auth/logout`, none of which read `c.get('session')`; on `/auth/logout` and `/auth/callback` the session is immediately deleted afterward.
   - **Fix:** Remove `app.use('/auth/*', resolveSession)` so `sessionMiddleware` only runs on `/api/*` (or routes that actually use `c.var.session`).

6. **IPv6 zone identifiers accepted by `net.isIP` but rejected by PostgreSQL `inet`** — `apps/server/src/http/client-ip.ts:37-40,64-75`
   - **Problem:** Node's `net.isIP` returns `6` for link-local IPv6 addresses with a zone suffix (`%<iface>`), which PostgreSQL's `inet` column (`sessions.ip`) rejects with `invalid input syntax for type inet`.
   - **Fix:** Strip any `%...` suffix in `normalizeAddress` (or reject `%` in `parseEntry` and hop validation) and cover it in `apps/server/src/http/client-ip.test.ts`.

7. **Missing journal log assertion in NixOS VM test and unused `safeEqual` helper** — `nix/tests/nixos.nix:173-179`, `apps/server/src/auth/tokens.ts:19-23`
   - **Problem:** `tasks/P0-T3-oidc-login.REPORT.md:146-147` states that the OIDC client secret does not appear in the VM log (`grep -c = 0`), but `nix/tests/nixos.nix` does not assert this in `testScript`. Separately, `safeEqual` in `apps/server/src/auth/tokens.ts:19-23` is unused outside its unit test.
   - **Fix:** Add `machine.fail("journalctl -u brinketask.service | grep -Fq 'nixos-test-client-secret'")` to `nix/tests/nixos.nix`, and remove `safeEqual` (or keep it only when a caller exists).

---

## Compliance Summary

- **Schema & migrations (`DATA-MODEL.md`):** `users`, `sessions`, `oidc_login_states`, `folders`, `lists`, and `list_members` match `DATA-MODEL.md` columns, types, defaults, UUIDv7 PKs, `COLLATE "C"` `sort_key`, `UNIQUE(oidc_issuer, oidc_subject)`, partial unique Inbox index, Inbox-not-in-folder `CHECK`, role/theme/week_start `CHECK`s, `PK(list_id, user_id)`, and `sessions(expires_at)` index with no extra columns.
- **OIDC & sessions (`SPEC-MVP.md` §4):** PKCE S256, `state` + `nonce`, browser-bound `__Host-brinketask-login` cookie (10 min TTL), atomic single-use state deletion (`DELETE ... RETURNING`), `iss`/`aud`/`exp`/`nonce` + explicit JWKS signature validation (`enableNonRepudiationChecks`), group check with `403` and 0 DB writes for non-members, single-transaction user upsert + Inbox creation + `list_members(owner)` + session rotation, 256-bit SHA-256-hashed session token, `__Host-brinketask-session` cookie (`HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`), 30-day sliding/absolute expiry with 5-minute bump throttling, 15-minute purge interval, global `Origin` CSRF check, and `POST /auth/logout` are all implemented and tested (subject to findings #1 and #2 above).
- **Decisions & docs:** `DECISIONS.md` and `spikes/webpush/VERDICT.md` carry the requested Bruno approval markings (wording-only); `docs/deployment.md`, `dev/testenv/README.md`, `README.md`, and `compose.yaml` are updated consistently.
- **E2E report review:** `dev/testenv/e2e.sh`, `dev/testenv/e2e/login.spec.ts`, and `tasks/P0-T3-oidc-login.REPORT.md` show two consecutive passing runs against Pocket ID verifying `alice` login/cookies/`/api/v1/me`/logout, `bob` `403` with no session, and final DB counts (1 user, 1 Inbox owned by `alice`, 0 rows for `bob`).

---

## What I Verified

| Command | Result |
| --- | --- |
| `nix flake check` | Passed (exit 0): all flake outputs (`brinketask`, `image`, `nixosModules.default`, `quality`, `nixos`, `format`, `shellcheck`, `module-eval`, `devShells.default`, `formatter`) evaluated and checked cleanly. |
| `nix build --no-link --rebuild .#checks.x86_64-linux.quality -L` | Passed (exit 0, fresh sandbox run with throwaway PostgreSQL): `pnpm typecheck` passed; `eslint . && prettier --check .` passed; `pnpm -r test` passed (`packages/core` 16/16, `apps/web` 5/5, `apps/server` 136/136 including `db.integration.test.ts` and `auth.integration.test.ts`); `pnpm -r build` passed. |
| `nix build --no-link --rebuild .#checks.x86_64-linux.format .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.module-eval -L` | Passed (exit 0): Nix formatting, shellcheck on `dev/testenv/*.sh`, and all 6 NixOS module evaluation assertions passed. |
| `nix log .#checks.x86_64-linux.nixos` | Verified passing VM test log (all subtests including `/auth/login` 302 redirect, `__Host-brinketask-login` cookie attributes, `/api/v1/me` 401, CSRF `Origin` 403/204, hardening, `environmentFile`, DB 503 health, graceful restart). |
| `node --input-type=module -e "import { sanitizeRedirectTo } from './apps/server/src/auth/redirect.ts'; ..."` | Reproduced open redirect bypass: `/.//evil.example`, `/a/..//evil.example`, `/..//evil.example`, `/%2e//evil.example`, and `/%2e%2e//evil.example` all returned `"//evil.example"`. |
| `node --input-type=module -e "import { normalizeRegionTimeZone } from './packages/core/src/time-zone.ts'; ..."` | Verified regional IANA normalization and fixed-offset/`Etc/GMT±N` rejection. |
| `node -e "import('node:net').then(({isIP}) => console.log(isIP('...')))"` | Confirmed `net.isIP` accepts IPv6 addresses with `%<zone>` suffix (`6`). |
| `git grep` for auth bypasses, secrets, IPs, and absolute home paths | Passed: no auth bypasses or skip-OIDC flags; no secrets or absolute home paths; only loopback and documentation address ranges in tracked files. |
| `git status --short` | Clean working tree (no tracked files modified). |

VERDICT: CHANGES_REQUESTED
