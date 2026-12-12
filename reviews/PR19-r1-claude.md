# Review of PR #19 by Claude Opus 5.5

## Summary

This PR adds a minimal root service worker (`/sw.js`, IIFE, no fetch handler, no precache), served with `Cache-Control: no-cache`. It also adds push payload rendering with compact-action selection and a generic fallback, cookie-free notification action POSTs, sanitised same-origin navigation, subscription registration and sync, a Settings panel, `/tasks/:id` deep links with a neutral "Task not found." state, and a headless Chromium check.

The core security properties hold:
- Tokens and titles are never logged.
- The action POST uses `credentials: 'omit'` and `redirect: 'error'`.
- `already_handled`, `stale` and `needs_app` are handled. `needs_app` URLs from the server are re-sanitised.
- Non-OK responses and network errors keep the original notification and show a follow-up. Nothing is lost silently.
- URL sanitisation rejects `//host`, backslash, `javascript:` and absolute foreign origins.
- The session-expiry deep link survives login through `redirect_to`.

Every explicitly listed test case in the brief is present.

One gap matters for reliable reminders. The subscription lifecycle reuses any existing browser subscription without checking it, so a VAPID key rotation or an endpoint the server marked `gone` cannot be recovered by the normal "Enable" or sync paths. The remaining findings are minor robustness and test-coverage items.

## Findings

### BLOCKING

None.

### IMPORTANT

**I1. `subscribe()` reuses a stale or mismatched browser subscription. VAPID rotation and `gone` endpoints are never repaired.** `apps/web/src/push.ts:55-57`, `apps/web/src/Workspace.tsx:40-47`

`subscribe()` posts whatever `manager.getSubscription()` returns. It never checks two things:
- (a) whether `subscription.options.applicationServerKey` matches the current `publicKey` from `/push/config`;
- (b) whether that endpoint was already revoked by the server.

Two concrete failure scenarios:
- **Key rotation.** An operator regenerates VAPID keys. On every load, `sync()` re-posts the old subscription, which is bound to the old key. The push service rejects each send with 403. That counts as `failed`, not `gone`, so the row stays active and reminders stop silently. Pressing "Save device name" re-posts the same broken subscription. Only "Disable" then "Enable" recovers.
- **Gone endpoint.** A send returns 404/410, so the server revokes the row. On the next load, `sync()` sees the saved id missing from the list and calls `forgetDevice()` silently, with no message and no browser unsubscribe. When the user presses "Enable" again, `getSubscription()` returns the same dead endpoint. The server creates a fresh active row for it, and the next send is `gone` again. The user cannot get out of this loop without clearing site data.

The brief asks to "re-subscribe/sync when the browser subscription changed", and both cases are such a change.

Fix:
- In `subscribe()`, compare `subscription.options.applicationServerKey` (as bytes) with the decoded `key`. On mismatch, call `unsubscribe()` and then `manager.subscribe(...)`.
- When there is no saved device for this user (a fresh enable after a forget), unsubscribe any existing browser subscription before subscribing.
- In `sync()`, when the saved row has disappeared from the server, unsubscribe the browser subscription too, not just the localStorage entry, and ideally show a status message.
- Add Settings/Workspace tests for the key-mismatch and forgotten-device paths, including exact request counts.

### MINOR

**M1. Notification click navigates before focusing.** `apps/web/src/sw/worker.ts:21-24`

`client.navigate()` is awaited first, then `focus()`. The browser only allows focusing a window for a limited time after a notification click. A slow full-page navigation can push `focus()` past that window. When `focus()` throws, the outer `catch` shows the "Could not apply the action" notification for a plain body click that actually worked. Separately, the full navigation discards unsaved edits in the open tab.

Fix: call `focus()` first, then navigate. Better still, `postMessage` the path to an already-open client and route inside the app; keep `navigate()` or `openWindow()` as the fallback.

**M2. No `install`/`activate` lifecycle handling.** `apps/web/src/sw/worker.ts`

