# Notification report in Settings

Open **Settings → Notifications → Report** to see the last 14 civil days in the profile time zone. The range selector also offers 7 and 30 days. Changing the range cancels the previous request. Dates follow the profile date format.

Reminder jobs, provider deliveries and applied actions have separate totals. The report shows median, 95th percentile and maximum provider acceptance latency. The 100% target uses the server verdict for acceptance in strictly under 60 seconds. A missed target shows the exact qualifying and eligible counts. Scheduled reminders with no eligible outcomes get a separate message. The daily table has scoped column and date headers and a keyboard-focusable scrolling region.

## Screenshots

The production build was opened through Settings in Chromium with synthetic report data. The example has 14 qualifying outcomes out of 16 eligible.

![Light theme showing the missed target, delivery metrics and daily table](screenshots/notification-report-light.png)

![Dark theme showing the same report](screenshots/notification-report-dark.png)

## Verification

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

## Review

Self-reviewed against `docs/CONVENTIONS.md`, including typed response validation, Temporal civil dates, request cancellation, error hygiene, exact test assertions and repository hygiene. The implementation uses the existing authenticated report endpoint and response schema. The dependency lockfile is unchanged.

Gemini identified a rounding issue near the 100% target and an inconsistent empty fixture. The fixes display exact counts for missed targets and check for zero activity before showing the empty message. Gemini re-reviewed the fixes and found no remaining blocking or important findings.
