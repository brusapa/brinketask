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

2. **Browser/worker Zod JIT suppression for strict `script-src 'self'` (`packages/core/src/zod.ts`, `packages/core/package.json`, `packages/core/src/*schemas*.ts`, `packages/core/src/me.ts`, `packages/core/src/meta.ts`, `packages/core/src/smart-lists.ts`, `packages/core/src/time-zone-schema.ts`)**
   - Running the real Chromium E2E test with `securitypolicyviolation` listeners surfaced three `script-src` (`blockedURI: "eval"`) violations on page load caused by Zod v4's `allowsEval` feature probe (`Function("")`) when constructing `z.object(...)` schemas in the SPA and Service Worker.
   - Added `packages/core/src/zod.ts` which configures `z.config({ jitless: true })` whenever `'window' in globalThis || 'self' in globalThis` (browser pages and Service Workers, leaving Node.js server behavior unchanged), marked `["./src/zod.ts", "./dist/zod.js"]` in `packages/core/package.json` `sideEffects` so Vite/Rolldown never tree-shakes it, and routed `@brinketask/core` schema modules through `./zod.js`.

3. **Tests**
   - **Unit & app-level tests (`apps/server/src/http/security-headers.test.ts`):** asserts exact CSP directives (no `'unsafe-eval'`, no script `'unsafe-inline'`, no nonces), `Permissions-Policy`, absence of `Strict-Transport-Security`, and header presence across SPA HTML/fallback/assets, `/sw.js` (`Cache-Control: no-cache`), API `200`/`401`/`403`/`404`, auth `503`, health `200`/`503`, non-API `404`, and unhandled `500` responses (both API and non-API).
   - **Real-Postgres integration tests (`apps/server/src/http/security-headers.integration.test.ts`):** asserts security headers and `Cache-Control: no-store` across live OIDC flows (`503` IdP down HTML, `400` bad state HTML, `403` group-denied HTML, `302` login/callback redirects, `204` logout) and all authenticated user-data API JSON endpoints (`/me`, `/folders`, `/lists`, `/tags`, `/views/*`, `/search`, `/push/config`, `/push/subscriptions`, `/notifications/report`), plus `400`, `404`, SPA, and `/sw.js`.
   - **Core unit tests (`packages/core/src/zod.test.ts`):** verifies `jitless: true` when `self` is present and default `jitless: false` in plain Node.js.
   - **Playwright E2E spec (`dev/testenv/e2e/security-headers.spec.ts`):** uses the isolated `ClockHarness` (throwaway PostgreSQL 18 + `FakeIdp` + `FakePushServer` + built SPA) in real Chromium to assert:
     - All security headers and absence of HSTS on every app-origin response (`/` SPA, `/sw.js`, `/api/v1/me`, `/api/v1/does-not-exist`, `/auth/*`).
     - Zero `securitypolicyviolation` events, zero console errors, zero Permissions-Policy/CSP console warnings, and zero uncaught page errors across landing, denied OIDC login (`403` auth error page), allowed OIDC login, all main views (Inbox, Today, Tomorrow, Next 7 Days, Completed, colored custom list), Task detail + CalendarField picker, Search Radix `<Dialog>`, Service Worker registration (`/sw.js` activated), Settings, Notification Report, encrypted RFC 8291 test push (`Attempted 1, accepted 1, failed 0, gone 0.`), and Sign out.
     - Negative control: injecting an inline `<script>` element in Chromium is blocked by CSP and emits a `securitypolicyviolation` event on `script-src-elem`.
   - **NixOS VM test (`nix/tests/nixos.nix`):** added a subtest asserting security headers, `Cache-Control`, and absence of app-set `Strict-Transport-Security` through the HTTPS nginx reverse proxy on `/`, `/sw.js`, `/api/v1/meta`, and `/api/v1/unknown`.

4. **Documentation (`docs/deployment.md`, `docs/api.md`)**
   - Documented in `docs/deployment.md` §3 the exact headers BrinkeTask sends, why `style-src 'unsafe-inline'`, `connect-src 'self'` (Web Push), and `form-action 'self'` are configured as they are, what the reverse proxy must add (`Strict-Transport-Security`, with Caddy, standalone nginx, and NixOS nginx examples), and what the proxy must not override or strip (`Content-Security-Policy`, other security headers, `Cache-Control` on `/api/*`/`/auth/*`/`/sw.js`, and request `Origin`).
   - Added a concise summary bullet under `docs/api.md` Common Conventions.

## Key decisions and evidence