There is no `skipWaiting()` or `clients.claim()`:
- After the first registration, the open tab stays uncontrolled until it reloads. `client.navigate()` rejects for uncontrolled clients, so a click opens a duplicate window instead of reusing the tab.
- A fixed worker stays in "waiting" until every BrinkeTask tab is closed. A long-lived pinned tab can keep an old push handler running indefinitely.

The worker has no fetch handler or cache, so claiming immediately is safe.

Fix: add `install → skipWaiting()` and `activate → event.waitUntil(clients.claim())`.

**M3. The service worker event handlers have no unit tests.** `apps/web/src/sw/worker.ts:29-61`

The pure functions are tested. However, the policy that matters most lives only in the `notificationclick` handler and is covered only by the happy-path Chromium script:
- `credentials: 'omit'`;
- exactly one POST per click;
- close only on success;
- a follow-up notification on non-OK or network errors;
- an `open` on `needs_app`.

Fix: move the click logic into `logic.ts`, e.g. `handleClick({ action, data }, deps: { fetch, show, open, close })`. Test it with mocked `fetch` for `handled`, `already_handled`, `stale`, `needs_app`, 401, rejection and a non-JSON body, asserting exact call counts.

**M4. The subscription sync in Workspace is untested.** `apps/web/src/Workspace.tsx:33-77`

The Workspace tests run without `navigator.serviceWorker`, so `push.supported()` is false and the sync effect never runs. None of these paths has a test:
- re-post on load;
- re-post on the `pushsubscriptionchange` message;
- `forgetDevice` when the server row is gone;
- revoking the previous row when the id changes.

Fix: add a test with a stubbed `serviceWorker`, `PushManager` and `Notification` that asserts the exact requests for each path.

**M5. Follow-up notifications have no `tag`.** `apps/web/src/sw/worker.ts:47-57`

Repeated failures or stale clicks stack separate "Could not apply…" notifications.

Fix: tag them from the original notification, e.g. `tag: event.notification.tag + ':status'`, so each new one replaces the last.

## What I verified

- `git diff origin/main...HEAD`: read the whole diff. That covers the server static handler and test, `push.ts`, `sw/logic.ts`, `sw/worker.ts`, `Settings.tsx`, the Workspace/TaskList deep link, `en.json`, `vite.config.ts`, the Chromium check script and the REPORT. I cross-checked against `docs/api.md` (all action outcomes are `200` bodies; 401 means invalid or expired token), `apps/web/src/App.tsx` (`onExpired` is a stable `useCallback`; login keeps `redirect_to`) and the scheduler tag scheme (`reminder:<jobId>`).
- `nix develop -c pnpm --filter @brinketask/web build`: passed. `dist/sw.js` is emitted at the root, un-hashed, as a classic IIFE with no `import` statements, and the main bundle references `sw.js`. A chunk-size warning was the only output of note.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Settings.test.tsx src/sw/logic.test.ts src/Workspace.test.tsx`: 3 files, 108 tests passed.
- Checked the brief's acceptance criteria:
  - SW handlers: met (fallback, compact actions, `waitUntil`, cookie-free POST, every outcome handled, sanitised navigation, no logging).
  - Registration, subscription, `configured: false` and unsupported browsers: met, except the resubscribe gap in I1.
  - Settings: met (permission states with denied instructions, enable/disable calling both browser unsubscribe and DELETE, device list with delete, test-send counts). There was no existing time-zone control to move.
  - Deep link and "Task not found.": met.
  - i18n and live regions: met (`role="status"` and `role="alert"`, labelled input, shadcn button sizes ≥ 24 px).
  - Tests: met for the cases the brief lists.
  - Browser check and screenshots: present. The REPORT says plainly that it did not test live provider delivery.
- Did not run the full suite, `nix flake check`, smoke or e2e, per the verification policy. `.review-evidence.md` records the quality build passing at head `e396622`.

VERDICT: CHANGES_REQUESTED
