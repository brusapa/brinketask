# P0-T3 — OIDC login against Pocket ID (sessions, group admission)

Phase 0, task 3. Branch: `p0/oidc-login` (from `main` after P0-T2 is merged). Critical area (auth): two cross-family
reviewers. Read first: `SPEC-MVP.md` §3, §4, §5.3 (first-login time zone), §6, §7, §8, §9 (Phase 0 exit),
`DATA-MODEL.md` (conventions, "Identity and session", `lists`, `list_members`, integrity rules), `DECISIONS.md`
(login, sessions), `PROCESS.md`, `dev/testenv/README.md`, `docs/deployment.md`.
Everything in English. Never commit secrets, internal IPs, hostnames, usernames or absolute home paths.

## Goal
A real OIDC login against the test Pocket ID works through the SSH tunnel: a member of group `brinketask` lands in the
app logged in; a non-member gets 403 and no account is created. Covered by unit, integration (real Postgres) and e2e
(Playwright against the test environment) tests.

## Deliverables
1. **Schema + migration (Drizzle)** for `users`, `sessions`, `oidc_login_states`, and the minimum needed by "first login
   creates the user and their Inbox": `folders`, `lists`, `list_members`, exactly as in DATA-MODEL.md (UUIDv7 ids,
   conventions, UNIQUE(oidc_issuer, oidc_subject), Inbox uniqueness per user). Only what DATA-MODEL.md defines; no
   extra columns. Index `sessions(expires_at)`.
2. **OIDC relying party** in `apps/server` with a lightweight library (`openid-client` preferred, per DECISIONS.md):
   - Discovery from `BRINKETASK_OIDC_ISSUER` (cached; startup must not fail if the IdP is temporarily down: retry
     lazily on the first login and log it).
   - `GET /auth/login?redirect_to=<local path>`: creates `state`, `nonce`, PKCE (S256) verifier; stores them in
     `oidc_login_states` with `browser_binding_hash` = hash of a random value set in a transient
     `__Host-` cookie (HttpOnly, Secure, SameSite=Lax, Path=/, Max-Age 600); 302 to the authorization endpoint with
     scopes `openid profile email groups`. `redirect_to` accepts only relative local paths (reject `//x`, `/\x`,
     absolute URLs, control chars) → default `/`.
   - `GET /auth/callback`: state must exist, be unexpired (10 min), match the browser binding cookie, and is consumed
     (deleted) exactly once even under concurrent replays. Validates `iss`, `aud`, signature, `exp`, `nonce` via the
     library; handles IdP `error=` responses with a friendly page (no stack traces). Then admission:
     `groups` claim must contain `BRINKETASK_OIDC_ALLOWED_GROUP` (default `brinketask`), read from the ID token or
     userinfo (document which; Pocket ID puts it in both). Not a member → **403** page, nothing written to `users`.
   - Member: in ONE transaction upsert user by (issuer, sub) (email/display name refreshed on every login,
     `last_login_at`), and on first login create the Inbox list + `list_members(owner)`; new users get
     `time_zone = BRINKETASK_DEFAULT_TIME_ZONE` (default `Europe/Madrid`, validated as a region IANA zone at config
     load). Create a session: random token ≥ 256 bits, only its hash stored; cookie `__Host-` name, HttpOnly, Secure,
     SameSite=Lax, Path=/; 30-day sliding `expires_at` capped by `absolute_expires_at` = login + 30 days; any previous
     session cookie on that browser is invalidated (rotation on login). 302 to `redirect_to`.
   - `POST /auth/logout`: deletes the session row, clears the cookie. Mutating requests require
     `Origin == BRINKETASK_PUBLIC_URL` (CSRF middleware applied to every non-GET/HEAD route, including logout).
   - Session middleware: resolves the cookie → user; bumps `last_seen_at`/sliding expiry at most once per N minutes
     (document N); expired or absolute-expired → treated as anonymous. `GET /api/v1/me` returns the profile (id,
     display name, email, time zone, locale) or 401.
   - Periodic purge of expired sessions and expired login states (simple interval in-process; disabled together
     with `BRINKETASK_SCHEDULER=false` only if that is what the scheduler flag already means; otherwise always on).
   - `BRINKETASK_TRUST_PROXY` handling for the client IP stored in `sessions.ip` (only from trusted hops).
   - Config: `BRINKETASK_OIDC_CLIENT_SECRET_FILE` supported; secrets never logged.
