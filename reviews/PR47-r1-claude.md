# Review of PR #47 by Claude Opus 5.5

## Summary

PR #47 adds a single Hono middleware, `securityHeaders()`, mounted first in `createApp()`. It sets a strict CSP, `X-Content-Type-Options`, `Referrer-Policy`, COOP, `Permissions-Policy` and `X-Frame-Options` on every response. It defaults `/api/*` and `/auth/*` responses to `Cache-Control: no-store` unless a route already set a value. The app sends no HSTS, and the docs tell operators to add it at the TLS proxy.

To pass `script-src 'self'` without `'unsafe-eval'`, it also routes all `@brinketask/core` Zod imports through a new `packages/core/src/zod.ts`. That module turns on `jitless` when `window` or `self` is present. Zod 4.6.7 checks `globalConfig.jitless` before running its `Function("")` probe, so this does stop the probe.

The implementation is correct and meets the brief. I checked the CSP directives, the HSTS omission, the no-store behaviour, the `/sw.js` `no-cache` header, and the evidence for `style-src 'unsafe-inline'`. I also checked the built SPA and the built service worker for compatibility.

One issue holds back approval. The E2E spec and the spec coverage table claim zero CSP violations in the service worker and during a test push. The test does not observe either: it listens only in the page, and its test push never reaches the browser's service worker. The rest are minor findings about how precise the tests are and how the change is guarded against regressions.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **The E2E does not observe CSP violations inside the service worker, but the coverage table says "done" (`dev/testenv/e2e/security-headers.spec.ts:74-86`, `:208-237`; `tasks/P1-T20-security-headers.REPORT.md`, "E2E check …" and "Confirm and document … Web Push" rows).**
   - The `securitypolicyviolation` listener is attached through `page.addInitScript` to `document`, and console capture uses `page.on('console')`. Neither sees events or console output from the service worker's global scope.
   - The test push goes to `FakePushServer` using a fake subscription that the spec creates through the API (`fakeDevice.endpoint`). The browser's real service worker never receives that push, so its `push` and `notificationclick` code never runs in the test.
   - The brief asks for zero violations "across … the service worker registration and a test push". If someone later removes the `jitless` setup from the service worker bundle, for example by importing `zod` directly in `apps/web/src/sw/`, Zod's eval probe fires inside the worker and this spec still passes.
   - I checked the current build by hand (see "What I verified"): the built `sw.js` makes no `Function()` call while it loads. So this is a test-coverage gap, not a bug today.
   - **Fix (either option):**
     - Capture worker-side violations. One way is `context.on('serviceworker', w => …)` with a CDP `Runtime.consoleAPICalled` / `Log.entryAdded` subscription on the worker target. Another is to have the SW forward `securitypolicyviolation` to its clients in a test-only way. Ideally, also dispatch a real `push` event to the registered worker (for example through CDP `ServiceWorker.deliverPushMessage`) so the push and notification handlers actually run under the CSP.
     - Or reword the two report rows to say what is actually covered (page context only), and list `packages/core/src/zod.test.ts` plus the built-bundle check as the evidence for the worker side.

### MINOR

2. **The tests do not pin the exact header values; they check by directive or by substring (`apps/server/src/http/security-headers.test.ts:46-75`).**
   - `assertSecurityHeaders` compares responses against the exported `SECURITY_HEADERS` constant, so it can never detect a wrong value in the constant itself.
   - The policy test parses the CSP into a `Map` and checks only the eleven expected directives. An added directive such as `script-src-elem 'unsafe-inline'` would still pass, and so would a removed `Permissions-Policy` feature other than the five it checks. The E2E (`security-headers.spec.ts:21-53`) and NixOS (`nix/tests/nixos.nix:194-199`) checks also use `toContain` / `in`.
   - **Fix:** in the unit test, assert `CONTENT_SECURITY_POLICY` and `PERMISSIONS_POLICY` against hard-coded string literals, or assert that the parsed directive set has exactly the expected size.

3. **Nothing stops future direct `zod` imports in `packages/core` (`packages/core/src/zod.ts`).**
   - The CSP fix only works if `./zod.js` is evaluated before any schema is built in a browser or worker bundle. `allowsEval` is computed once and cached, so the first un-configured `z.object()` triggers the violation for the rest of the session.
   - A new core module that imports `'zod'` directly could undo the fix without anyone noticing, given finding 1.
   - **Fix:** add an ESLint `no-restricted-imports` rule for `zod` in `packages/core/src/**` and `apps/web/src/**`, with an exception for `packages/core/src/zod.ts` and its test.

