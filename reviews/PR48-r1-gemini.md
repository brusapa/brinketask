# Review of PR #48 by Gemini

## Summary

PR #48 (`p1/pwa-install`) cleanly implements `tasks/P1-T21-pwa-install.md` in seven focused Conventional Commits with ~110 lines of non-test/non-doc changes, well within the 400-line target.

- **Spec coverage & deliverables:** Every requirement of `SPEC-MVP.md` §5.6 and §5.8 and all six deliverables of `tasks/P1-T21-pwa-install.md` are accounted for in `tasks/P1-T21-pwa-install.REPORT.md`'s spec coverage table with accurate implementation pointers, tests, and `done` status (no silent omissions or self-deferrals).
- **Manifest, icons & design tokens:** `apps/web/public/manifest.webmanifest` declares valid standalone metadata (`name`, `short_name`, `description`, `lang`, `start_url: "/"`, `scope: "/"`, `display: "standalone"`), separated `"any"` (transparent rounded) and `"maskable"` (opaque `#2f6bff` full-bleed) 192/512 PNG icons plus `/favicon.svg` (`sizes: "any"`). The check mark stays well inside the W3C 80% safe circle (max radius ~9.82 vs 12.8 in the 32×32 viewBox), all four PNGs carry only `IHDR`/`bKGD`/`IDAT`/`IEND` chunks, `design/shots/impl/pwa-standalone.png` carries only `IHDR`/`IDAT`/`IEND`, and the `rsvg-convert` generation command is documented in the report. `apps/web/index.html:7-11` pairs `manifest`, `apple-touch-icon` (using the opaque `maskable-192.png`), `mobile-web-app-capable`, and media-scoped `theme-color` values (`#ffffff` / `#0a0a0a`) matching the light/dark `--background` tokens in `apps/web/src/index.css:11,35`.
- **Service worker & push behavior:** No second service worker or caching/fetch handler is added, avoiding stale task or API responses. `apps/web/src/main.tsx:13-14` registers the existing root push worker at launch so installability works from the sign-in screen, while `apps/web/src/push.ts` lets the browser handle registration reuse without a stale module-level cache. `apps/web/src/sw/worker.ts:20-51` resolves the pending issue #17 minor by starting `focus()` and `navigate(url)` together while notification activation is live, falling back to `clients.openWindow(url)` when `navigate()` rejects or returns `null`, filtering out nested frames (`client.frameType !== 'nested'`), and preferring a standalone window over a more recently focused browser tab via a 250 ms-bounded `MessageChannel` probe (`apps/web/src/standalone.ts:1-8`). Existing `notification-action` and `pushsubscriptionchange` listeners in `apps/web/src/Workspace.tsx` ignore the new message string cleanly.
- **CSP, security headers & cache revalidation:** All new assets are same-origin with zero inline scripts and are fully compatible with `apps/server/src/http/security-headers.ts` (`manifest-src 'self'`, `img-src 'self' data:`, `worker-src 'self'`, `script-src 'self'`, `X-Content-Type-Options: nosniff`). `apps/server/src/app.ts:177-182` serves `/sw.js`, `/manifest.webmanifest`, `/favicon.svg`, and `/icons/*` with `Cache-Control: no-cache` and their declared MIME types.
- **Accessibility & E2E coverage:** No UI components were regressed; `dev/testenv/e2e/pwa-install.spec.ts` exercises Chromium CDP manifest/installability checks, real installation and standalone launch, standalone display-mode detection, and synthetic `notificationclick` routing with a regular tab in front against the isolated `ClockHarness`.

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **MINOR — `apps/web/src/sw/worker.test.ts:59-75`:** In the standalone-window preference test, `installed` wraps `focus: vi.fn(client.focus)` and `navigate: vi.fn(client.navigate)`, which delegates into the regular tab's spies, so the test cannot verify that the regular tab `client` was not focused or navigated. Leaving `client.postMessage` as a no-op also leaves the 250 ms fallback timer armed after the test finishes, and there are no unit tests for the non-standalone fallback path or `frameType: 'nested'` filtering.
   - **Fix:** Give `installed` independent `vi.fn(...)` mocks, have `client.postMessage` reply `false` on its `MessagePort`, assert `expect(client.focus).not.toHaveBeenCalled()` and `expect(client.navigate).not.toHaveBeenCalled()`, and add unit cases covering all-tab fallback and `frameType: 'nested'` clients.

