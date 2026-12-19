# P1-T16 source link

The commit `feat: link to corresponding source from Settings` adds About as the final Settings
section. It shows the app name, license, and a Source code link. The web build has no existing
package-version injection, so About omits the version. The deployment guide identifies the URL
constant operators must change when serving a modified build.

## Screenshots

Chromium rendered the built app with the existing audit fixture. Both screenshots show the focused
link in the About section.

![About in light mode with the Source code link focused](screenshots/about-light.png)

![About in dark mode with the Source code link focused](screenshots/about-dark.png)

## Verification

- `pnpm typecheck`, `pnpm lint`, `pnpm -r test`, and `pnpm build` passed in the development shell.
  The web suite passed all 271 tests, including the catalog and Settings axe checks.
- Chromium checked Settings in light and dark at widths of 390 and 1280 pixels. The link met
  the 24-pixel target minimum and had a 2-pixel focus outline. About was the final element
  in the main content at both widths. The browser audit found no serious or critical axe violations.
- `nix flake check` passed all 26 checks, including the PostgreSQL integration suite and both
  NixOS VM tests. Final output: `all checks passed!`
- Reviewed the diff against `docs/CONVENTIONS.md`, including catalog use, accessibility,
  deployment guidance, and repository hygiene. `git diff --check` passed.
