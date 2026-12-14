# P1-T11b quick-add UI

Inbox and project lists parse the raw draft with the loaded organization and the user's profile zone. The clock is sampled when the text changes so a retry submits the date shown in the chip. Date-only shortcuts create all-day tasks. Timed shortcuts use the floating wall-clock default from SPEC-MVP §5.3. Smart views and search retain their existing layouts.

The request fingerprint covers the complete create body except its generated ID. Tag IDs are sorted for order-independent comparison. The input keeps its focus target, and dismissing a chip returns keyboard focus to the input.

## Verification

Ran `pnpm typecheck && pnpm lint && pnpm test && pnpm build` inside the development shell. All passed. Vite emitted its bundle-size advisory. The Nix quality check also passed with the PostgreSQL integration suite enabled. Output excerpts:

```text
brinketask-quality> packages/core test:       Tests  592 passed (592)
brinketask-quality> apps/web test:       Tests  225 passed (225)
brinketask-quality> apps/server test:       Tests  370 passed (370)
```

The workspace tests assert the HTTP payload, including unknown shortcuts, a list override, a floating time across a UTC day boundary and an all-day weekday. They exercise same-body and changed-priority retries, empty-title validation and the equal-offset Monday-to-Friday edit. The axe harness audits populated chips in both themes.

A Chromium check loaded the production build with fixture API responses, measured chip targets and horizontal fit, and verified Tab, Enter dismissal and focus return:

```text
Chromium passed: 360 dark
Chromium passed: 1200 light
```

## Self-review and cross-review

Checked the applicable conventions for normalized create fingerprints, UUIDv7 retries, Temporal calendar logic, fixed clocks, exact assertions and report hygiene. The changes are confined to the web client, its tests and this report. Reviewed the diff for private data, checked added lines for the brief's prohibited strings and ran `git diff --check`.

The first Claude CLI review requested this report and preservation of dismissals when unrelated text is appended. The follow-up fix reconciles token IDs and original text against the edited input. Regression tests also distinguish tag and list IDs and check identical retries with all chip fields present.

The second Claude CLI review approved the patch with no remaining blocking or important findings.