3. **Web (`apps/web`)**: minimal: if `/api/v1/me` is 401 show a "Sign in" page (button → `/auth/login`); if logged in
   show the display name and a "Sign out" button. i18n keys, light/dark as already set up. No other UI.
4. **Tests**
   - Unit: `redirect_to` sanitizer table, cookie attributes, session expiry math (sliding vs absolute, fixed clock).
   - Integration (real Postgres, same harness as existing db tests) with a **fake/in-process OIDC provider** (e.g.
     `oidc-provider` or a minimal signed-JWT issuer) covering: happy path creates user + exactly one Inbox + owner
     membership; second login updates email/name and creates no second Inbox; non-member → 403 and 0 users; state
     replay → rejected; state from another browser (binding mismatch) → rejected; expired state → rejected; wrong
     nonce / wrong aud / wrong iss → rejected; logout deletes the session; absolute expiry enforced even with activity;
     Origin missing or different on POST → 403.
   - E2E (Playwright, run locally against `dev/testenv`, not in CI): log in as `alice` and as `bob` through the real
     Pocket ID. Avoid passkeys in automation: obtain a one-time access token via the Pocket ID admin API
     (already used by `seed.sh`), open `/lc/<code>` in the browser context to sign in to Pocket ID, then start the app
     login (accept the consent screen if shown). Asserts: alice sees her name and `/api/v1/me` = 200; bob gets 403 and
     the DB has no user for bob. Script: `dev/testenv/e2e.sh` (runs smoke prerequisites if needed). Playwright
     browsers come from nixpkgs (`playwright-driver.browsers`) in the devShell; do not download browsers at runtime.
5. **Docs**: `docs/deployment.md` (OIDC env vars, Pocket ID client setup: redirect URI, PKCE, group), and
   `dev/testenv/README.md` (how to log in through the tunnel, how to run e2e).
6. **DECISIONS.md**: in the section "Recurrence engine (P0-S1 review, 2026-12-11) — decided by Hermes", mark the
   decisions on repeat-from-completion, day-31 `RSCALE=GREGORIAN;SKIP=BACKWARD`, wall-clock "N days before" reminders
   across DST and region-only time zones, plus the Web Push endpoint policy (https-only + private/loopback block, no
   provider allowlist) wherever it is recorded, as "Approved by Bruno 2026-12-11". Wording change only.
7. **REPORT** `tasks/P0-T3-oidc-login.REPORT.md`: what was done, design choices (library, where groups are read from,
   cookie names, purge interval, session bump interval), commands run with results (unit/integration/e2e logs,
   `nix flake check`), known limitations.

## Acceptance criteria (Hermes will verify each by running them)
- `pnpm -r test` (incl. integration against real Postgres) green; `nix flake check` green in CI (existing nixosTest
  still passes; extend it only if trivial to assert `/auth/login` returns 302 to the configured issuer).
- `dev/testenv/e2e.sh` passes twice in a row: alice logged in (200 on `/api/v1/me`), bob 403, exactly 1 user and 1
  Inbox in the DB after both runs.
- Cookies observed in e2e: session cookie has `__Host-` prefix, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain.
- No internal auth, no dev bypass, no "skip OIDC" flag anywhere (grep).
- `git grep` finds no secrets, IPs, hostnames or absolute home paths.

## Out of scope
RP-initiated logout, PATs/Bearer tokens (keep the middleware extensible only), user settings UI, time zone switch
notice, any task/list API beyond what first login needs.

## Notes for the implementer
- Use the environment variable names already defined in SPEC-MVP.md / docs (`BRINKETASK_OIDC_ISSUER`,
  `BRINKETASK_OIDC_REDIRECT_URI`, `BRINKETASK_OIDC_ALLOWED_GROUP`, `BRINKETASK_PUBLIC_URL`, `BRINKETASK_TRUST_PROXY`,
  `BRINKETASK_DEFAULT_TIME_ZONE`, ...). Add new ones (client id, client secret file) consistently and document them in
  docs/deployment.md and the NixOS module options if the module exposes the others.
- The host has faulty RAM: if Node/Postgres crashes or reports a page checksum error, retry once and say so.
- Docker networking is blocked on this host; use rootless Podman (the test env) only.
- Work only on branch `p0/oidc-login` in your worktree. Small Conventional Commits. Do NOT push or merge.
