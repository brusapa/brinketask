# P1-T4c: Service worker, push subscription, notification actions, settings

Phase 1, task 4c of the Phase 1a vertical slice (T4a shell and T4b recurrence/reminders UI are merged). Branch
`p1/web-push` from `main`. Implementer GPT-6.2 Astra (codex); critical (reminders/push) -> reviewers Claude + Gemini.
The server push API (P1-T3) is already merged: the server and `packages/core` are NOT modified unless a real bug blocks
the task (then document it in the report and make the smallest fix with a test).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.5-5.6,
`DECISIONS.md`, `docs/api.md` (section "Web Push & Notification Actions"), `packages/core/src/push-schemas.ts`
(payload and action schemas; reuse them, never redefine), `apps/server/src/push/payload.ts` (what the server sends),
`apps/server/src/app.ts` (how the SPA and static files are served: the service worker must be served from the origin
root with scope `/`, correct JS content type, and no long-lived cache), existing `apps/web/src/*`.
Write everything in English. No secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **Service worker** (`apps/web/src/sw/` or similar, built by Vite to a stable, un-hashed path such as `/sw.js`,
   scope `/`; verify that the server serves it with `Cache-Control: no-cache`, adjust the server static handler only if
   needed, with a test). Minimal: NO offline caching, NO precache. Handlers:
   - `push`: parse the payload with the core Zod schema (invalid payload -> show a generic fallback notification, never throw);
     `showNotification(title, { body, tag, data: { taskId, token, url }, actions })` using `payload.actions`
     (or `compactActions` when the platform's `Notification.maxActions` is < 4). Always show a notification
     (a silent push is penalised by browsers).
   - `notificationclick` with an action: `POST /api/v1/notification-actions` `{ token, action }` (cookie-free,
     `fetch` with `credentials: 'omit'`); handle each response: `ok`, `already_handled`, `stale`, `needs_app`
     (open the task URL instead), 401 and network errors (keep the notification open or show a short "could not
     apply, open the app" notification; never lose the action silently). Use `event.waitUntil`.
   - `notificationclick` without an action: focus an existing client and navigate to `data.url`, else `clients.openWindow`.
     Only same-origin relative URLs are allowed; reject anything else.
   - Never put the token or task title into logs.
2. **Registration + subscription** in the app: register the SW after login; helper to subscribe via
   `pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })` using `GET /api/v1/push/config`
   (`configured: false` -> explain that push is not configured, no subscribe button); `POST /api/v1/push/subscriptions`
   with a device label (editable, default from the user agent); re-subscribe/sync when the browser subscription changed
   (`pushsubscriptionchange` in the SW notifies clients; the page re-posts). Unsupported browsers
   (no `serviceWorker`/`PushManager`/`Notification`) show a clear message.
3. **Settings screen** (route/panel reachable from the shell): permission status (default / granted / denied with
   instructions for denied), enable/disable notifications on this device (disable = unsubscribe in the browser AND
   `DELETE /push/subscriptions/:id`), list of the user's subscribed devices with delete, "Send test notification"
   (`POST /push/test`, show attempted/accepted/failed/gone), and the existing time zone setting if the shell already
   has one (do not duplicate it).
4. **Deep link**: opening `/tasks/:id` (from a notification click) selects that task in the workspace; unknown/foreign id
   shows a neutral "task not found" message.
5. **Accessibility/i18n**: all strings in `en.json` (ICU), labelled controls, errors/status in live regions, targets
   >= 24 px, light/dark.
6. **Tests** (vitest, fixed clocks, mocked `fetch`): the SW logic must be written as pure functions + thin event
   handlers so it is unit-testable without a browser (payload -> notification options; action response -> outcome;
   URL sanitisation incl. `//evil.example`, `javascript:`, absolute foreign origin). Settings tests: every permission
   state, subscribe happy path (exact request bodies), `push_not_configured`, 401, unsubscribe calls both
   browser and API, test-notification result rendering, unsupported browser. Exact request counts.
7. **Browser check**: build the app and verify in headless Chromium (Playwright is available via `nix develop`) that
   the SW registers and a synthetic `push` event shows a notification with the expected actions and that
   `notificationclick` for `complete` issues exactly one `POST /api/v1/notification-actions` with the token. If a real
   push cannot be exercised, say so in the report; do NOT claim it. Screenshots of Settings (desktop light, mobile)
   under `design/shots/impl/` (synthetic data only). The manual "push with the tab closed" acceptance remains Bruno's.
8. **Report** `tasks/P1-T4c-service-worker-push.REPORT.md`: built, commands + results, deviations, and a
   "self-review against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, lint, `pnpm --filter @brinketask/web test` and build pass; `nix build .#checks.x86_64-linux.quality`
passes (Node exit 139 is hardware noise, retry once; if the lockfile changes update `pnpmDeps` in `nix/package.nix`).
Diff focused (< ~1500 changed lines excluding tests, lockfile, screenshots). Small Conventional Commits. Do not push
or merge.
