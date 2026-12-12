# Review of PR #19 by Gemini

## Summary

PR #19 implements the Web Push client and Service Worker vertical slice (`tasks/P1-T4c-service-worker-push.md`): a minimal root Service Worker (`/sw.js`) served with `Cache-Control: no-cache`, payload validation via the shared `@brinketask/core` Zod schemas, cookie-free notification action POSTs, safe same-origin URL handling, push subscription management in a new Settings screen, `/tasks/:id` deep linking, and a headless Chromium verification script with desktop/mobile screenshots.

The security fundamentals in the Service Worker are solid: no offline caching or `fetch` handler, no token or task title logging, `credentials: 'omit'` and `redirect: 'error'` on `POST /api/v1/notification-actions`, exact single POST per action click, and safe URL normalization against `//evil.example`, `javascript:`, backslashes, control characters, dot segments (`/.//`, `/%2e%2e//`), and foreign origins.

However, there are three **IMPORTANT** lifecycle bugs in subscription recovery, VAPID key rotation, Settings state reconciliation, and repeated page-load syncing that should be fixed before merge, along with a few minor polish and test-coverage items.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **`apps/web/src/push.ts:48-58` — `subscribe()` blindly reuses any existing browser `PushSubscription`, breaking recovery from `410 Gone` and VAPID key rotation.**
   - `subscribe()` does `(await manager.getSubscription()) ?? (await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))`.
   - **410 Gone recovery loop:** When a push provider returns `404`/`410`, the server revokes the DB row (`apps/server/src/push/subscriptions.ts:215-222`). On the next page load, `apps/web/src/Workspace.tsx:47` sees `saved.id` is gone and calls `push.forgetDevice(profile.id)` without unsubscribing the dead browser `PushSubscription`. When the user then clicks **Enable notifications** in Settings, `subscribe()` gets the same dead `PushSubscription` back from `manager.getSubscription()` and re-POSTs the dead `410 Gone` endpoint instead of minting a fresh subscription.
   - **VAPID key rotation:** If the server rotates its VAPID key, `manager.getSubscription()` still returns the subscription bound to the previous `applicationServerKey`, and `subscribe()` reuses it without comparing `existing.options.applicationServerKey` against `key`. Push deliveries then fail authentication indefinitely.
   - **Fix:** Decode the base64url VAPID `key` to a `Uint8Array` (also avoiding `DOMString` edge cases in older Push API implementations), compare it byte-for-byte with `existing.options.applicationServerKey`, and call `await existing.unsubscribe()` before `manager.subscribe({ userVisibleOnly: true, applicationServerKey })` whenever the key differs **or** `!previous` (freshly enabling a device that is no longer locally tracked as active). Also unsubscribe the browser subscription when `Workspace.sync()` discovers `saved.id` was revoked on the server. Add unit tests for both VAPID key mismatch and re-enabling after a forgotten/revoked subscription.

2. **`apps/web/src/Settings.tsx:29,33-41,155-163` — Settings displays stale device state after remote/410 revocation and ignores `gone` results from "Send test notification".**
   - `current` is read directly from `localStorage` (`const current = push.device(user)?.id`) on render without reconciling it against the authoritative server list `list` in `load()` or keeping it in React state.
   - If this device was revoked remotely or via `410 Gone`, opening `/settings` renders **Save device name** and **Disable on this device** right above **No subscribed devices.** Even when `Workspace.tsx`'s `sync()` calls `push.forgetDevice(profile.id)` in the background, `Settings` does not re-render because `localStorage` is not reactive.
   - Clicking **Send test notification** (`Settings.tsx:158-160`) only renders the summary counts and ignores `result.results` entries with `outcome === 'gone'`, even though the server has already revoked those rows (`apps/server/src/push/subscriptions.ts:269`). Revoked devices remain displayed in "Subscribed devices" (and "Disable on this device" stays shown if this browser was `gone`).
   - **Fix:** Store `current` in React state reconciled against `list` in `load()` (forgetting local storage and clearing state when `current` is absent from `list`), and after `push.testPush()`, filter out any `subscriptionId` whose `outcome === 'gone'` from `rows` and clear/forget/unsubscribe `current` if this browser's subscription was `gone`. Add unit tests in `apps/web/src/Settings.test.tsx` covering both cases.

3. **`apps/web/src/Workspace.tsx:38-48` — `sync()` unconditionally POSTs `/api/v1/push/subscriptions` on every authenticated page load, resetting server `failureCount` and lacking test coverage.**
   - On every mount of `Workspace`, `ready.then(() => refresh())` calls `sync()`, which calls `push.subscribe(...)` whenever `saved.id` is present in `subscriptions`, even if the browser subscription has not changed.
   - On the server (`apps/server/src/push/subscriptions.ts:110`), every `POST /api/v1/push/subscriptions` upsert executes `failureCount: 0`, so merely loading the app silently clears accumulated push delivery failures on the active subscription (and performs an unnecessary DB write on every page load).
   - Additionally, `Workspace.tsx`'s SW registration, `sync()`, and `pushsubscriptionchange` message listener currently have no automated unit tests.
   - **Fix:** Only re-POST from `sync()` when the subscription actually needs syncing (e.g., `pushsubscriptionchange` fired, `manager.getSubscription()` is `null`, the VAPID `applicationServerKey` changed, or the current endpoint/keys fingerprint differs from what was last synced). Add unit tests covering unchanged reload (no `POST /push/subscriptions`) and `pushsubscriptionchange` / rotated subscription re-POST with exact request counts.

