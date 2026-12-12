# P1-T4b implementation report

## Initial implementation (historical)

Task details now edit dates, floating or pinned times, recurrence and reminders in a single versioned save. The recurrence editor supports weekday and monthly selectors, custom intervals, end conditions and a three-date preview bounded by the series end. Existing patterns can retain their selectors while their end or repeat basis changes. The editor warns before restarting a series or clearing reminders.

Recurring tasks support Skip and Undo. Completing a non-recurring parent with open subtasks presents three choices. Cancel returns focus to the initiating checkbox. Snooze offers ten minutes, one hour and tomorrow when a saved reminder reaches its calculated firing time.

## API gaps and implementation choices

- Task reads expose reminder definitions but omit delivery state and job IDs. The UI uses core's calculated fire time in the effective time zone, updates an open panel when that instant arrives, and sends only the preset. The server resolves the snooze chain and distinguishes a handled job, a future firing and a stale occurrence.
- Draft reminders receive client-generated UUIDv7 keys. The strict task PATCH accepts reminder definitions only and the server creates new rows for a full replacement. Sending the draft IDs would invalidate the request. Subsequent actions use the authoritative reminder IDs returned by the server.
- The zone selector normalizes the runtime's regional zone list with core's validator and includes UTC. Clearing a saved pin sends an explicit null. A new floating time omits the zone.
- Completion-based preview dates assume completion on the displayed due date. Actual completion advances the series on the server.

## Verification

The following commands ran in the development shell. Selected output lines are reproduced below.

| Command                            | Output                                        |
| ---------------------------------- | --------------------------------------------- |
| `pnpm typecheck`                   | `apps/web typecheck: Done`                    |
| `pnpm lint`                        | `All matched files use Prettier code style!`   |
| `pnpm --filter @brinketask/web test` | `Tests  59 passed (59)`                     |
| `pnpm build`                       | `apps/web build: Done`                        |

The production build emitted Vite's advisory for a minified chunk above 500 kB. The Nix quality check also passed with a private PostgreSQL instance.

```text
nix build --no-link .#checks.x86_64-linux.quality -L
brinketask-quality> packages/core test:       Tests  422 passed (422)
brinketask-quality> apps/web test:       Tests  59 passed (59)
brinketask-quality> apps/server test:       Tests  343 passed (343)
```

Playwright opened the production build with intercepted API responses and synthetic tasks, selected a weekly pattern and added an all-day reminder. It checked the editor groups were visible and fit within each viewport, and checked for browser errors. The screenshots record [desktop recurrence](../design/shots/impl/recurrence-desktop-light.png), [desktop reminders](../design/shots/impl/reminders-desktop-light.png), [mobile recurrence](../design/shots/impl/recurrence-mobile.png) and [mobile reminders](../design/shots/impl/reminders-mobile.png). Desktop light is 1200 × 820 and mobile is 390 × 780.

## Self-review against docs/CONVENTIONS.md

- Checked PATCH and action request bodies against the shared schemas and task service. Conflict recovery refreshes the authoritative task once. Skip undo uses the completion ID supplied by the server.
- Checked calendar calculations use core and Temporal, controls have labels, weekday buttons expose selection, the completion dialog restores cancel focus, and errors use the persistent alert region.
- Mocked-fetch tests assert exact mutation lists and bodies, including zero requests on cancel or an exhausted draft. Fixed-clock coverage checks snooze visibility immediately before and at the scheduled instant.
- Reviewed the diff for private data and checked whitespace with `git diff --check`. The implementation is confined to the web app, tests, screenshots and this report. Full flake CI and independent cross-review remain merge gates.

## Fix round 1

The editor limits weekdays to weekly rules, uses core's input bounds, and identifies invalid values inline. The preview advances each displayed civil day through `nextOccurrence`, assumes completion on that day and stops at COUNT, inclusive UNTIL or the search horizon. A valid 150-year interval can therefore show two dates and still save. Completion-based monthly intervals preview January 31, February 28 and March 28 in 2026.

Plain monthly and yearly intervals support Completion. The editor uses `formatRRule` to omit the due-based calendar extensions, then parses and validates the completion rule with core. The existing public core exports covered all required operations. The summary describes the selected days, positions, months and end condition. Weekday and month-position defaults come from the draft due date. A date-type round trip restores that type's reminder values and edit state, including unsaved edits.

The completion dialog restores the appropriate checkbox or quick-add focus after closing. Skip keeps the current row and panel focus while awaiting the server. A snooze 404 refreshes the task before deciding whether to remove it. Expected snooze outcomes use the status region. After a successful snooze, the editor uses the returned firing time to hide the controls until the child reminder is due, including when reopening details in the same list.

### API gap

