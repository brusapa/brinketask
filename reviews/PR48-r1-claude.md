# Review of PR #48 by Claude Opus 5.5

## Summary

PR #48 makes BrinkeTask installable. It adds a root `manifest.webmanifest` with regular and maskable 192/512 PNG icons plus the SVG, and the install metadata in `index.html`. The server now serves the manifest, favicon and `/icons/*` with `Cache-Control: no-cache`. The existing push worker is registered at launch, and notification clicks are routed to the installed window when a browser tab of the same origin is also open.

The change stays small and inside the brief. It adds no second service worker, no fetch handler and no caching framework, so stale tasks cannot be served from a cache. The CSP from T20 already contains `manifest-src 'self'`, `worker-src 'self'` and `img-src 'self' data:`, which covers every new asset because all of them are same-origin. Notification-click handling is better than before: a navigation that rejects or returns `null` now falls back to `openWindow`, which resolves the issue #17 follow-up. When there is only one window, focus and navigation start in parallel.

I checked every acceptance criterion in the brief and found no blocking or important issues. I compared the spec coverage table with SPEC-MVP §5.6 and §5.8 directly, not only with the diff. Every requirement has a row, and nothing is deferred without a decision. I have three minor findings below.

## Findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **The installed app's title/status bar ignores a manual theme choice.** `apps/web/index.html:7-8` picks the `theme-color` only from `prefers-color-scheme`. `apps/web/src/theme.ts:8` (`apply`) toggles the `dark` class but never touches the meta tags. A user who chooses Dark while the OS is in light mode gets a white title bar (desktop) or status bar (Android) over a dark UI, which is exactly where standalone mode makes the bar visible. The brief did ask for media-query metas, so this is not a compliance gap. Still, the §5.8 coverage row ("manual selection … media-specific HTML theme colors") overstates it.
   - **Fix:** in `apply()`, after resolving the theme, set each meta's `media` to `all` or `not all` to match the effective theme, or replace them with a single meta whose `content` is `#0a0a0a` or `#ffffff`. Add a unit test in the existing theme tests.

2. **The fallback branches of window selection are untested.** `apps/web/src/sw/worker.ts:22-45` covers three cases: every window answers "not standalone", no window answers within 250 ms (a frozen page or an older deployed bundle), and a mix of the two. `apps/web/src/sw/worker.test.ts` only tests a standalone window that replies `true`.
   - **Fix:** add two tests. In the first, every `postMessage` replies `false`; assert that `windows[0]` is focused and navigated. In the second, nothing replies (use `vi.useFakeTimers()` and advance 250 ms); assert the same fallback and that `openWindow` is not called. A short comment would also help: the 250 ms wait before `focus()` stays well inside Firefox's ~1 s window-interaction allowance after `notificationclick`.

3. **The icon reproduction recipe needs a tool the dev shell does not provide.** The report's command uses `rsvg-convert` (librsvg 2.63.4), but `nix develop -c sh -c 'command -v rsvg-convert'` finds nothing, and neither `flake.nix` nor `nix/*.nix` mentions librsvg. The committed PNGs satisfy the brief ("script or committed outputs"), but regenerating them needs an undeclared tool.
   - **Fix:** either add `librsvg` to the devShell packages or write the recipe as `nix shell nixpkgs#librsvg -c …`, ideally in a small checked-in script such as `apps/web/scripts/icons.sh`.

## Brief / acceptance checklist

| Item | Result |
| --- | --- |
| Manifest: name, short_name, description, `start_url`/`scope` `/`, `display: standalone`, token colours | Met. `#ffffff` and `#0a0a0a` match `--background` `oklch(1 0 0)` and `oklch(0.145 0 0)`. |
| Icons 192/512 + maskable + SVG from one source SVG | Met. Dimensions match the declared sizes. The maskable check mark (farthest stroke point ≈ 10.7/32 from the centre) is inside the 40 % safe-zone radius (12.8/32). |
| Correct content type and cache headers | Met. `application/manifest+json`, `image/png` and `no-cache` are covered by unit and E2E tests. |
| `index.html`: manifest link, `theme-color`, `apple-touch-icon`, `mobile-web-app-capable` | Met. |
| A single SW, no caching, no stale HTML/API | Met. No fetch handler is added; Chromium's installability errors list is empty without one. |
| Push from the installed app; issue #17 focus/navigate | Met. The standalone window is preferred, and missing or failed navigation falls back to `openWindow`. |
| E2E installability check and manifest unit test | Met (`dev/testenv/e2e/pwa-install.spec.ts`, `apps/web/src/manifest.test.ts`). |
| Report, screenshot and spec coverage table | Met. The coverage table matches §5.6 and §5.8 row by row. |
| Hygiene: English only, no paths/IPs/hosts, Conventional Commits | Met. |

## What I verified

- `git diff origin/main...HEAD` (16 files, +277/−15). I read every changed file and the related code: `push.ts` `register()`, the `Workspace.tsx` SW message listeners (no conflict with the new `brinketask-display-mode` message), `http/security-headers.ts` (CSP compatibility) and `theme.ts`.
- `pnpm --filter @brinketask/web exec vitest run src/sw/worker.test.ts src/manifest.test.ts`: 2 files, 8 tests passed.
- `pnpm --filter @brinketask/server exec vitest run src/app.test.ts`: 21 tests passed.
- `pnpm --filter @brinketask/web build`: succeeded. `dist/` contains `manifest.webmanifest`, `icons/*.png` and `sw.js`. In the built `sw.js`, only the `brinketask-display-mode` string from `standalone.ts` appears; the page-side listener is tree-shaken out of the worker.
- PNG IHDR check: the regular and maskable icons are 192×192 and 512×512, as declared.
- I looked at `maskable-512.png` (full-bleed blue, check mark inside the safe zone) and `design/shots/impl/pwa-standalone.png` (standalone sign-in screen).
- `rsvg-convert` is not available in `nix develop` (minor finding 3).
- Per the verification policy, I relied on `.review-evidence.md` for the full quality check, `nix flake check` and E2E rather than re-running them.

VERDICT: APPROVE
