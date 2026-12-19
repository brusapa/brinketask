# Review of PR #42 by Claude Opus 5.5

## Summary

PR #42 adds an **About** section as the last section of Settings. It shows the app name, the license (AGPL-3.0-or-later) and a **Source code** link to `https://github.com/brusapa/brinketask`. The link opens in a new tab with `rel="noopener noreferrer"`, has a 24px minimum height and a visible focus ring. The URL lives in a single `SOURCE_CODE_URL` constant. All text comes from the ICU catalog, and `docs/deployment.md` gains an AGPL §13 paragraph for operators. The change is small (58 lines including the report), focused, and meets every acceptance item in the brief. There are no blocking or important findings, only three minor ones.

### Acceptance checklist (tasks/P1-T16-source-link.md)

| Item | Status | Evidence |
| --- | --- | --- |
| About section, last on the page | ✅ | `apps/web/src/Settings.tsx:237-249`, the final child of `<main>` after the status and alert elements |
| App name | ✅ | `t('app.name')`, reusing the existing catalog key |
| Version from build-time injection, or omitted | ✅ (omitted) | `apps/web/vite.config.ts` has no `define` or version injection, so leaving it out follows the brief; the REPORT says so |
| License name AGPL-3.0-or-later | ✅ | `about.license` in `en.json` |
| Source code link: `rel="noopener noreferrer"`, new tab | ✅ | `Settings.tsx:241-243` |
| Accessible name | ✅ | The link text is the name; the test finds it via `getByRole('link', { name: 'Source code' })` |
| 24px minimum target | ✅ | `inline-flex min-h-6 items-center` (1.5rem = 24px); the REPORT has a browser measurement at 390 and 1280 px |
| Visible focus ring | ✅ | `focus-visible:outline-2 outline-offset-2 outline-ring`; both screenshots show it |
| URL in one constant | ✅ | `Settings.tsx:10` |
| i18n in catalog, no hard-coded text | ✅ | Three new `about.*` keys; no literal UI strings in the JSX |
| Tests: href/rel, axe clean, catalog test | ✅ | `apps/web/src/accessibility.test.tsx:98-103` runs inside the existing light/dark axe loop |
| `docs/deployment.md` AGPL §13 paragraph | ✅ | `docs/deployment.md:7-10` names the exact constant to change |
| REPORT with light and dark screenshots | ✅ | `tasks/P1-T16-source-link.REPORT.md` and `tasks/screenshots/about-{light,dark}.png` |
| Conventional Commits, CONVENTIONS self-review | ✅ | `feat: link to corresponding source from Settings` and `docs: record source link verification and screenshots`; the REPORT records the self-review |
| No secrets, IPs, hostnames or absolute paths | ✅ | Diff checked |

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **`apps/web/src/Settings.tsx:239-248`: the new-tab behavior isn't announced.** The link uses `target="_blank"`, but neither the visible text nor the accessible name warns that it opens a new tab (WCAG technique G201, advisory). Screen-reader users get an unexpected context change.
   - **Fix:** add a catalog string such as `about.opensInNewTab: "(opens in a new tab)"` and render it in a visually hidden `<span className="sr-only">`, or add a small external-link icon with that hidden text. Update the test's accessible-name match to suit.

2. **The repository has no `LICENSE`/`COPYING` file and no `"license"` field in `package.json` or `apps/web/package.json` (pre-existing, outside this brief).** The UI now states "License: AGPL-3.0-or-later" and links to the repository, but the linked source doesn't include the license text. AGPL compliance expects recipients to receive a copy of the license alongside the Corresponding Source.
   - **Fix (follow-up task):** add the full AGPL-3.0 text as `LICENSE`, and set `"license": "AGPL-3.0-or-later"` in the root and workspace `package.json` files. Optionally add SPDX headers.

3. **`apps/web/src/accessibility.test.tsx:101`: the test repeats the URL literal instead of importing it.** A fork that changes `SOURCE_CODE_URL` has to update the test too. That's arguably intended, since it pins the upstream value, but exporting the constant (or moving it to a small `source.ts`) would give operators one place to change and let the test assert against it.
   - **Fix (optional):** `export const SOURCE_CODE_URL` from a dedicated module and import it in both `Settings.tsx` and the test. If you do, update the path named in `docs/deployment.md`.

Not raised as findings:
- The hard-coded `id="about-heading"` is fine because Settings mounts once.
- Leaving out the version is the behavior the brief asks for when no injection mechanism exists. A trivial Vite `define` could be added in a later task.

## What I verified

- `git diff origin/main...HEAD --stat` and the full diff, excluding PNGs: 7 files, +58 lines, and no unrelated changes.
- Read the surrounding `apps/web/src/Settings.tsx`. About is the final element of `<main>`, and its section and heading markup match the existing sections, plus `aria-labelledby` so the region is named.
- `apps/web/vite.config.ts` and `apps/web/package.json` have no version-injection mechanism, so omitting the version is correct.
- `git ls-files | grep -i -E "licen|copying"` returned nothing, which confirmed minor finding 2.
- `docs/CONVENTIONS.md` has no rule on external links or new tabs.
- Viewed `tasks/screenshots/about-dark.png`. It shows the About card with the name, the license and a focused Source code link with a visible ring.
- In `nix develop`: `pnpm install --frozen-lockfile`, then `pnpm exec vitest run src/accessibility.test.tsx src/i18n/catalog.test.ts` in `apps/web` gave **2 files, 31 tests passed**, covering the axe audit in light and dark, the href/rel/target assertions and catalog consistency.
- `.review-evidence.md`: `git diff --check` is clean, and the orchestrator's `nix build .#checks.x86_64-linux.quality` passed. Per the verification policy I did not run the full suite, smoke, e2e or `nix flake check`.

VERDICT: APPROVE
