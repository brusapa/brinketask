# P1-T9b implementation report

Settings loads the signed-in profile and saves individual preferences with a versioned patch. A rejected edit rolls back. A version conflict also reloads the profile so the user can review the latest values before retrying.

The browser time zone notice offers Switch and Keep. Keep remembers the profile and browser zone pair on this device. Switching refreshes task views after the server confirms the change. Task dates, recurrence previews, snooze times and the calendar use profile preferences. New all-day reminders start at the configured time.

Adding a reminder offers notification enrollment when permission is undecided. A denied permission shows browser settings guidance. Device labels are editable and have a browser-derived fallback. Device cleanup checks subscription identity before unsubscribing. A notification click requests focus on the existing window during activation, before navigation settles.

## Screenshots

The browser audit rendered the built application with a UTC profile and a browser set to Europe/Paris.

![Light Settings screen with the browser time zone notice](../design/shots/impl/preferences-light.png)

![Dark Settings screen with the browser time zone notice](../design/shots/impl/preferences-dark.png)

## Review round 1

| Item | Change and regression coverage |
| --- | --- |
| 1 | Preference selects, inputs and Save buttons keep focus through a save. Saving a time zone preserves the unsaved reminder-time draft, which can then be submitted with the returned version. |
| 2 | Calendar input preserves typed text. Tests cover single-digit month and day in both slash formats, invalid days, and slash input in ISO mode. Only valid dates reach the schedule as ISO dates. |
| 3 | Selecting a repeat preset with a partial date keeps the editor open. A hook test also exercises the date guard directly. |
| 4 | An unknown zone produces an inline error before any PATCH. A recognized alias is submitted as its regional ID. |
| 5 | The open calendar focuses the selected day or today in the profile zone. Selection and Escape return focus to the toggle. The browser audit checks Escape in Detail, axe results, and seven columns of day buttons with targets of at least 24 pixels at 320 and 761 pixel viewport widths. |
| 6 | Workspace tests cover US and ISO row labels, a 12-hour clock, a Sunday week, new reminders at 07:15, and dark theme in the document and local storage. They check successive PATCH versions, adoption of a distinct profile after a 409, a task refetch after Switch, and subscription after Add reminder and a permission grant. |
| 7 | An out-of-range week start falls back to Monday. Named date and time inputs allow Detail to restore focus across the mobile breakpoint. The browser audit checks the end-date input in both directions. |
| 8 | Quick Add uses the profile's numeric date order and first weekday. Tests cover an ambiguous US date, Sunday and a midweek start. |
| 9 | Existing all-day reminders without an explicit time use the profile default in both the editor and Snooze. A Workspace test checks both displays with a 07:15 default. |
| 10 | The inline notification prompt handles session expiry and an unconfigured server, refreshes permission on window focus, and announces a successful subscription through a polite status. |
| 11 | Next 7 Days headings include the localized weekday. A test replaces the date/time catalog message and checks the resulting task label. |
| 12 | Preference errors appear in the Settings card with a Dismiss action. The zone notice sits inside the main column, focuses its heading on Keep or Switch, and remembers the canonical zone pair. |
| 13 | Blocked browser storage still allows the notice to render and Keep to dismiss it for the page. A clock field accepts surrounding whitespace when parsing a 12-hour time. |
| 14 | The worker test checks focus before navigation, one fallback window after a navigation rejection, and no duplicate window after a focus rejection. Snooze shows the fired-at label in the profile zone. On first load after upgrade, the server theme overrides an old local choice. |

### Regression checks

Running the three affected Vitest files with the final tests against the pre-fix code at `5eb361b` produced 30 failures and 122 passes. Each new regression case failed against the old implementation for the defect it covers. For example, the old editor emitted `2026-2-1` for `1/2/2026`, choosing a repeat preset raised a `RangeError` on partial text, and opening an empty calendar failed to focus today. All three files pass on the fixed branch.

Separate negative controls checked behavior already present before review. Restoring the previous profile after a 409 failed the reloaded-value assertion. Sending the initial version on every PATCH failed the second-save assertion. Removing task invalidation after a successful zone change failed the refetch assertion.

### Verification after review fixes

| Check | Result |
| --- | --- |
| `pnpm typecheck` and `pnpm lint` | All packages passed typecheck. ESLint passed. Prettier reported `All matched files use Prettier code style!` |
| `pnpm --filter @brinketask/web test` | `Tests  261 passed (261)` |
| `pnpm test` in the Nix quality check | 593 core, 261 web and 399 server tests passed with a private PostgreSQL instance. The 593 core tests also passed separately on Node 26 with native Temporal. |
| `pnpm build` | Production build passed. Vite reported its 500 kB chunk-size advisory. |
| `pnpm --filter @brinketask/web audit:a11y` | `Accessibility, contrast and target checks passed in both themes and viewports.` The audit also captured the updated Settings screenshots above. |
| `nix flake check --no-write-lock-file -L` | `all checks passed!` Both NixOS VM tests completed. |
| `git diff --check` | Passed across the review round. |

Self-review covered the repository guide and the checklist in `docs/CONVENTIONS.md`, including regional zone normalization, Temporal dates, versioned updates, focus and error paths, negative controls and diff hygiene.

## Initial verification (before review)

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
- `0946db4` — `fix: focus the existing window during notification activation`
- `160fd15` — `fix: handle enrollment outcomes in the reminder prompt`
- `875f55e` — `fix: preserve preference drafts and focus through profile saves`
- `60265d3` — `fix: preserve calendar input and focus in task details`
- `52a394e` — `fix: honor profile dates and reminder times across task views`
- `83ba888` — `fix: focus today when opening an empty calendar`
