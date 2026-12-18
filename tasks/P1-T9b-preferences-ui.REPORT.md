# P1-T9b implementation report

Settings loads the signed-in profile and saves individual preferences with a versioned patch. A rejected edit rolls back. A version conflict also reloads the profile so the user can review the latest values before retrying.

The browser time zone notice offers Switch and Keep. Keep remembers the profile and browser zone pair on this device. Switching refreshes task views after the server confirms the change. Task dates, recurrence previews, snooze times and the calendar use profile preferences. New all-day reminders start at the configured time.

Adding a reminder offers notification enrollment when permission is undecided. A denied permission shows browser settings guidance. Device labels are editable and have a browser-derived fallback. Device cleanup checks subscription identity before unsubscribing, and notification clicks focus the navigated window.

## Screenshots

The browser audit rendered the built application with a UTC profile and a browser set to Europe/Paris.

![Light Settings screen with the browser time zone notice](../design/shots/impl/preferences-light.png)

![Dark Settings screen with the browser time zone notice](../design/shots/impl/preferences-dark.png)

## Verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | All three packages passed. |
| `pnpm lint` | ESLint and Prettier passed. |
| `pnpm -r test` | 592 core, 236 web and 383 server tests passed with a throwaway PostgreSQL database. |
| `pnpm build` | Production build passed. Vite reported a chunk above its size advisory threshold. |
| `pnpm --filter @brinketask/web audit:a11y` | Accessibility, contrast and target checks passed in both themes and viewports. |
| `nix flake check -L` | All checks passed, including both NixOS VM tests. |
| `git diff --check` | Passed. |

Self-review followed the pre-finish checklist in `docs/CONVENTIONS.md`, including Temporal calendar arithmetic, canonical zone comparison, version checks, regression coverage and a scan of the committed changes.

## Implementation commits

- `787d352` — `feat: offer notification enrollment when adding reminders`
- `c95c986` — `feat: apply profile preferences across settings and task views`
