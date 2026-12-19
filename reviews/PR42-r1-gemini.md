# Review of PR #42 by Gemini

## Summary

PR #42 (`p1/source-link`) implements `tasks/P1-T16-source-link.md` cleanly and concisely across two Conventional Commits (`feat: link to corresponding source from Settings` and `docs: record source link verification and screenshots`).

Every acceptance criterion in the task brief is met:

- **About section (`apps/web/src/Settings.tsx:237-249`):** Rendered unconditionally as the last `<section>` inside `<main>` on the Settings page with `aria-labelledby="about-heading"`, showing the app name (`app.name`), license (`about.license` -> `License: AGPL-3.0-or-later`), and the `Source code` link. Confirmed `apps/web/vite.config.ts` and `nix/package.nix` have no existing build-time web package version injection, so omitting the version matches the brief.
- **Link safety & forkability (`apps/web/src/Settings.tsx:10`, `apps/web/src/Settings.tsx:241-248`):** URL is stored in a single `SOURCE_CODE_URL` constant pointing to `https://github.com/brusapa/brinketask`, with `target="_blank"` and `rel="noopener noreferrer"`.
- **Accessibility:** `inline-flex min-h-6 items-center justify-self-start` meets the 24px minimum target height (`1.5rem`, with text width well above 24px), `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring` provides a clear visible focus indicator (verified in both screenshots), and `--primary` on `--background` achieves 5.02:1 (light) and 6.01:1 (dark) WCAG AA contrast. `about-heading` is unique in the codebase.
- **i18n catalog (`apps/web/src/i18n/locales/en.json:6-10`):** All visible strings live in the ICU catalog with zero hardcoded JSX text; `catalog.test.ts` parses every entry and verifies exact key alignment.
- **Tests (`apps/web/src/accessibility.test.tsx:98-103`):** Verifies the `About` region contains the `Source code` link with the expected `href`, `rel`, and `target` in both light and dark themes alongside the axe audit.
- **Deployment docs (`docs/deployment.md:7-10`):** Clearly documents the AGPL section 13 obligation for modified network-exposed builds and names `SOURCE_CODE_URL` in `apps/web/src/Settings.tsx`.
- **Report & hygiene (`tasks/P1-T16-source-link.REPORT.md`, `tasks/screenshots/about-{light,dark}.png`):** Report matches the diff, embeds light and dark focused screenshots (verified visually and checked to contain only `IHDR`/`IDAT`/`IEND` PNG chunks with no metadata leaks), and contains no secrets, private identifiers, or whitespace issues.

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **MINOR — `apps/web/src/accessibility.test.tsx:98-103`:** The Settings assertions verify the `About` region and the `Source code` link attributes (`href`, `rel`, `target`), but do not explicitly assert that the app name (`BrinkeTask`), license text (`License: AGPL-3.0-or-later`), or final-section ordering are present inside `about`.
   - **Fix:** Add assertions inside the `if (view === 'Settings')` block such as `expect(about).toHaveTextContent('BrinkeTask')`, `expect(about).toHaveTextContent('License: AGPL-3.0-or-later')`, and `expect(screen.getByRole('main').lastElementChild).toBe(about)`.

2. **MINOR — `apps/web/src/Settings.tsx:231-237`:** Because `<main className="task-list max-w-2xl space-y-6">` applies `margin-bottom: 1.5rem` to every non-last direct child, placing the new `<section>` after the always-mounted `<p role="status">{message}</p>` produces a double vertical gap (`3rem`) above `About` whenever `message` is empty.
   - **Fix:** Add `empty:mb-0` to `<p role="status" className="empty:mb-0">{message}</p>` so the live region stays mounted for screen-reader announcements without adding extra whitespace above `About`.

## What Was Verified

- `git status -s && git log --oneline origin/main..HEAD && git diff --stat origin/main...HEAD` — confirmed 2 commits (`a017e63`, `13d9992`), 7 changed files, 58 insertions, no unintended changes.
- `git diff --check origin/main...HEAD` — passed (exit 0, no whitespace or conflict issues).
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/accessibility.test.tsx src/i18n/catalog.test.ts src/Settings.test.tsx` — passed (`3 passed`, `47 passed` tests, including ICU catalog check, Settings unit tests, and light/dark axe audits).
- `nix develop -c pnpm exec eslint apps/web/src/Settings.tsx apps/web/src/accessibility.test.tsx` — passed (exit 0).
- `nix develop -c pnpm exec prettier --check apps/web/src/Settings.tsx apps/web/src/accessibility.test.tsx apps/web/src/i18n/locales/en.json docs/deployment.md tasks/P1-T16-source-link.REPORT.md` — passed (`All matched files use Prettier code style!`).
- Inspected `tasks/screenshots/about-light.png` and `tasks/screenshots/about-dark.png` visually and checked PNG chunks with Python — both render cleanly in light/dark mode with visible focus ring and contain only `IHDR`, `IDAT`, and `IEND` chunks (`596x182`, 8-bit RGB, no embedded metadata).
- Computed WCAG contrast ratios for `--primary` on `--background` from `apps/web/src/index.css` — `5.02:1` (light) and `6.01:1` (dark), both passing WCAG AA (`>= 4.5:1`).
- Checked `.review-evidence.md` recording prior CI/orchestrator quality pass (`nix build quality PASS`, 271 web tests, `nix flake check` pass).

VERDICT: APPROVE
