# Review round 2 of PR #19 by Claude Opus 5.5

## Scope

This round covers the commits after the round-1 reviews commit `c752cba`, from `cda1594` to `9592e2d` (head):
- 15 files changed: `push.ts`, `Settings.tsx`, `Workspace.tsx`, `sw/logic.ts` and `sw/worker.ts`;
- new tests in `Workspace.push.test.tsx` and `sw/worker.test.ts`, plus extended Settings, Workspace and logic tests;
- one added i18n key, an updated Chromium check, regenerated screenshots, and the REPORT's "Fix round 1" section.

I did not re-review code that was unchanged since round 1.

## Status of previous findings and brief items

| Item | Status | Evidence |
| --- | --- | --- |
| **Brief 1 / Claude I1 / Gemini I1**: stale or mismatched subscription reused | **Resolved** | See below. |
| **Brief 2 / Gemini I3 / Claude M4**: POST on every load, sync untested | **Resolved** | See below. |
| **Brief 3 / Gemini I2**: Settings reconciliation | **Resolved** | See below. |
| **Brief 4 / Claude M1 / Gemini m-1**: click flow | **Resolved** | See below. |
| **Brief 5 / Claude M2**: lifecycle | **Resolved** | See below. |
| **Brief 6 / Claude M3**: testability | **Resolved** | See below. |
| **Brief 7 / Claude M5**: follow-up tag | **Resolved** | See below. |
| **Brief 8 / Gemini m-2**: accessibility | **Resolved** | See below. |
| Gemini m-3 (first two bullets) | Deferred to issue #17, as the brief allowed | — |

### Brief 1: stale or mismatched subscription reused

`push.ts:subscribe()` now:
- decodes the base64url VAPID key into bytes and compares it byte-for-byte with `options.applicationServerKey`;
- calls `unsubscribe()` and then subscribes fresh when the keys differ, or when there is no saved device for this user (`!previous`).

When the saved row is missing from the server list, `Workspace.sync()` calls `discardDevice(user, reg)`, which forgets the entry and unsubscribes the browser.

Tests:
- `Workspace.push.test.tsx`, case `VAPID`: one unsubscribe, one subscribe, one POST, then one DELETE of the replaced row.
- `Workspace.push.test.tsx`, "discards the browser subscription once…": one unsubscribe, zero POSTs.
- `Settings.test.tsx`, "replaces the browser subscription for a rotated key / forgotten device": exact unsubscribe, subscribe and request counts.

### Brief 2: no needless POST on load

A SHA-256 fingerprint of the endpoint, `p256dh` and `auth` is now stored with the device record. `subscribe()` skips the POST only when all three hold:
- the browser subscription was reused;
- the caller passed `unchangedRow`;
- the fingerprint matches.

A `pushsubscriptionchange` message calls `refresh(true)`, which always POSTs.

Tests:
- An unchanged reload sends 0 POSTs. A worker change message sends exactly one POST.
- A change to the endpoint, `p256dh`, `auth` or VAPID key, a missing subscription, or a legacy record without a fingerprint each sends exactly one POST and one DELETE of the replaced row.
- `pushError` is cleared after a later sync succeeds (tested).

### Brief 3: Settings reconciliation

- `current` is now React state. `load()` reconciles it against the server list and calls `discardDevice` when the saved row is absent.
- `sendTest()` drops rows whose outcome is `gone`. If this browser's row is `gone`, it clears `current` and discards the device.
- A `deviceRevision` prop makes Settings reload after Workspace changes the device id.
- Tests cover a missing device (with and without a registration) and gone test recipients (with this browser gone and not gone).

### Brief 4: click flow

- `worker.ts:open()` calls `focus().catch(() => undefined)` before `navigate()`.
- A failed body click returns silently, with no follow-up and no close.
- The `stale` follow-up now uses the sanitised `url`.
- `logic.test.ts` covers the sanitised stale path with `//evil.example → /`.
- `worker.test.ts` asserts focus is called before navigate, even when focus rejects.

### Brief 5: lifecycle

