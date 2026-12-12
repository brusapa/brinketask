# P1-T4c implementation report

The authenticated workspace registers the root service worker. Settings displays browser permission, supports naming, enabling and disabling a device, manages subscribed devices and reports test-send counts. A notification deep link opens the task in its list. An inaccessible or unknown task displays “Task not found.”

The worker validates the shared payload, chooses actions for the platform limit and displays a fallback for malformed pushes. Action requests omit cookies. Stale reminders and failed actions display a follow-up notification. Navigation checks the origin and the normalized relative path before focusing a window or opening one. The worker has no fetch handler or offline cache.

## Implementation commits

- `fix: revalidate the root service worker script`
- `feat: display push reminders and handle notification actions`
- `feat: manage device notifications and open linked tasks`
- `test: verify push actions in headless Chromium`

## Verification

| Foreground command | Result |
| --- | --- |
| `nix develop -c pnpm typecheck` | Core, server and web passed. |
| `nix develop -c pnpm lint` | ESLint and Prettier passed. |
| `nix develop -c pnpm --filter @brinketask/web test` | 114 tests passed. |
| `nix develop -c pnpm build` | All packages built. Vite emitted the stable root worker and warned about the main application chunk size. |
| `nix develop -c node dev/testenv/check-web-push.mjs` | Chromium registered the built worker, received a synthetic push via DevTools, displayed the expected action buttons and issued exactly one action POST with the synthetic token and no cookie. |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Passed on the first attempt, including the private PostgreSQL integration suite. |
| `git diff --check` | Clean. |

Selected output:

```text
PASS root worker registered, compact actions displayed, one cookie-free Complete POST, desktop and mobile captures.
brinketask-quality> packages/core test:       Tests  422 passed (422)
brinketask-quality> apps/web test:       Tests  114 passed (114)
brinketask-quality> apps/server test:       Tests  344 passed (344)
```

[Desktop Settings](../design/shots/impl/settings-desktop.png) and [mobile Settings](../design/shots/impl/settings-mobile.png) use synthetic account and device data. The browser check serves the built app with fixture API responses, reads displayed notifications through the browser registration and dispatches a synthetic click. It awaits the promise supplied to the click event’s lifetime hook. Live provider delivery and closed-tab acceptance remain for manual verification.

## Contract details and deviations

The binding action schema calls a successfully applied action `handled`. The client follows that schema. The original static handler served JavaScript but omitted the requested cache header. The server change sets it only for the worker. As a negative control, running the targeted regression against the original handler produced `AssertionError: expected null to be 'no-cache'`. The final handler passed the same test in the quality build. The shell had no profile time-zone control to move into Settings.

## Self-review against docs/CONVENTIONS.md

- Reviewed authenticated API use, action-token handling, deep-link authorization and URL normalization. Browser subscription synchronization uses the signed-in user’s active device list. The worker keeps tokens and task titles out of logs.
- Checked malformed payloads, compact action counts, normalized unsafe paths, permission states, device enable/disable request bodies and counts, unconfigured push, expired sessions and inaccessible tasks. Screenshots and fixtures use synthetic data.
- Checked the diff for private data and filesystem links. Shared schemas, database transactions, recurrence logic, dependencies and frozen historical trees were unchanged. The production code diff is within the brief’s size target.
