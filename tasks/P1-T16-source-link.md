# P1-T16: "Source code" link (AGPL-3.0 section 13)

Branch `p1/source-link` from `main`. Implementer GPT-6.2 Astra. Non-critical, tiny (target < ~150 changed lines excluding tests).

## Why
BrinkeTask is licensed AGPL-3.0-or-later. Section 13 requires that users interacting with the app over a network can obtain
the corresponding source. The app must therefore show a visible link to the source repository.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (self-review against it and note it in the report), `apps/web/src/Settings.tsx`,
`apps/web/src/i18n/locales/en.json`, `docs/deployment.md`.

## Deliverables
1. In Settings add an **About** section (last section on the page) with: app name, version (from the web package version,
   injected at build time if a mechanism exists; otherwise omit the version rather than hard-coding it), the license name
   (AGPL-3.0-or-later) and a **Source code** link to `https://github.com/brusapa/brinketask` (`rel="noopener noreferrer"`,
   opens in a new tab, accessible name, 24px minimum target, visible focus ring). Keep the URL in one constant so a fork
   can change it.
2. i18n strings in the catalog (ICU), no hard-coded text.
3. Tests (jsdom): the link renders with the right href/rel; axe audit still clean; catalog test passes.
4. `docs/deployment.md`: one short paragraph telling operators who modify the app and expose it to others that the link must
   point to their modified source (AGPL section 13).
5. `tasks/P1-T16-source-link.REPORT.md` with a light and dark screenshot of the About section.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` pass; `nix flake check` passes. English only; no secrets, IPs,
hostnames, usernames or absolute paths. Small Conventional Commits; do not push or merge.
