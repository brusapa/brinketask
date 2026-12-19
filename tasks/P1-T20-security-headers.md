# P1-T20: HTTP security headers

Branch `p1/security-headers` from `main`. Implementer Gemini 4 Neon. **Critical** (security; a wrong CSP breaks the
service worker, Web Push or OIDC) -> two reviewers: GPT and Claude. v0.1.0 release blocker (Bruno, 2026-12-19).
Target < ~400 changed lines excluding tests.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `PROCESS.md` (spec coverage table), `SPEC-MVP.md` §4 and §6, `apps/server/src/app.ts` (static SPA, `/sw.js`), `apps/server/src/auth/routes.ts`,
`apps/web/index.html`, `apps/web/src/sw/`, `docs/deployment.md` §3 (reverse proxy).

## Deliverables
1. One middleware setting, on every response (SPA, API, auth pages, `/sw.js`, errors, 404s):
   - `Content-Security-Policy`: `default-src 'self'`; `script-src 'self'` (no `unsafe-inline`/`unsafe-eval`; if the
     built SPA or the auth pages need inline code, move it to files or use hashes, never nonces that break caching);
     `style-src 'self'` plus only what Tailwind/shadcn really need (justify any `'unsafe-inline'` for styles with
     evidence); `img-src 'self' data:`; `connect-src 'self'`; `worker-src 'self'`; `manifest-src 'self'`;
     `frame-ancestors 'none'`; `base-uri 'none'`; `form-action 'self'` plus the OIDC issuer origin if a form posts there
     (derive it from config); `object-src 'none'`. Web Push endpoints are contacted by the server, not the browser —
     confirm and document.
   - `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` (keep the stricter auth value),
     `Cross-Origin-Opener-Policy: same-origin`, `Permissions-Policy` disabling unused features (camera, microphone,
     geolocation, payment, usb...), `X-Frame-Options: DENY` for old browsers.
   - **No HSTS from the app** (TLS ends at Bruno's proxy; document that the proxy should send it).
   - API JSON responses: `Cache-Control: no-store` where they carry user data (check existing behaviour, do not regress).
2. Tests: integration tests asserting the headers on SPA, API, auth, `/sw.js`, 404 and 500 responses; an E2E check in the
   test env that the app loads with zero CSP violations (listen for `securitypolicyviolation` and console errors) across
   login, the main views, the service worker registration and a test push.
3. `docs/deployment.md`: what the app sends, what the proxy must add (HSTS) and must not override.
4. `tasks/P1-T20-security-headers.REPORT.md`.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` and `nix flake check` pass; E2E specs in `dev/testenv/e2e/`
extended where behaviour is user-visible. The report ends with the spec coverage table required by `PROCESS.md`.
English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional Commits; do not push or merge.