2. **MINOR — `dev/testenv/e2e/pwa-install.spec.ts:19-60` and `apps/server/src/app.test.ts:96-104`:** `session.send('PWA.uninstall', { manifestId })` runs only at the end of the `try` block, so an assertion failure after `PWA.install` skips uninstall before `context.close()`. In addition, `pwa-install.spec.ts:19-23` checks icon `content-type` but not `cache-control: no-cache`, and `apps/server/src/app.test.ts:96-104` covers `/manifest.webmanifest` and `/icons/regular-192.png` but omits `/favicon.svg` (included in `apps/server/src/app.ts:177`).
   - **Fix:** Guard `PWA.uninstall` in a `finally` block once `PWA.install` succeeds, assert `expect(asset.headers()['cache-control']).toBe('no-cache')` for each manifest icon in `pwa-install.spec.ts`, and add `['/favicon.svg', 'image/svg+xml']` to `apps/server/src/app.test.ts:96-104`.

3. **MINOR — `apps/web/index.html:7-8` and `apps/web/src/theme.ts:8-11`:** The `<meta name="theme-color">` tags rely only on `prefers-color-scheme` media queries (matching the task brief), so when a user manually overrides the theme in Settings to differ from the OS scheme, the installed app's title/status bar keeps the OS color.
   - **Fix:** Optionally synchronize `<meta name="theme-color">` inside `apply()` in `apps/web/src/theme.ts` when `currentTheme() !== 'system'`.

## What I Verified

- Reviewed `.review-evidence.md` (records passing `nix build .#checks.x86_64-linux.quality -L`, `git diff --check`, and hygiene greps on head `391f9cf`), all 16 changed files, `tasks/P1-T21-pwa-install.md`, `tasks/P1-T21-pwa-install.REPORT.md`, `SPEC-MVP.md`, `DECISIONS.md`, `PROCESS.md`, `docs/CONVENTIONS.md`, and surrounding server/web/E2E files (`apps/server/src/http/security-headers.ts`, `apps/web/src/push.ts`, `apps/web/src/sw/logic.ts`, `apps/web/src/Workspace.tsx`, `apps/web/src/App.tsx`, `apps/web/src/index.css`, `apps/web/src/theme.ts`, `nix/package.nix`, `nix/tests/quality.nix`).
- Visually inspected `design/shots/impl/pwa-standalone.png`, `apps/web/public/icons/regular-192.png`, and `apps/web/public/icons/maskable-192.png`.
- `git diff --check origin/main...HEAD` -> exit 0 (no whitespace errors).
- `git diff origin/main...HEAD | grep -nE 'file://|/home/|10\.80\.|@gmail|@proton|192\.168\.'` -> clean (no matches).
- Targeted Node inspection script on all 4 icon PNGs, `design/shots/impl/pwa-standalone.png`, `apps/web/public/manifest.webmanifest`, `apps/web/index.html`, and `--background` dark token math:
  - `manifest.webmanifest` parses cleanly; all 5 `icons[].src` entries and all 3 `index.html` `<link>` targets exist in `apps/web/public/`.
  - `regular-{192,512}.png`: 192×192 and 512×512 RGBA (`colorType: 6`), transparent top-left corner `[0, 0, 0, 0]`, chunks `IHDR`/`bKGD`/`IDAT`/`IEND`.
  - `maskable-{192,512}.png`: 192×192 and 512×512 opaque RGB (`colorType: 2`), top-left corner `[47, 107, 255]` (`#2f6bff`), chunks `IHDR`/`bKGD`/`IDAT`/`IEND`.
  - `design/shots/impl/pwa-standalone.png`: 1280×720 RGB (`colorType: 2`), chunks `IHDR`/`IDAT`/`IEND`.
  - `oklch(0.145 0 0)` converts to `#0a0a0a`, matching `apps/web/index.html:8`.

VERDICT: APPROVE
