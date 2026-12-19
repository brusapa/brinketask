# Notification report in Settings

Open **Settings → Notifications → Report** to see the last 14 civil days in the profile time zone. The range selector also offers 7 and 30 days. Changing the range cancels the previous request. Saving a new time zone refreshes the open report after the profile update commits and preserves the selected range. Dates follow the profile date format, and counts use the active locale.

Reminder jobs, provider deliveries and applied actions have separate totals. The report shows median, 95th percentile and maximum provider acceptance latency. The 100% target uses the server verdict for acceptance in strictly under 60 seconds. A missed target shows the exact qualifying and eligible counts. Scheduled reminders with no eligible outcomes get a separate message. The daily table has scoped column and date headers and a keyboard-focusable scrolling region.

## Screenshots

The production build was opened through Settings in Chromium with synthetic report data. The example has 14 qualifying outcomes out of 16 eligible.

![Light theme showing the missed target, delivery metrics and daily table](screenshots/notification-report-light.png)

![Dark theme showing the same report](screenshots/notification-report-dark.png)

## PR #37 review fixes and verification

`fix: refresh the notification report after time zone saves` keys the results by zone, range, workspace revision and retry attempt. A new request shows “Loading report…” immediately. Retry returns keyboard focus to the range selector. The Report button identifies the panel it controls, and the daily table’s scroll region has a visible keyboard focus ring.

`test: cover notification report refresh and accessibility` exercises the Settings disclosure, a deferred profile save with the seven-day range selected, an aborted request that resolves late, session expiry on a 401, focus after retry, and grouped counts in both the totals and the daily table. As a negative control, holding the report revision constant made the post-save regression test fail.

`pnpm typecheck`, `pnpm lint`, `pnpm --filter @brinketask/web test`, `pnpm build` and `git diff --check` passed. Vite emitted its existing chunk-size advisory. The full flake check passed, including the PostgreSQL integration suite and both NixOS VM tests. Chromium verified keyboard access to the daily table and ran axe on the expanded Settings page before capturing the screenshots above.

```text
packages/core test:       Tests  595 passed (595)
apps/web test:       Tests  269 passed (269)
apps/server test:       Tests  413 passed (413)
light report captured; browser axe violations: 0
dark report captured; browser axe violations: 0
all checks passed!
```

Self-reviewed the fixes against `docs/CONVENTIONS.md`, including request cancellation, deterministic ordering in regression tests, localized output and repository hygiene.

## Original implementation verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | All three packages passed. |
| `pnpm lint` | ESLint and Prettier passed. |
| `pnpm -r test` | All 1,274 tests passed with a throwaway private-socket PostgreSQL database. The database was stopped and removed. |
| `pnpm build` | All three packages built. Vite emitted its advisory about chunks larger than 500 kB. |
| `nix flake check -L` | Passed, including the NixOS VM checks. |
| `git diff --check` | Passed. |

Selected command output:

```text
All matched files use Prettier code style!
packages/core test:       Tests  595 passed (595)
apps/web test:       Tests  266 passed (266)
apps/server test:       Tests  413 passed (413)
light report captured; browser axe violations: 0
dark report captured; browser axe violations: 0
all checks passed!
```

The jsdom tests exercise fixture rendering, exact metric values, all three inclusive ranges, preferred date formatting, a missed and met target, no eligible outcomes, empty data, error recovery and an axe audit. The browser audits included contrast.

## Original implementation review

Self-reviewed against `docs/CONVENTIONS.md`, including typed response validation, Temporal civil dates, request cancellation, error hygiene, exact test assertions and repository hygiene. The implementation uses the existing authenticated report endpoint and response schema. The dependency lockfile is unchanged.

Gemini identified a rounding issue near the 100% target and an inconsistent empty fixture. The fixes display exact counts for missed targets and check for zero activity before showing the empty message. Gemini re-reviewed the fixes and found no remaining blocking or important findings.
