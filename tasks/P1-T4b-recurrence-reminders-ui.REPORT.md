# P1-T4b implementation report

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
