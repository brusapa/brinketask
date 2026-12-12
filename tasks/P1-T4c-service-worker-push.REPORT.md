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

## Fix round 1

The verification above records the initial implementation. The results below cover the revised branch.

An unchanged reload issues zero subscription POSTs. Legacy device records acquire a SHA-256 fingerprint on their next sync. The fingerprint covers the endpoint and both browser keys. A worker change message forces a POST. Rotation and fresh enable replace the old browser subscription. Settings reconciles the active device list on load and removes every recipient reported gone by a test send.

The worker claims open tabs on activation. Clicks focus an existing window before navigating, with a new window as fallback. A failed body click leaves the reminder available. Action failures and stale responses use the reminder’s status tag. Settings now displays a short Remove button with the device name in its accessible label. Both synthetic Settings captures were regenerated.

### Commit subjects

- `fix: replace revoked and mismatched browser subscriptions`
- `fix: sync push subscriptions only when browser state changes`
- `fix: reconcile notification settings with active devices`
- `refactor: isolate and test notification click outcomes`
- `fix: focus notification clients before navigating safely`
- `fix: activate updated push workers and claim open clients`
- `fix: replace follow-up notifications for the same reminder`
- `fix: clarify device controls and active workspace navigation`
- `docs: record push fix round one verification`

### Foreground verification

All commands below exited successfully. Selected output lines are reproduced verbatim.

`nix develop -c pnpm typecheck`

```text
$ pnpm -r typecheck
packages/core typecheck$ tsc --noEmit
packages/core typecheck: Done
apps/web typecheck$ tsc --noEmit
apps/server typecheck$ tsc --noEmit
apps/web typecheck: Done
apps/server typecheck: Done
```

`nix develop -c pnpm lint`

```text
$ eslint . && prettier --check .
Checking formatting...
All matched files use Prettier code style!
```

`nix develop -c pnpm --filter @brinketask/web test`

```text
 Test Files  7 passed (7)
      Tests  138 passed (138)
```

`nix develop -c pnpm build`

```text
packages/core build: Done
apps/server build: Done
apps/web build: dist/sw.js                          127.04 kB
apps/web build: (!) Some chunks are larger than 500 kB after minification. Consider:
apps/web build: Done
```

`nix develop -c node dev/testenv/check-web-push.mjs`

```text
PASS root worker registered, compact actions displayed, one cookie-free Complete POST, desktop and mobile captures, no overflow with a 120-character device name at 390 px.
```

`nix build --no-link .#checks.x86_64-linux.quality -L`

```text
brinketask-quality> packages/core test:       Tests  422 passed (422)
brinketask-quality> apps/web test:       Tests  138 passed (138)
brinketask-quality> apps/server test:       Tests  344 passed (344)
brinketask-quality> server stopped
```

The quality check ran the PostgreSQL integration tests. Chromium exercised a synthetic push and verified the compact actions, the single cookie-free action POST and the 390 px layout with a 120-character device name. Live delivery with the tab closed remains a manual acceptance check.

### Self-review against docs/CONVENTIONS.md

- Checked exact browser calls, HTTP methods, request counts and stored device identity across unchanged reloads, replacement, revocation and retries. Removing the fingerprint guard produced the unexpected reload POST.
- Ran the new regression cases against the earlier behavior. They exposed the missing unsubscribe, stale Settings rows, navigation before focus, missing worker lifetime hooks and untagged follow-ups.
- Reviewed same-origin click destinations, cookie-free action requests and the use of synthetic data in tests and screenshots. Ran `git diff --check` across the round and checked the added text for private paths and credentials.