The server can return `stale_occurrence` for an expired reminder job as well as a changed task occurrence. Task reads omit job status, so the client receives insufficient information to distinguish expiry. Both cases currently display “This task has moved to another occurrence.” Reopening the app or reloading the list also loses the in-memory snoozed firing time. The editor then uses the original computed fire time until the server supplies a current snooze response.

### Verification and self-review against `docs/CONVENTIONS.md`

The web tests check exact PATCH and action bodies, parent GET counts after a missing reminder, persistent warnings, keyboard focus, localized summaries and the simulated clock at the next snooze firing. Running the final 88 tests against the pre-fix implementation produced 43 failures. Chromium verified all four refreshed desktop and mobile editor screenshots with synthetic data. The Nix quality check ran the core, web and server suites, including PostgreSQL integration tests.

The diff review covered Temporal civil dates, shared recurrence and reminder limits, the scope of task refreshes, focus guards and Undo. The round changes the web app, tests, screenshots and this report. `git diff --check` passed. Full flake CI and independent review remain merge gates.

The following blocks reproduce the foreground command output. The web test output filter removed Vitest's absolute checkout-path banner, and the build output filter trimmed trailing whitespace.

`pnpm typecheck`

```text
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/server typecheck$ tsc --noEmit
apps/web typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done
```

`pnpm lint`

```text
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
```

`pnpm --filter @brinketask/web test`

```text
$ vitest run



 Test Files  3 passed (3)
      Tests  88 passed (88)
   Start at  04:56:08
   Duration  7.56s (tests 52%, import 21%, environment 15%, setup 7%, transform 5%)
```

`pnpm build`

```text
$ pnpm -r build
packages/core build$ tsc -p tsconfig.build.json
packages/core build: Done
apps/server build$ rolldown -c rolldown.config.ts
apps/web build$ vite build
apps/web build: vite v8.4.2 building client environment for production...
apps/web build: transforming...
apps/server build: <DIR>/global.esm-WD3H8PFZ.js.map  asset │ size:   336.33 kB
apps/server build: <DIR>/main.js.map                 asset │ size: 2,861.30 kB
apps/server build: <DIR>/global.esm-WD3H8PFZ.js      chunk │ size:   178.66 kB
apps/server build: <DIR>/main.js                     chunk │ size: 1,331.78 kB
apps/server build:
apps/server build: ✔ rolldown v1.4.0 Finished in 215.56 ms
apps/server build: Done
apps/web build: ✓ 2451 modules transformed.
apps/web build: rendering chunks...
apps/web build: computing gzip size...
apps/web build: dist/index.html                       0.51 kB │ gzip:   0.31 kB
apps/web build: dist/assets/index-BnRmY4Bj.css       30.22 kB │ gzip:   6.14 kB
apps/web build: dist/assets/global.esm-Bmos8_cI.js   57.62 kB │ gzip:  19.54 kB │ map:   369.62 kB
apps/web build: dist/assets/index-DldNYlPH.js       569.84 kB │ gzip: 175.88 kB │ map: 2,650.67 kB
apps/web build:
apps/web build: [plugin builtin:vite-reporter]
apps/web build: (!) Some chunks are larger than 500 kB after minification. Consider:
apps/web build: - Using dynamic import() to code-split the application
apps/web build: - Use build.rolldownOptions.output.codeSplitting to improve chunking: https://rolldown.rs/reference/OutputOptions.codeSplitting
apps/web build: - Adjust chunk size limit for this warning via build.chunkSizeWarningLimit.
apps/web build: ✓ built in 643ms
apps/web build: Done
```

Selected output from `nix build --no-link .#checks.x86_64-linux.quality -L`

```text
brinketask-quality> packages/core test:       Tests  422 passed (422)
brinketask-quality> apps/web test:       Tests  88 passed (88)
brinketask-quality> apps/server test:       Tests  343 passed (343)
```

### Commit subjects

- `fix: constrain custom recurrence fields to the selected frequency`
- `fix: project bounded previews with core occurrence advancement`
- `fix: distinguish invalid recurrence fields from exhausted rules`
- `fix: restore completion focus after the confirmation dialog closes`
- `fix: keep detail focus and the task row during skip`
- `fix: refresh the task when snoozing a missing reminder`
- `fix: present snooze outcomes in status and wait for the next firing`
- `fix: serialize plain monthly and yearly intervals for completion`
- `fix: announce schedule warnings only for effective changes`
- `fix: restore reminder drafts when returning to a date type`
- `fix: derive recurrence defaults and reminder units from the task`
- `fix: localize complete recurrence summaries and preview lists`
- `test: cover schedule contracts and check editor translations`
- `docs: refresh desktop and mobile schedule screenshots`
- `docs: record recurrence editor fix round verification`