- **Why `style-src` includes `'unsafe-inline'`:** `@radix-ui/react-dialog` (used by `apps/web/src/components/ui/dialog.tsx` and `sheet.tsx` for Search, Organization dialogs, Complete-subtasks prompt, and mobile drawer) pulls in `react-remove-scroll` -> `react-remove-scroll-bar@2.3.9` -> `react-style-singleton@2.2.3`. Whenever any modal dialog opens, `RemoveScrollBar` measures runtime scrollbar dimensions (`getGapWidth()`) and injects a `<style type="text/css">` element into `document.head` with dynamic pixel rules (`padding-right: <gap>px !important`, `margin-right: <gap>px !important`, `--removed-body-scroll-bar-size: <gap>px`). Because those values vary at runtime by browser/OS/zoom, they cannot be statically hashed, and per-request nonces are ruled out because they break static SPA caching. Additionally, standalone server-rendered `/auth/*` error pages (`apps/server/src/auth/pages.ts`) embed a self-contained `<style>` block (with zero `<script>` tags).
- **Why `script-src` is strictly `'self'`:** `apps/web/dist/index.html` loads only external `/assets/*.js` module scripts, `/sw.js` is a standalone same-origin script, `apps/server/src/auth/pages.ts` contains no scripts, and `packages/core/src/zod.ts` disables Zod's `Function("")` JIT probe in browser/worker runtimes so zero `eval` CSP violations occur.
- **Why `connect-src 'self'` works with Web Push:** Browser push endpoints (`https://fcm.googleapis.com/...`, Mozilla autopush, etc.) are contacted exclusively by the server (`apps/server/src/push/web-push-provider.ts` under `outbound-policy.ts`). In the browser, `PushManager.subscribe()` is performed by the user agent outside page CSP, and the SPA (`apps/web/src/push.ts`) and Service Worker (`apps/web/src/sw/logic.ts`) only issue `fetch()` requests to same-origin `/api/v1/*` endpoints.
- **Why `form-action 'self'` requires no external OIDC origin:** Sign-in (`apps/web/src/App.tsx`) and auth-error retry (`apps/server/src/auth/pages.ts`) use `<a href="/auth/login">` GET link navigations; sign-out (`apps/web/src/api.ts`) uses `fetch('/auth/logout', { method: 'POST' })`; and every `<form>` in `apps/web/src/` (`QuickAdd`, `OrganizationNav`, `Detail`, `Preferences`) submits via `fetch('/api/v1/...')`. OIDC Authorization Code + PKCE uses GET 302 redirects only, so no HTML form posts to the OIDC issuer.
- **`Permissions-Policy` verified against Chromium:** Initial E2E testing caught a Chromium console warning (`Unrecognized feature: 'bluetooth'`); removing `bluetooth=()` left all 16 remaining features cleanly accepted with zero warnings.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Middleware & auth invariants:** `securityHeaders()` wraps all routes without altering session resolution scope (`/api/*` only), OIDC `state` validation, or same-origin CSRF enforcement (`requireSameOrigin`); `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on `/auth/*` are preserved both globally and in `createAuthRoutes`.
- [x] **No secrets, raw DB errors, or info leaks:** Headers carry no internal paths, hostnames, or secrets; `app.onError` continues returning only `{ error: 'internal_error' }` on `500`, now with all security headers and `Cache-Control: no-store` on `/api/*`/`/auth/*`.
- [x] **Tests:** Exact header names/values, `Cache-Control`, absence of HSTS, and negative control (blocked inline script in real Chromium) verified without sleep-ordered flakes; dual-runtime (`Node 24` + `Node 26`) verified for `@brinketask/core`.
- [x] **Docs & repo hygiene:** `docs/deployment.md` and `docs/api.md` updated in the same branch; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file-scheme links; `research/`, `spikes/`, and `pnpm-lock.yaml` untouched.

## Commits

- `fix(core): enable Zod jitless mode in browser and worker runtimes`
- `feat(server): add HTTP security headers middleware`
- `test: add security headers unit, integration, NixOS, and Playwright CSP tests`
- `docs: document HTTP security headers and reverse-proxy HSTS guidance`
- `docs: add P1-T20 security headers report`

## Verification

All checks ran inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, throwaway private-socket PostgreSQL), plus Node `v26.12.1` for `@brinketask/core` and full `nix flake check`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm exec tsc -p dev/testenv/e2e` | Pass |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors, 0 warnings, all files formatted) |
| `pnpm build` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm --filter @brinketask/core test` (Node `v24.22.3`) | Pass — 16 test files, **598 passed** |
| `node node_modules/vitest/vitest.mjs run --root packages/core` (Node `v26.12.1`) | Pass — 16 test files, **598 passed** |
| `pnpm --filter @brinketask/web test` | Pass — 14 test files, **271 passed** |
| `pnpm --filter @brinketask/server test` (throwaway PostgreSQL) | Pass — 30 test files, **427 passed** (`security-headers.test.ts`: 7/7; `security-headers.integration.test.ts`: 2/2) |
| `pnpm exec playwright test --config dev/testenv/e2e/playwright.config.ts dev/testenv/e2e/security-headers.spec.ts dev/testenv/e2e/midnight-clock.spec.ts` | Pass — **3 passed** (zero CSP violations, zero console errors, zero policy warnings, inline script negative control verified) |
| `nix fmt -- --fail-on-change` | Pass (11 Nix files checked, 0 changed) |
| `nix flake check --no-write-lock-file -L` | Pass — **all 26 checks passed** (`brinketask`, `quality`, `format`, `shellcheck`, `actionlint`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |

## Spec coverage

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| Single middleware sets baseline security headers on every response (SPA, API, auth pages, `/sw.js`, errors, 404s, 500s) | `apps/server/src/http/security-headers.ts` (`securityHeaders`), wired first in `apps/server/src/app.ts` | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `nix/tests/nixos.nix` | done |
| CSP `default-src 'self'`; `script-src 'self'` (no `unsafe-inline`/`unsafe-eval`/nonces; zero eval violations) | `apps/server/src/http/security-headers.ts` (`CONTENT_SECURITY_POLICY`), `packages/core/src/zod.ts` (`jitless: true` in browser/worker) | `apps/server/src/http/security-headers.test.ts`, `packages/core/src/zod.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` (including inline script negative control) | done |
| CSP `style-src 'self' 'unsafe-inline'` justified with concrete evidence | `apps/server/src/http/security-headers.ts`, `docs/deployment.md` §3, report Key decisions | `apps/server/src/http/security-headers.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` (Radix Dialog, CalendarField, colored list, auth 403 error page) | done |
| CSP `img-src 'self' data:`, `connect-src 'self'`, `worker-src 'self'`, `manifest-src 'self'`, `frame-ancestors 'none'`, `base-uri 'none'`, `form-action 'self'`, `object-src 'none'` | `apps/server/src/http/security-headers.ts` (`CONTENT_SECURITY_POLICY`) | `apps/server/src/http/security-headers.test.ts`, `dev/testenv/e2e/security-headers.spec.ts` | done |
| Confirm and document that Web Push endpoints are contacted by the server, not the browser | `apps/server/src/http/security-headers.ts` comments, `docs/deployment.md` §3, report Key decisions | `dev/testenv/e2e/security-headers.spec.ts` (SW registration + encrypted test push under `connect-src 'self'`) | done |
| `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy`, `X-Frame-Options: DENY` | `apps/server/src/http/security-headers.ts` (`SECURITY_HEADERS`, `PERMISSIONS_POLICY`) | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| No HSTS (`Strict-Transport-Security`) emitted by the app; documented for reverse proxy | Omitted in `apps/server/src/http/security-headers.ts`; documented in `docs/deployment.md` §3 (Caddy, nginx, NixOS examples) | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos.nix` | done |
| API JSON & auth responses send `Cache-Control: no-store` without regressing `/sw.js` `no-cache` or static assets | `apps/server/src/http/security-headers.ts` (`isNoStorePath`), existing route middlewares in `app.ts`, `auth/routes.ts`, `org/routes.ts`, `tasks/routes.ts`, `push/routes.ts` | `apps/server/src/http/security-headers.test.ts`, `apps/server/src/http/security-headers.integration.test.ts`, `apps/server/src/app.test.ts`, `nix/tests/nixos.nix` | done |
| SPEC-MVP.md §4 (OIDC login, group 403, `__Host-` session cookies, same-origin CSRF) unaffected by security headers | `apps/server/src/app.ts`, `apps/server/src/auth/routes.ts`, `apps/server/src/http/origin.ts` | `apps/server/src/http/security-headers.integration.test.ts`, `apps/server/src/auth/auth.integration.test.ts`, `dev/testenv/e2e/security-headers.spec.ts`, `nix/tests/nixos-login.nix` | done |
| SPEC-MVP.md §6 (plain HTTP listener behind TLS reverse proxy, `/livez`, `/healthz`, NixOS module & flake checks) | `apps/server/src/http/security-headers.ts`, `docs/deployment.md` §3 | `apps/server/src/http/security-headers.test.ts`, `nix/tests/nixos.nix`, `nix flake check` | done |
| E2E check for zero CSP violations and console errors across login, main views, SW registration, and test push | `dev/testenv/e2e/security-headers.spec.ts` | `dev/testenv/e2e/security-headers.spec.ts` (Chromium Playwright run) | done |
| `docs/deployment.md` §3 documents what the app sends, what the proxy must add (HSTS), and what it must not override | `docs/deployment.md` §3 (plus summary in `docs/api.md`) | Reviewed against `apps/server/src/http/security-headers.ts` and `nix/tests/nixos.nix` | done |