4. **`/auth/*` error pages are one of the reasons given for `style-src 'unsafe-inline'`, but their `<style>` block is static (`apps/server/src/http/security-headers.ts:9-13`).**
   - The Radix / `react-style-singleton` justification holds on its own: it injects a runtime `<style>` tag with measured gap widths, which cannot be hashed.
   - The auth pages, however, could be covered by a `'sha256-…'` hash or a same-origin stylesheet.
   - No change to the policy is needed. Consider wording the docs and comment so the auth pages are not cited as a reason for `'unsafe-inline'`, so that if Radix is ever replaced, the remaining justification is clear.

## Brief / acceptance criteria check

| Criterion | Result |
| --- | --- |
| One middleware on every response (SPA, API, auth, `/sw.js`, errors, 404) | ✅ Mounted first. Hono's compose catches errors per layer, so `onError` 500s pass back through it (unit-tested for API and non-API 500s). |
| CSP directives exactly as in the brief | ✅ `script-src 'self'` has no inline, eval or nonce. `form-action 'self'` is enough: login is `<a href="/auth/login">`, logout uses `fetch`, and there are no native form posts. |
| `style-src 'unsafe-inline'` justified with evidence | ✅ Confirmed: `react-style-singleton@2.2.3` `makeStyleTag()` injects runtime `<style>` elements. |
| Web Push contacted server-side; confirmed and documented | ✅ The SW only calls `/api/v1/notification-clicks` and `/api/v1/notification-actions`. Documented in `docs/deployment.md` §3. |
| nosniff, `no-referrer`, COOP, Permissions-Policy, XFO DENY | ✅ |
| No HSTS from the app; proxy guidance documented | ✅ Includes Caddy, nginx (`always`) and NixOS examples. |
| `Cache-Control: no-store` on user-data JSON, no regression | ✅ Route-level values are kept; `/sw.js` keeps `no-cache`; static assets are unchanged. |
| Integration tests on SPA, API, auth, `/sw.js`, 404, 500 | ✅ Exact values, but compared against the exported constants (see finding 2). |
| E2E: zero CSP violations across login, views, SW registration, test push | ⚠️ Page context only; the SW and real push handling are not observed (see finding 1). |
| Docs + REPORT with spec coverage table | ✅ Present; two rows overstate coverage (see finding 1). |

## What I verified

- `git diff origin/main...HEAD --stat` and a full read of the middleware, the app wiring, the Zod changes, the unit, integration, E2E and NixOS tests, the docs and the report.
- `pnpm install --frozen-lockfile` then `pnpm build`: passed.
  - The built `index.html` loads only `<script type="module" src="/assets/…">`; there is no inline script and no inline `style=` attribute.
  - The built `global.esm-*.js` chunk contains ``(`window`in globalThis||`self`in globalThis)&&T({jitless:!0})`` ahead of the first schema definitions. `sw.js` and `index-*.js` also contain the `jitless` setup.
  - The only `Function(` in the bundles is Zod's guarded `allowsEval` probe.
- Zod 4.6.7 source (`v4/core/util.js:218-220`, `schemas.js:1194-1196`): `allowsEval` returns early under `jitless`, and `$ZodObject` short-circuits `jit && allowsEval.value`, so no probe runs.
- **Service worker probe:** I ran a small Node script (in a throwaway directory outside the repo) that replaces global `Function` with a recording proxy that throws, stubs `self`, `location` and `clients`, and imports the built `sw.js`.
  - With `self` defined: **0** `Function()` calls while the module loads.
  - Control run without `self`: **1** call, which shows the probe can detect the eval.
- `react-style-singleton@2.2.3` `dist/es2015/singleton.js`: confirmed it creates and appends a runtime `<style>` element, which justifies `'unsafe-inline'` for styles.
- `grep` across `apps/server/src`: no other route sets CSP, XFO or Referrer-Policy that the middleware would silently overwrite. The existing `Cache-Control` settings in auth, org, tasks, push, `/me` and `/sw.js` are kept by the `has('cache-control')` check.
- `vitest run src/http/security-headers.test.ts` (server): 7/7 passed.
- `vitest run src/zod.test.ts` (core): 2/2 passed.
- `git diff --check origin/main...HEAD`: clean. A diff scan found no absolute paths and no `file://` links; the only IPs are RFC 5737 `192.0.2.10` and loopback.
- Per the verification policy, I did not run the full suite, `nix flake check`, smoke, the E2E or the test pod. `.review-evidence.md` records the quality check passing at head `3c8b496`.

VERDICT: CHANGES_REQUESTED
