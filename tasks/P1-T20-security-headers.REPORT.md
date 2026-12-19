# P1-T20: HTTP security headers — Report

Branch: `p1/security-headers`

## What was built

1. **Global HTTP security headers middleware (`apps/server/src/http/security-headers.ts`, `apps/server/src/app.ts`)**
   - Added a single `securityHeaders()` Hono middleware mounted first in `createApp()` (wrapping logging, CSRF, health, auth, API, `/sw.js`, SPA static assets, `404` responses, and `app.onError` `500` responses).
   - Applies on **every** response:
     - `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'`
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: no-referrer`
     - `Cross-Origin-Opener-Policy: same-origin`
     - `Permissions-Policy: accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), serial=(), usb=()`
     - `X-Frame-Options: DENY`
   - Intentionally omits `Strict-Transport-Security` (TLS terminates at the reverse proxy).
   - Ensures all `/api/*` and `/auth/*` responses (including `401`/`403`/`404`/`500`/`503` error paths and `/api/v1/meta`) default to `Cache-Control: no-store` without regressing existing route-level `Cache-Control: no-store` headers, while preserving `Cache-Control: no-cache` on `/sw.js` and avoiding `no-store` on static SPA assets.

2. **Browser/worker Zod JIT suppression & ESLint guard for strict `script-src 'self'` (`packages/core/src/zod.ts`, `packages/core/package.json`, `packages/core/src/*schemas*.ts`, `packages/core/src/me.ts`, `packages/core/src/meta.ts`, `packages/core/src/smart-lists.ts`, `packages/core/src/time-zone-schema.ts`, `eslint.config.js`)**
   - Running the real Chromium E2E test with `securitypolicyviolation` listeners surfaced three `script-src` (`blockedURI: "eval"`) violations on page load caused by Zod v4's `allowsEval` feature probe (`Function("")`) when constructing `z.object(...)` schemas in the SPA and Service Worker.
   - Added `packages/core/src/zod.ts` which configures `z.config({ jitless: true })` whenever `'window' in globalThis || 'self' in globalThis` (browser pages and Service Workers, leaving Node.js server behavior unchanged), marked `["./src/zod.ts", "./dist/zod.js"]` in `packages/core/package.json` `sideEffects` so Vite/Rolldown never tree-shakes it, and routed `@brinketask/core` schema modules through `./zod.js`.
   - Added an ESLint `no-restricted-imports` rule in `eslint.config.js` blocking direct `zod` and `zod/*` imports across `packages/core/src/**/*.ts` and `apps/web/src/**/*.{ts,tsx}` (exempting only `packages/core/src/zod.ts` and `packages/core/src/zod.test.ts`), verified with negative controls.

3. **Tests**
   - **Unit & app-level tests (`apps/server/src/http/security-headers.test.ts`):** pins the exact complete `Content-Security-Policy` (all 11 directives) and `Permissions-Policy` (all 16 disabled features) against independent test literals (not the production constants), verifies strict parsing with rejection of duplicate directives/features, verifies absence of `Strict-Transport-Security`, and checks exact headers across SPA HTML/fallback/assets, `/sw.js` (`Cache-Control: no-cache`), API `200`/`401`/`403`/`404`, auth `503`, health `200`/`503`, non-API `404`, and unhandled `500` responses (both API and non-API).
   - **Real-Postgres integration tests (`apps/server/src/http/security-headers.integration.test.ts`):** asserts exact security headers (against independent test literals) and `Cache-Control: no-store` across live OIDC flows (`503` IdP down HTML, `400` bad state HTML, `403` group-denied HTML, `302` login/callback redirects, `204` logout) and all authenticated user-data API JSON endpoints (`/me`, `/folders`, `/lists`, `/tags`, `/views/*`, `/search`, `/push/config`, `/push/subscriptions`, `/notifications/report`), plus `400`, `404`, SPA, and `/sw.js`.
   - **Core unit tests (`packages/core/src/zod.test.ts`):** verifies `jitless: true` when `self` is present and default `jitless: false` in plain Node.js.
   - **Playwright E2E spec (`dev/testenv/e2e/security-headers.spec.ts`):** uses the isolated `ClockHarness` (throwaway PostgreSQL 18 + `FakeIdp` + `FakePushServer` + built SPA) in full headless Chromium (`channel: 'chromium'`) to assert:
     - Exact complete `Content-Security-Policy`, `Permissions-Policy`, companion headers, and absence of HSTS on every app-origin response (`/` SPA, `/sw.js`, `/api/v1/me`, `/api/v1/does-not-exist`, `/auth/*`), labeling assertions with method + pathname only (never query parameters such as OIDC `code`/`state`).
     - Initialization-time Service Worker CDP diagnostics (`Target.setAutoAttach` with `waitForDebuggerOnStart: true` on `service_worker` targets) capturing worker `securitypolicyviolation` events, CDP `Audits.issueAdded` (`ContentSecurityPolicyIssue`), `Log.entryAdded`, `Runtime.consoleAPICalled`, `Runtime.exceptionThrown`, and `ServiceWorker.workerErrorReported` from before `/sw.js` evaluates through push handling.
     - Zero page or Service Worker CSP violations, zero console/log/page/worker errors, and zero Permissions-Policy/CSP warnings across landing, denied OIDC login (`403` auth error page), allowed OIDC login, all main views (Inbox, Today, Tomorrow, Next 7 Days, Completed, colored custom list), Task detail + CalendarField picker, Search Radix `<Dialog>`, Service Worker registration (`/sw.js` activated), Settings, encrypted RFC 8291 test push (`Attempted 1, accepted 1, failed 0, gone 0.`), real Service Worker push handling (delivering the captured push payload via CDP `ServiceWorker.deliverPushMessage` and asserting the resulting `Notification` title, body, and tag), Notification Report, and Sign out.
     - Negative controls: (a) injecting an inline `<script>` element in Chromium is blocked by CSP and resolves directly from the matching `script-src*` `securitypolicyviolation` event (no fixed sleep race); (b) invoking `new Function(...)` on the Service Worker's event loop throws `EvalError` and is captured as a `script-src*` CSP violation by the worker diagnostic harness.
   - **NixOS VM test (`nix/tests/nixos.nix`):** asserts exact complete `Content-Security-Policy`, `Permissions-Policy`, companion headers, `Cache-Control`, and absence of app-set `Strict-Transport-Security` through the HTTPS nginx reverse proxy on `/`, `/sw.js`, `/api/v1/meta`, and `/api/v1/unknown`.

4. **Documentation (`docs/deployment.md`, `docs/api.md`)**
   - Documented in `docs/deployment.md` §3 the exact headers BrinkeTask sends, why `style-src 'unsafe-inline'` (Radix runtime scrollbar `<style>` injection), `connect-src 'self'` (Web Push), and `form-action 'self'` are configured as they are, what the reverse proxy must add (`Strict-Transport-Security`, with Caddy, standalone nginx, and NixOS nginx examples), and what the proxy must not override or strip (`Content-Security-Policy`, other security headers, `Cache-Control` on `/api/*`/`/auth/*`/`/sw.js`, and request `Origin`).
   - Added a concise summary bullet under `docs/api.md` Common Conventions.

## Key decisions and evidence

- **Why `style-src` includes `'unsafe-inline'`:** `@radix-ui/react-dialog` (used by `apps/web/src/components/ui/dialog.tsx` and `sheet.tsx` for Search, Organization dialogs, Complete-subtasks prompt, and mobile drawer) pulls in `react-remove-scroll` -> `react-remove-scroll-bar@2.3.9` -> `react-style-singleton@2.2.3`. Whenever any modal dialog opens, `RemoveScrollBar` measures runtime scrollbar dimensions (`getGapWidth()`) and injects a `<style type="text/css">` element into `document.head` with dynamic pixel rules (`padding-right: <gap>px !important`, `margin-right: <gap>px !important`, `--removed-body-scroll-bar-size: <gap>px`). Because those values vary at runtime by browser/OS/zoom, they cannot be statically hashed, and per-request nonces are ruled out because they break static SPA caching. Standalone server-rendered `/auth/*` error pages (`apps/server/src/auth/pages.ts`) only contain a static `<style>` block (with zero `<script>` tags) and are **not** a reason for `'unsafe-inline'` — if Radix's runtime style injection is ever replaced, the auth error page stylesheet can be hashed or served as a same-origin CSS file.
- **Why `script-src` is strictly `'self'`:** `apps/web/dist/index.html` loads only external `/assets/*.js` module scripts, `/sw.js` is a standalone same-origin script, `apps/server/src/auth/pages.ts` contains no scripts, `packages/core/src/zod.ts` disables Zod's `Function("")` JIT probe in browser/worker runtimes so zero `eval` CSP violations occur, and `eslint.config.js` forbids direct `zod` imports in `packages/core/src/**` and `apps/web/src/**`.
- **Why `connect-src 'self'` works with Web Push:** Browser push endpoints (`https://fcm.googleapis.com/...`, Mozilla autopush, etc.) are contacted exclusively by the server (`apps/server/src/push/web-push-provider.ts` under `outbound-policy.ts`). In the browser, `PushManager.subscribe()` is performed by the user agent outside page CSP, and the SPA (`apps/web/src/push.ts`) and Service Worker (`apps/web/src/sw/logic.ts`) only issue `fetch()` requests to same-origin `/api/v1/*` endpoints.
- **Why `form-action 'self'` requires no external OIDC origin:** Sign-in (`apps/web/src/App.tsx`) and auth-error retry (`apps/server/src/auth/pages.ts`) use `<a href="/auth/login">` GET link navigations; sign-out (`apps/web/src/api.ts`) uses `fetch('/auth/logout', { method: 'POST' })`; and every `<form>` in `apps/web/src/` (`QuickAdd`, `OrganizationNav`, `Detail`, `Preferences`) submits via `fetch('/api/v1/...')`. OIDC Authorization Code + PKCE uses GET 302 redirects only, so no HTML form posts to the OIDC issuer.
- **`Permissions-Policy` verified against Chromium:** Initial E2E testing caught a Chromium console warning (`Unrecognized feature: 'bluetooth'`); removing `bluetooth=()` left all 16 remaining features cleanly accepted with zero warnings.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Middleware & auth invariants:** `securityHeaders()` wraps all routes without altering session resolution scope (`/api/*` only), OIDC `state` validation, or same-origin CSRF enforcement (`requireSameOrigin`); `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on `/auth/*` are preserved both globally and in `createAuthRoutes`.
- [x] **No secrets, raw DB errors, or info leaks:** Headers carry no internal paths, hostnames, or secrets; `app.onError` continues returning only `{ error: 'internal_error' }` on `500`, now with all security headers and `Cache-Control: no-store` on `/api/*`/`/auth/*`; E2E response assertions label with method + pathname only (never query params such as OIDC `code`/`state`).
- [x] **Tests:** Exact complete CSP and `Permissions-Policy` strings pinned against independent literals (including duplicate-directive rejection), absence of HSTS, initialization-time Service Worker CDP diagnostics + `ServiceWorker.deliverPushMessage` notification verification, and event-driven negative controls (page inline script + worker `Function` eval) verified without sleep-ordered flakes; dual-runtime (`Node 24` + `Node 26`) verified for `@brinketask/core`.
- [x] **Docs & repo hygiene:** `docs/deployment.md` and `docs/api.md` updated in the same branch; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-scheme links; `research/`, `spikes/`, and `pnpm-lock.yaml` untouched.

## Commits

- `fix(core): enable Zod jitless mode in browser and worker runtimes`
- `feat(server): add HTTP security headers middleware`
- `test: add security headers unit, integration, NixOS, and Playwright CSP tests`
- `docs: document HTTP security headers and reverse-proxy HSTS guidance`
- `docs: add P1-T20 security headers report`
- `chore(lint): restrict direct zod imports in core and web`
- `docs: clarify style-src unsafe-inline rationale without citing static auth pages`
- `test: pin complete CSP and Permissions-Policy literals in server and NixOS tests`
- `test(e2e): observe service worker CSP from init and deliver push payload via CDP`
- `docs: update P1-T20 report with r1 fixes and expanded spec coverage table`

## Verification

All checks ran inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, throwaway private-socket PostgreSQL), plus Node `v26.12.1` for `@brinketask/core` and full `nix flake check`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm exec tsc -p dev/testenv/e2e` | Pass |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors, 0 warnings, all files formatted; ESLint `no-restricted-imports` negative controls verified for `packages/core/src/` and `apps/web/src/`) |
| `pnpm build` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm --filter @brinketask/core test` (Node `v24.22.3`) | Pass — 16 test files, **598 passed** |
| `node node_modules/vitest/vitest.mjs run --root packages/core` (Node `v26.12.1`) | Pass — 16 test files, **598 passed** |
| `pnpm --filter @brinketask/web test` | Pass — 14 test files, **271 passed** |
| `pnpm --filter @brinketask/server test` (throwaway PostgreSQL) | Pass — 30 test files, **428 passed** (`security-headers.test.ts`: 8/8; `security-headers.integration.test.ts`: 2/2) |
| `pnpm exec playwright test --config dev/testenv/e2e/playwright.config.ts dev/testenv/e2e/security-headers.spec.ts dev/testenv/e2e/midnight-clock.spec.ts` | Pass — **3 passed** (page + init-time SW CDP diagnostics, real `ServiceWorker.deliverPushMessage` notification, zero CSP/console/worker errors, page inline-script and worker eval negative controls verified) |
| `nix fmt -- --fail-on-change` | Pass (11 Nix files checked, 0 changed) |
| `nix flake check --no-write-lock-file -L` | Pass — **all 26 checks passed** (`brinketask`, `quality`, `format`, `shellcheck`, `actionlint`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |

## Spec coverage

### Task deliverables (`tasks/P1-T20-security-headers.md`)

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| Single middleware sets baseline security headers on every response (SPA, API, auth pages, `/sw.js`, errors, 404s, 500s) | `apps/server/src/http/security-headers.ts` (`securityHeaders`), wired first in `apps/server/src/app.ts` | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `nix/tests/nixos.nix` | done |
| CSP `default-src 'self'`; `script-src 'self'` (no `unsafe-inline`/`unsafe-eval`/nonces; zero eval violations; direct `zod` imports blocked in core/web) | `apps/server/src/http/security-headers.ts` (`CONTENT_SECURITY_POLICY`), `packages/core/src/zod.ts` (`jitless: true` in browser/worker), `eslint.config.js` (`no-restricted-imports`) | `apps/server/src/http/security-headers.test.ts`, `packages/core/src/zod.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` (page inline-script + SW eval negative controls), `pnpm lint` | done |
| CSP `style-src 'self' 'unsafe-inline'` justified with concrete evidence (Radix runtime scrollbar `<style>` injection) | `apps/server/src/http/security-headers.ts`, `docs/deployment.md` §3, report Key decisions | `apps/server/src/http/security-headers.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` (Radix Dialog, CalendarField, colored list, auth 403 error page) | done |
| CSP `img-src 'self' data:`, `connect-src 'self'`, `worker-src 'self'`, `manifest-src 'self'`, `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'self'`, `object-src 'none'` | `apps/server/src/http/security-headers.ts` (`CONTENT_SECURITY_POLICY`) | `apps/server/src/http/security-headers.test.ts` (exact literal + strict duplicate-directive check), `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| Confirm and document that Web Push endpoints are contacted by the server, not the browser | `apps/server/src/http/security-headers.ts` comments, `docs/deployment.md` §3, report Key decisions | `dev/testenv/e2e/security-headers.spec.ts` (SW registration, server-side push to `FakePushServer`, and real SW `deliverPushMessage` notification under `connect-src 'self'`) | done |
| `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy` (all 16 unused features disabled), `X-Frame-Options: DENY` | `apps/server/src/http/security-headers.ts` (`SECURITY_HEADERS`, `PERMISSIONS_POLICY`) | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| No HSTS (`Strict-Transport-Security`) emitted by the app; documented for reverse proxy | Omitted in `apps/server/src/http/security-headers.ts`; documented in `docs/deployment.md` §3 (Caddy, nginx, NixOS examples) | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| API JSON & auth responses send `Cache-Control: no-store` without regressing `/sw.js` `no-cache` or static assets | `apps/server/src/http/security-headers.ts` (`isNoStorePath`), existing route middlewares in `app.ts`, `auth/routes.ts`, `org/routes.ts`, `tasks/routes.ts`, `push/routes.ts` | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `apps/server/src/app.test.ts`, `nix/tests/nixos.nix` | done |
| E2E check for zero CSP violations and console errors across login, main views, SW registration, and real SW push handling | `dev/testenv/e2e/security-headers.spec.ts` (document listener + initialization-time SW CDP diagnostics + `ServiceWorker.deliverPushMessage` + notification assertion) | `dev/testenv/e2e/security-headers.spec.ts` (full headless Chromium Playwright run) | done |
| `docs/deployment.md` §3 documents what the app sends, what the proxy must add (HSTS), and what it must not override | `docs/deployment.md` §3 (plus summary in `docs/api.md`) | Reviewed against `apps/server/src/http/security-headers.ts` and `nix/tests/nixos.nix` | done |

### Referenced `SPEC-MVP.md` §4 (Authentication and authorization)

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| OIDC-only auth (Authorization Code + PKCE, discovery, validation of `state`, `nonce`, `iss`, `aud`, signature, expiry; scopes `openid profile email groups`) | `apps/server/src/auth/oidc.ts`, `apps/server/src/auth/routes.ts` (unchanged; `/auth/*` responses now carry baseline security headers) | `apps/server/src/auth/auth.integration.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `nix/tests/nixos-login.nix` | done (unchanged) |
| Group admission (`BRINKETASK_OIDC_ALLOWED_GROUP`, default `brinketask`): non-members get `403`, no account created, revalidated on every login | `apps/server/src/auth/routes.ts`, `apps/server/src/auth/oidc.ts`, `apps/server/src/auth/pages.ts` (unchanged; `403` page carries security headers + `no-store`) | `apps/server/src/auth/auth.integration.test.ts`, `apps/server/src/auth/pages.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos-login.nix` | done (unchanged) |
| Identity keyed by `(issuer, sub)`; email/name informational and refreshed on every login | `apps/server/src/auth/users.ts`, `apps/server/src/db/schema.ts` (unchanged) | `apps/server/src/auth/auth.integration.test.ts` | done (unchanged) |
| First valid login creates the user and their Inbox list | `apps/server/src/auth/users.ts` (`upsertUserOnLogin`, unchanged) | `apps/server/src/auth/auth.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` | done (unchanged) |
| `state` bound to initiating browser via transient `__Host-` cookie, single-use, 10 min TTL; `redirect_to` restricted to relative local paths | `apps/server/src/auth/login-states.ts`, `apps/server/src/auth/cookies.ts`, `apps/server/src/auth/redirect.ts`, `apps/server/src/auth/routes.ts` (unchanged) | `apps/server/src/auth/auth.integration.test.ts`, `apps/server/src/auth/cookies.test.ts`, `apps/server/src/auth/redirect.test.ts`, `nix/tests/nixos.nix` | done (unchanged) |
| Stateful session in Postgres; `__Host-` cookie (`HttpOnly; Secure; SameSite=Lax`), rotated on login, 30-day sliding + 30-day absolute cap; logout deletes local session (no RP-initiated logout in MVP) | `apps/server/src/auth/sessions.ts`, `apps/server/src/auth/expiry.ts`, `apps/server/src/auth/cookies.ts`, `apps/server/src/auth/routes.ts` (unchanged) | `apps/server/src/auth/auth.integration.test.ts`, `apps/server/src/auth/expiry.test.ts`, `apps/server/src/auth/cookies.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `nix/tests/nixos-login.nix` | done (unchanged) |
| CSRF protection: every mutating request requires `Origin` equal to `BRINKETASK_PUBLIC_URL` | `apps/server/src/http/origin.ts` (`requireSameOrigin`), `apps/server/src/app.ts` (unchanged; `403` responses carry security headers + `no-store`) | `apps/server/src/app.test.ts`, `apps/server/src/http/security-headers.test.ts`, `nix/tests/nixos.nix` | done (unchanged) |
| Trusted proxy handling: `BRINKETASK_TRUST_PROXY` IPs/CIDRs for `X-Forwarded-*`; ignored when empty | `apps/server/src/http/client-ip.ts` (`parseTrustedProxies`, `createClientIpResolver`), `apps/server/src/config.ts`, `apps/server/src/main.ts` (unchanged) | `apps/server/src/http/client-ip.test.ts`, `apps/server/src/config.test.ts`, `nix/tests/nixos-login.nix` | done (unchanged) |
| Cross-list isolation: all queries filter by list owner/member; foreign resources return `404` (never `403`) | `apps/server/src/org/service.ts`, `apps/server/src/tasks/service.ts`, `apps/server/src/tasks/views.ts`, `apps/server/src/tasks/search.ts`, `apps/server/src/push/subscriptions.ts`, `apps/server/src/push/action-tokens.ts` (unchanged) | `apps/server/src/isolation.integration.test.ts`, `apps/server/src/tasks/tasks.integration.test.ts`, `apps/server/src/org/org.integration.test.ts` | done (unchanged) |
| Extensible auth middleware design for future `Authorization: Bearer <PAT>` (not implemented in MVP) | `apps/server/src/auth/middleware.ts` (`sessionMiddleware` mounted on `/api/*` only, unchanged) | `apps/server/src/auth/auth.integration.test.ts` (cookie resolution; PAT out of MVP) | deferred (out of MVP per SPEC §2 & §4) |

### Referenced `SPEC-MVP.md` §6 (Deployment)

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| Configuration exclusively through environment variables (and `*_FILE` for secrets) | `apps/server/src/config.ts`, `apps/server/src/secret-variables.json` (unchanged) | `apps/server/src/config.test.ts`, `nix/tests/module-eval.nix`, `nix/tests/nixos.nix` | done (unchanged) |
| Plain HTTP listener behind TLS-terminating reverse proxy (no app-emitted HSTS; proxy HSTS documented) | `apps/server/src/main.ts`, `apps/server/src/http/security-headers.ts`, `docs/deployment.md` §3 | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| Automatic migrations on startup under PostgreSQL advisory lock, configurable via `BRINKETASK_MIGRATE` | `apps/server/src/db/migrate.ts` (`runMigrations` with `pg_advisory_lock`), `apps/server/src/main.ts`, `apps/server/src/config.ts` (unchanged) | `apps/server/src/db/db.integration.test.ts` (concurrent startup locking & migrations), `apps/server/src/config.test.ts`, `nix/tests/nixos.nix` | done (unchanged) |
| `/healthz` checks DB + scheduler (`503` if pending notification > 120 s overdue and unprocessed; 15 s poll); `/livez` process alive only | `apps/server/src/app.ts`, `apps/server/src/db/client.ts`, `apps/server/src/scheduler/health.ts`, `apps/server/src/scheduler/scheduler.ts` (unchanged; responses carry security headers) | `apps/server/src/app.test.ts`, `apps/server/src/http/security-headers.test.ts`, `apps/server/src/scheduler/scheduler-push.integration.test.ts`, `apps/server/src/healthcheck.test.ts`, `nix/tests/nixos.nix` | done (unchanged) |
| JSON logs to stdout | `apps/server/src/logger.ts` (`createLogger`), `apps/server/src/app.ts` (unchanged) | `apps/server/src/app.test.ts`, `nix/tests/nixos.nix` | done (unchanged) |
| Nix-built OCI image (Docker/Podman) + example `compose.yaml` with Postgres | `nix/image.nix`, `compose.yaml`, `docs/deployment.md` §5 (unchanged) | `flake.nix` (`packages.image`), `nix flake check` | done (unchanged) |
| Nix flake outputs: `packages.brinketask`, `nixosModules.default` (`services.brinketask` hardened systemd service, `EnvironmentFile`, `database.createLocally`), `checks` with `nixosTest` on `nixos-26.11`, `devShells.default` | `flake.nix`, `nix/package.nix`, `nix/module.nix`, `nix/tests/nixos.nix` (extended with exact security header assertions), `nix/tests/module-eval.nix` | `nix flake check` (`brinketask`, `quality`, `format`, `shellcheck`, `actionlint`, `module-eval`, `nixos`, `nixos-login`) | done |
