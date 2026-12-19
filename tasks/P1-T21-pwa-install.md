# P1-T21: Installable web app (PWA manifest and icons)

Branch `p1/pwa-install` from `main` (after T20, so the CSP includes `manifest-src`). Implementer GPT-6.2 Astra.
Non-critical -> single reviewer. v0.1.0 item (Bruno, 2026-12-19): until the Android app exists, Bruno installs the web
app on his phone (GrapheneOS, Chromium-based browser and Firefox) and desktop. Target < ~400 changed lines excluding tests.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `PROCESS.md` (spec coverage table), `SPEC-MVP.md` §5.6 and §5.8, `apps/web/index.html`, `apps/web/public/`, `apps/web/src/sw/` (the existing
push service worker), `apps/server/src/app.ts` (static serving, `/sw.js` headers), `nix/package.nix` (assets bundled).

## Deliverables
1. `manifest.webmanifest`: name, short_name, description, `start_url: "/"`, `scope: "/"`, `display: "standalone"`,
   theme and background colors from the design tokens (light and dark via `theme-color` meta with media queries),
   icons 192/512 PNG + maskable variants + an SVG, generated reproducibly from one source SVG in the repo (script or
   committed outputs; no new runtime dependency). Served with the right content type and cache headers.
2. `index.html`: manifest link, `theme-color`, `apple-touch-icon`, `mobile-web-app-capable` meta.
3. Installability: the existing service worker stays the single SW (do not add a second one or a caching framework). Add a
   minimal fetch handler only if a browser requires one for installability, and never cache API responses or HTML in a
   way that could show stale tasks (an offline page is optional; real offline is out of scope per SPEC §2).
4. Push from the installed app keeps working: notification clicks focus or open the standalone window (check the SW
   `open()` logic and the pending issue #17 minor about focus/navigate).
5. Tests: Lighthouse-style installability check in the E2E run (manifest fetched, valid, icons reachable, SW controls the
   page), unit test for the manifest contents.
6. `tasks/P1-T21-pwa-install.REPORT.md` with screenshots of the install prompt/standalone window if obtainable headless.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` and `nix flake check` pass; E2E specs in `dev/testenv/e2e/`
extended where behaviour is user-visible. The report ends with the spec coverage table required by `PROCESS.md`.
English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional Commits; do not push or merge.