### MINOR

1. **`apps/web/src/sw/worker.ts:21-25,34,46-58` — `focus()` rejection after navigation or body-click failure triggers action-failure notification.**
   - In `open()`, if `client.navigate(url)` succeeds and `await navigated.focus()` rejects (for example, if transient activation expired after the `needs_app` network round-trip), execution enters `catch`, leaves the original notification open, and displays `"Could not apply the action. Open the app to continue."` even though navigation succeeded. Similarly, a failed body click (`!event.action`) displays action-specific failure copy.
   - Line 49 (`stale` follow-up notification) passes raw `data?.url` instead of `safePath(data?.url, origin)` (unlike line 56), though `open()` still sanitizes on click.
   - **Fix:** Guard `await navigated.focus().catch(() => undefined)`, handle `!event.action` separately from action POST errors, and sanitize `data?.url` on line 49 for consistency.

2. **`apps/web/src/Settings.tsx:144-154` & `apps/web/src/Workspace.tsx:141,157-166,187-189` — Accessibility and mobile overflow polish.**
   - `Settings.tsx:146-152`: `<Button>` uses `whitespace-nowrap shrink-0` (from `apps/web/src/components/ui/button.tsx:6`) while rendering `Remove {device}` visibly; because `deviceLabel` can be up to 120 characters (`MAX_DEVICE_LABEL_LENGTH`), longer device names will overflow a 390 px mobile viewport horizontally. Rendering concise visible text (e.g., `Remove`) with `aria-label={t('push.remove', { device: ... })}` keeps the accessible name intact without overflowing.
   - `Workspace.tsx:157-166`: The sidebar **Settings** button lacks `aria-current={settings ? 'page' : undefined}` and active highlight styling, and list items (`Workspace.tsx:141`) retain `aria-current="page"` when `missing` (`Task not found.`) is displayed.
   - `Workspace.tsx:187-189`: The `missing` view `<main>` has no `<h1>` heading (unlike all other `<main>` views).
   - `Workspace.tsx:53`: `pushError` in the sidebar footer is never cleared back to `false` if a subsequent `sync()` succeeds.

3. **`apps/web/src/Settings.test.tsx`, `apps/web/src/Workspace.test.tsx:435-507`, `apps/web/src/sw/logic.test.ts:44-46` — Minor test gaps.**
   - `Settings.test.tsx` does not test removing a *different* device (verifying `sub.unsubscribe()` is not called for non-current devices) or user denial from `default` permission.
   - `Workspace.test.tsx:435-507` (translation key resolution check) does not include `Settings.tsx` or the `push.*` namespace.
   - `sw/logic.test.ts:44-46` passes `{ status, taskId: id, action: 'complete' }` for `already_handled` and `stale` rather than the exact server response objects `{ status: 'already_handled' }` and `{ status: 'stale' }`.

## What Was Verified

- **Evidence reviewed (`.review-evidence.md`):** `nix build .#checks.x86_64-linux.quality` exited `0` (typecheck, lint, 422 core + 114 web + 344 server tests including Postgres integration, and build); headless Chromium check passed; diff hygiene clean.
- **Commands executed:**
  - `git status -s && git log --oneline origin/main..HEAD && git diff --stat origin/main...HEAD` — verified 5 Conventional Commits on `p1/web-push`, 18 files changed (`963 insertions, 9 deletions`), ~540 changed production lines excluding tests, scripts, screenshots, and report; `packages/core` untouched and `apps/server` limited to `Cache-Control: no-cache` on `/sw.js` plus test.
  - `git diff --check origin/main...HEAD && git diff --numstat origin/main...HEAD` — exit `0`, no whitespace errors.
  - Diff grep scan for `file://`, home paths, private IPs, private keys, and `console.*` — clean across all production files and docs (only expected `console.log`/`console.error` in `dev/testenv/check-web-push.mjs` and existing fixture in `apps/server/src/app.test.ts`).
  - Targeted Node script testing `safePath` from `apps/web/src/sw/logic.ts` against 20 edge cases (`//evil.example`, `///evil.example`, `/\evil.example`, `/\t/evil.example`, `/\n/evil.example`, `/.//evil.example`, `/a/..//evil.example`, `/%2e%2e//evil.example`, `/.%2e//evil.example`, `/%2e.//evil.example`, `/a/%2e%2e//evil.example`, `/\r\n/evil.example`, `javascript:alert(1)`, foreign and same-origin absolute URLs, valid relative paths with query/hash) — all unsafe inputs normalized to `'/'` and all outputs re-parsed to the same origin.
  - Inspected every changed source/test/config file, `tasks/P1-T4c-service-worker-push.md`, `tasks/P1-T4c-service-worker-push.REPORT.md`, `apps/server/src/push/*`, `packages/core/src/push-schemas.ts`, and both Settings screenshots (`design/shots/impl/settings-desktop.png` and `design/shots/impl/settings-mobile.png`).

VERDICT: CHANGES_REQUESTED
