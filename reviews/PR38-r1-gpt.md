# Review of PR #38 by GPT-6

The fixed-clock harness exercises the production app factory and stays outside the runtime bundle. The report records three consecutive nine-test passes in 46, 27, and 27 seconds. I’m requesting changes because the live specs can alter existing test-environment state, one recurrence test will age out, and an authentication failure can expose a credential in test output.

## IMPORTANT

1. **`dev/testenv/e2e/helpers.ts:312` — Cleanup overwrites existing preferences.** `trackPreferences()` stores a boolean. Cleanup then writes project defaults, so a successful run can erase the profile’s original zone, theme, formats, and reminder time. The cleanup loops also discard request failures and accept unexpected HTTP statuses, allowing a green run with fixtures left behind. Snapshot the profile before the first mutation, restore those values using the latest version, and surface cleanup failures after attempting all remaining steps. Accept an already-deleted fixture where the spec deliberately deleted it.

2. **`dev/testenv/e2e/preferences-notifications.spec.ts:133` — The live notification test sends to every existing device.** The server selects every active subscription for the signed-in account and applies provider outcomes, including revocation on a gone response. A routine E2E run can therefore notify unrelated devices and change subscription state. The assertion even accepts an all-failed result. Keep the live check to the settings controls and exercise the send in the isolated clock harness, which already checks one accepted delivery and its payload.

3. **`dev/testenv/e2e/tasks-detail.spec.ts:148` — The recurrence test depends on the real server date.** Only the browser clock is controlled. The live server evaluates Skip against a four-occurrence series starting in January 2027. Once all four positions are in the past, the server correctly ends the series and retains the due date, so line 151 fails without a regression. Before then, the assertion accepts any changed date, including an incorrect one. Run this case with the injected server clock and assert the exact next occurrence, open status, and saved weekdays.

4. **`dev/testenv/e2e/helpers.ts:95` — Failed login navigation can print the one-time credential.** The helper passes the credential-bearing URL directly to `page.goto`. A navigation error includes the attempted URL in Playwright’s diagnostic, including when redemption has not yet occurred. Redacting the cookie-header assertion does not cover this path. Catch the navigation failure and raise a sanitized error without the original URL or cause. Ensure retained failure artifacts also exclude the credential-bearing navigation.

## MINOR

1. **`tasks/P1-T14b-e2e-main-flows.REPORT.md:41` — The audit omits an explicit §5.5 criterion.** The specification requires schema support for time, location, and Wi-Fi trigger types while implementing only time triggers. The audit marks §5.5 covered without mapping that requirement. Add a row citing the schema constraint and a targeted test for the supported storage values and time-only application behavior, or record the precise test gap.

2. **`dev/testenv/e2e/helpers.ts:347` — Civil-day arithmetic uses `Date`.** The repository’s calendar rule applies to test helpers too. Use `Temporal.PlainDate.from(isoDate).add({ days }).toString()` with the project’s Temporal setup.

## Verification

- `git diff --check origin/main...HEAD` and `bash -n dev/testenv/e2e.sh` passed. `git log --format=%s origin/main..HEAD` showed five focused Conventional Commits. The lockfile is unchanged.
- Inspected the server’s Rolldown entry point and Nix install phase. The bundle starts at `src/main.ts`, the production source has no reference to the clock runner, and packaging copies the built distributions and migrations.
- Traced the live push action to `sendTestPushNotification` and Skip to the ended-series update. These code paths confirm the subscription side effects and date-dependent failure above.
- The supplied evidence records a passing Nix quality build covering typecheck, lint, database-backed tests, and build. The implementation report records the full flake check and three E2E runs. I did not repeat those runs or start the pod. No tracked files were changed.

VERDICT: CHANGES_REQUESTED