- `install → waitUntil(skipWaiting())` and `activate → waitUntil(clients.claim())` are added, with the requested comment.
- Tested in `worker.test.ts`.

### Brief 6: testability

- `handleClick` now lives in `sw/logic.ts`.
- The tests cover seven responses: `handled`, `{status:'already_handled'}`, `{status:'stale'}`, `needs_app`, 401, network rejection and a non-JSON body.
- For each one they assert exactly one POST with `credentials: 'omit'` and `redirect: 'error'`, and that the notification closes only on success.

### Brief 7: follow-up tag

- `show` is wrapped to add `tag: notification.tag + ':status'`.
- A test asserts that two failures both use `reminder:demo:status`.

### Brief 8: accessibility

- The Remove button's visible text is "Remove", and its `aria-label` carries the device name.
- The Settings button gets `aria-current` when active.
- The "Task not found." view has an `<h1>`.
- List items no longer get `aria-current` while that view is shown.
- The i18n key test now includes `Settings.tsx` and `push.*` keys.
- The Chromium check asserts no horizontal overflow with a 120-character device name at 390 px.

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**N1. With two accounts in one browser profile, `discardDevice()` can unsubscribe the other account's live subscription.**
- Location: `apps/web/src/push.ts:68-71`, called from `Workspace.tsx:48` and `Settings.tsx:45`.
- `unsubscribeBrowser()` removes whatever subscription the browser currently holds, without checking that it belongs to the user being discarded.
- The browser holds one push subscription per origin, but the server moves an endpoint to whoever posts it last (`subscriptions.ts`: it revokes the other user's active row).

Failure sequence:
1. User B enables on the same browser. Because B has no saved record, this unsubscribes and re-subscribes, creating endpoint E2.
2. User A loads the app. A's fingerprint no longer matches, so A posts E2 and the server revokes B's row.
3. User B loads again. B's row is missing, so `discardDevice` unsubscribes E2.
4. A's next reminder now gets `gone` and silently stops.

In round 1, B's load only removed the localStorage entry, so A kept working. This is single-user today and an unusual setup, so it is MINOR.

Fix: in `discardDevice`, unsubscribe only when the current browser subscription's fingerprint equals `device(user)?.fingerprint`, read before calling `forgetDevice`. Otherwise just forget the local entry. Add one Workspace test where the saved fingerprint differs: the device is forgotten, and `unsubscribe` is called 0 times.

**N2. A focused window can be left unused.**
- Location: `apps/web/src/sw/worker.ts:22-27`.
- `open()` focuses each same-origin window before calling `navigate()`.
- If `navigate()` rejects (for example, a window not controlled by the worker before `claim()` finishes), that window is left focused and a new window is opened as well.
- `clients.claim()` now makes this rare, so it is cosmetic.

Optional fix: prefer windows where `client.focused` or control by this worker holds, or try focus and navigate on the first same-origin window only before falling back to `openWindow`.

## What I verified

- Read `git diff c752cba..HEAD` in full for all production and test files.
- Cross-checked the server upsert semantics in `apps/server/src/push/subscriptions.ts`: on an endpoint conflict, the other user's row is revoked.
- Checked the generic fallback notification: it has no tag and no actions, so it never produces a `:status` follow-up.
- Checked lock nesting: no locked operation calls `withDeviceLock` again, so neither the `navigator.locks` path nor the fallback queue can deadlock.
- Checked that the key comparison handles unpadded base64url: a 65-byte key is 87 characters, which `atob` accepts.
- Ran `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Settings.test.tsx src/Workspace.push.test.tsx src/sw/logic.test.ts src/sw/worker.test.ts`: 4 files, 48 tests passed.
- `git diff --check c752cba..HEAD`: clean.
- Grepped the diff for `file://`, home paths and private IPs: none found.
- The REPORT contains a "Fix round 1" section.
- Per the verification policy, I did not run the full suite, `nix flake check`, smoke or e2e. `.review-evidence.md` records the quality build passing at head `9592e2d`.

VERDICT: APPROVE
