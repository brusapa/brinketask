# P1-T14b: Playwright E2E of the main flows (fixed clock) and Section 8 gap audit — Report

Branch: `p1/e2e-main-flows`

## What was built

### 1. Playwright E2E suite (`dev/testenv/e2e/`)
- **`dev/testenv/e2e/helpers.ts`**, **`dev/testenv/e2e/alice-login-helper.mjs`**, **`dev/testenv/e2e/check-artifact-hygiene.mjs`**, & **`dev/testenv/e2e/login.spec.ts`**:
  - Extracted shared real-OIDC Pocket ID helpers (`signInToPocketId`, `loginToApp`, `loginAsAlice`), authenticated API helpers, `CleanupTracker` (snapshots Alice's pre-existing profile preferences before the first mutation, restores them using the latest `version`, accepts `404` only for resources a spec intentionally deleted, attempts every cleanup step, and throws an aggregated error on any unexpected status or request failure), and `findMidnightZonePair` / `addCivilDays` using `Temporal.PlainDate` + `Temporal.Instant` (no `Date` calendar arithmetic).
  - `aliceSessionCookie` (worker-scoped fixture backed by `alice-login-helper.mjs` in an isolated child process outside Playwright's artifact recorder) performs one real OIDC login per worker, enforces `trace`/`screenshot`/`video: 'off'` via a fail-closed guard (`assertArtifactCaptureDisabled`, reinforced by `playwright.config.ts` defaults and per-spec `test.use(...)` plus a `recordVideo` guard in `loginAsAlice`), injects only `__Host-brinketask-session` into each spec's fresh `BrowserContext`, and revokes the session in worker teardown via `revokeSessionCookie` (`POST /auth/logout` -> `204`, `GET /api/v1/me` -> `401`).
  - `login.spec.ts` disables retained browser artifacts (`trace`/`screenshot`/`video: 'off'`) and runs both `alice` and `bob` through the shared `runLoginCallbackFlow` helper in `helpers.ts`, which captures any issued `__Host-brinketask-session` value from `/auth/callback`'s `Set-Cookie` header before asserting status or cookie attributes, keeps raw headers and cookie values out of all assertion diagnostics (projecting only non-secret browser-jar attributes), and revokes captured or origin-scoped sessions in `finally` before closing the context (`docs/CONVENTIONS.md §7`). `signInToPocketId` catches navigation/redemption errors, leaves any partial login page (`about:blank`), and raises sanitized errors without the original URL or cause.
  - `check-artifact-hygiene.mjs` (run automatically by `dev/testenv/e2e.sh` and runnable standalone inside `nix develop`) verifies with a negative control + forced failures under the real `playwright.config.ts` and `helpers.ts` that zero `.zip`/screenshot/video artifacts are retained and zero synthetic session cookies or one-time login URLs leak into retained artifacts or output, and tests the `--trace on` / `recordVideo` fail-closed guards, `revokeSessionCookie`, origin-scoped `revokeContextSessionCookie`, and the shared `runLoginCallbackFlow` across stored and browser-rejected callback cookie failures.
- **`apps/server/src/test/e2e-clock-server.ts`**, **`dev/testenv/e2e/clock-harness.ts`**, & **`dev/testenv/e2e/midnight-clock.spec.ts`** (server clock test hook):
  - **Existing server clock hook documented:** `apps/server/src/main.ts` does not expose a runtime clock override; the existing server clock injection hook is `createApp({ nowInstant })` together with `ReminderScheduler({ now })`.
  - Added test-only `apps/server/src/test/e2e-clock-server.ts` (never imported by `src/main.ts` or bundled into `dist/main.js` / OCI images) and shared `dev/testenv/e2e/clock-harness.ts` running `createApp({ nowInstant })` against a throwaway PostgreSQL 18 cluster, the built `apps/web/dist` SPA, `FakeIdp`, and `FakePushServer`, controlled via JSON lines on `stdin` (`setNow`, `authorize`, `runSchedulerTick`, `getPushPayloads`, `resetPush`).
  - `midnight-clock.spec.ts` synchronizes Playwright's `page.clock` API with the server's `nowInstant` hook to advance `Europe/Madrid` from `2026-06-15 23:55` to `2026-06-16 00:05` across midnight (verifying Today, Overdue, Tomorrow, Next 7 Days, and dated subtasks with parent references), then exercises a subscribed device, `Send test notification` (`Attempted 1, accepted 1, failed 0, gone 0.` with RFC 8291 `aes128gcm` payload decryption), a scheduled reminder delivery tick, and the Settings Notification Report (`Pass · 1 of 1 eligible (100%)`).
- **Live Podman pod specs (`http://localhost:8080` + Pocket ID `http://localhost:1411`):**
  - `dev/testenv/e2e/organization.spec.ts`: folder/list/tag CRUD, Inbox immutability, keyboard `Move up` and pointer `dragTo` reordering, task move between lists via detail panel, folder delete detaching lists, list delete soft-deleting tasks, and tag delete detaching from tasks.
  - `dev/testenv/e2e/tasks-detail.spec.ts`: fixed Playwright clock for title, description, priority, `allday` vs `datetime` dates, pinned IANA time zone, recurrence editor (Monthly day 31, Custom interval/weekdays/count + exact saved `BYDAY=MO,WE`, preview), reminders (add, remove, 5-reminder cap, date-type change warnings, clearing date removes recurrence & reminders), optimistic-concurrency `409` reload, subtasks & checklist display, and non-recurring parent "Complete subtasks too?" `No`/`Yes` prompt; plus a dedicated fixed-server-clock test via `ClockHarness` (`2026-06-15T10:00:00Z`) exercising `Skip occurrence` and asserting the exact next occurrence (`2027-02-08`), `open` status, `occurrenceCount = 1`, and saved `BYDAY=MO,WE` weekdays independent of the real date.
  - `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts`: fixed Playwright clock (`2026-06-15T10:00:00Z`); Quick Add chips (`#tag`, `!high`, `^List`, `tomorrow 14:30`), dismissing a chip restores raw text, list override, unknown tokens remain plain text; Search across title, description, and checklist; keyboard shortcuts (`/`, `Esc`, `ArrowDown`, `ArrowUp`).
  - `dev/testenv/e2e/trash-restore-undo-completed.spec.ts`: Undo complete (non-recurring and recurring with `Next: <date>` toast), Completed view (one-off + recurring badge + opening detail), soft-delete (trash) + Undo restore (`POST /api/v1/tasks/:id/restore`), and `404` / "Task not found." after deletion.
  - `dev/testenv/e2e/preferences-notifications.spec.ts`: browser time zone notice (`Switch to America/New_York?` with `Keep` persistence across reload and `Switch`), Preferences (time zone, week start, date format, 12h/24h clock, default all-day reminder time, System/Light/Dark theme), Notification settings controls (without sending a live test push to existing devices; actual push send + payload verification lives in `midnight-clock.spec.ts`), and Notification Report range switching.
  - `dev/testenv/e2e/smart-lists-live.spec.ts`: Today (Overdue + Today), Tomorrow, Next 7 Days, priority sort, dated subtasks with parent references, and civil midnight rollover across a profile time zone transition on the live Podman pod.
- **`dev/testenv/e2e.sh`** & **`dev/testenv/README.md`**: updated `e2e.sh` to build `apps/web` for the clock harness and run `check-artifact-hygiene.mjs` before running Playwright, and documented the full E2E suite, artifact hygiene check, and `createApp({ nowInstant })` clock hook in `dev/testenv/README.md`.

### 2. Automated test gaps closed
- Added the `Tomorrow` smart list view to `apps/web/src/audit-fixture.test-data.ts`, `apps/web/src/accessibility.test.tsx` (light & dark jsdom axe-core audits, bringing `apps/web` to 271 tests), and `apps/web/scripts/accessibility.mjs` (Chromium contrast + >= 24 px target audit across light/dark themes and 1280/390 px viewports).
- Added a targeted PostgreSQL integration test in `apps/server/src/tasks/tasks.integration.test.ts` covering SPEC §5.5 `trigger_type` (`time` | `location` | `wifi` schema support, `23514` constraint rejection for unsupported values, API time-only input rejection, clean task reads, and time-only `reminder_jobs` scheduling on task and zone updates; bringing `apps/server` to 414 tests).

## Section 8 gap audit (SPEC-MVP.md §5, §8, and §9 Phase 1b exit)

| SPEC ref | Criterion | Automated test coverage | Status / Gap |
| --- | --- | --- | --- |
| §4 / §8 | OIDC Authorization Code + PKCE, discovery, state/nonce/iss/aud/sig/exp, group admission (`brinketask` -> 200, missing -> 403, no user), `__Host-` session cookie, 30 d sliding/absolute expiry, logout, CSRF `Origin`, `TRUST_PROXY`, 404 isolation | `apps/server/src/auth/auth.integration.test.ts`, `cookies.test.ts`, `expiry.test.ts`, `redirect.test.ts`, `pages.test.ts`, `tokens.test.ts`, `http/client-ip.test.ts`, `http/secure-url.test.ts`, `isolation.integration.test.ts`, `nix/tests/nixos-login.nix`, `dev/testenv/e2e/login.spec.ts` | Covered |
| §5.1 | Folders (one level), lists (name, color, manual order), immutable Inbox, per-user case-insensitive unique tags, multi-tag assignment | `packages/core/src/org-schemas.test.ts`, `sort-key.test.ts`, `apps/server/src/org/org.integration.test.ts`, `apps/web/src/OrganizationNav.test.tsx`, `dev/testenv/e2e/organization.spec.ts` | Covered |
| §5.1 | Manual order with fractional indexing: drag & drop + keyboard Move up/down (WCAG 2.5.7) for folders, lists, tasks, and checklist items | Folders & lists: `OrganizationNav.test.tsx`, `dev/testenv/e2e/organization.spec.ts`. Tasks & checklist backend: `apps/server/src/tasks/tasks.integration.test.ts` | **Product gap (UI, follow-up PR):** `TaskList.tsx` and `Detail.tsx` do not yet expose drag or Move up/down controls for tasks or checklist items |
| §5.2 | Task fields (title, description, list, priority, tags, date, recurrence, reminders, status, completed_at) | `packages/core/src/task-schemas.test.ts`, `apps/server/src/tasks/tasks.integration.test.ts`, `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/tasks-detail.spec.ts` | Covered |
| §5.2 | Subtasks (one level, own date & reminders, inherit list, move with parent, non-recurring "Complete subtasks too?" Yes/No prompt, recurring reopen without prompt, dated subtasks in smart lists with parent ref) & Checklist (text, checked, order) | Backend: `tasks.integration.test.ts`, `views.integration.test.ts`. UI display + completion prompt + smart list parent ref: `Workspace.test.tsx`, `dev/testenv/e2e/tasks-detail.spec.ts`, `smart-lists-live.spec.ts`, `midnight-clock.spec.ts` | **Product gap (UI, follow-up PR):** `Detail.tsx` renders subtasks and checklist items read-only (no UI controls to add/edit/toggle/delete subtasks or checklist items) |
| §5.2 | Soft delete (30 d purge), folder delete detaches lists, list delete soft-deletes tasks + cancels jobs, parent delete cascades subtasks, 409 edit conflict reload, 10 s Undo toast (complete & delete) | `apps/server/src/maintenance/trash-purge.integration.test.ts`, `org/org.integration.test.ts`, `tasks/tasks.integration.test.ts`, `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/organization.spec.ts`, `tasks-detail.spec.ts`, `trash-restore-undo-completed.spec.ts` | Covered |
| §5.2 | Move task between lists via menu and by dragging to the sidebar | Detail panel menu: `apps/server/src/org/org.integration.test.ts`, `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/organization.spec.ts` | **Product gap (UI, follow-up PR):** dragging a task row onto a sidebar list is not yet implemented in `TaskList.tsx`/`OrganizationNav.tsx` |
| §5.3 | Three date modes, civil date + wall-clock + optional pinned IANA zone, `due_at`, floating default, DST nonexistent (`compatible`) & ambiguous (first instant), profile zone default `Europe/Madrid`, browser zone notice ("Switch to <zone>?"), zone change recalculating pending floating jobs, per-user prefs (week start, date format, 24 h, default all-day reminder 06:00) | `packages/core/src/dates.test.ts`, `time-zone.test.ts`, `smart-lists.test.ts`, `apps/server/src/tasks/preferences.integration.test.ts`, `views.integration.test.ts`, `apps/web/src/Preferences.test.tsx`, `Workspace.test.tsx`, `dev/testenv/e2e/preferences-notifications.spec.ts`, `tasks-detail.spec.ts`, `midnight-clock.spec.ts` | Covered |
| §5.4 | TickTick recurrence (single row, append-only `task_completions`, advance date, uncheck checklist & reopen/shift subtasks, `repeat_from=due\|completion`, overdue jump, `COUNT`/`UNTIL`, Day 31 clamping without drift, presets + custom editor, rule edit restarts series, series end completes task, Undo complete with version guard & `reverted` log, Skip occurrence, Completed excludes skips & reverted) | `packages/core/src/rrule.test.ts` (94), `recurrence.test.ts` (98), `apps/server/src/tasks/tasks.integration.test.ts`, `views.integration.test.ts`, `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/tasks-detail.spec.ts`, `trash-restore-undo-completed.spec.ts` | Covered |
| §5.5 | Multiple reminders (max 5 under row lock), datetime & all-day types, civil-day `fire_at` + DST, date-type change rules, 3 retries with backoff, 404/410 revocation, snooze (+10 m, +1 h, Tomorrow) from notification & app with cross-device idempotency & stale no-op, atomic cancel/reschedule, 1 h late-delivery cutoff | `packages/core/src/reminders.test.ts` (25), `apps/server/src/tasks/tasks.integration.test.ts`, `reminder-jobs.test.ts`, `scheduler/scheduler-push.integration.test.ts` (23), `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/tasks-detail.spec.ts`, `midnight-clock.spec.ts` | Covered |
| §5.5 | Schema supports `trigger_type` = `time` \| `location` \| `wifi` (only `time` implemented) | Schema constraints `reminders_trigger_type_check` & `reminders_time_trigger_xor_check` (`apps/server/src/db/schema.ts`), response schema (`packages/core/src/task-schemas.ts`), time-only scheduling (`apps/server/src/tasks/reminder-jobs.ts`), and targeted integration test in `apps/server/src/tasks/tasks.integration.test.ts` (verifies `time`/`location`/`wifi` storage, `23514` check rejection of other values, API `unknown_field` rejection of non-time inputs, clean task reads, and 0 scheduled jobs for `location`/`wifi` on task and zone updates) | Covered |
| §5.6 | Service Worker + VAPID, multi-device subscriptions, purge on 404/410, click opens task + telemetry, action buttons (full & compact 2), cookie-free atomic action token invalidating siblings, stable `tag`, Settings (permission, devices, Send test notification), delivery log, notification report + < 60 s latency SLA | `apps/server/src/push/outbound-policy.test.ts` (73), `web-push-provider.test.ts`, `notification-report.integration.test.ts` (9), `scheduler/scheduler-push.integration.test.ts`, `apps/web/src/sw/logic.test.ts` (25), `sw/worker.test.ts` (5), `Settings.test.tsx`, `Workspace.push.test.tsx`, `NotificationReport.test.tsx`, `dev/testenv/e2e/preferences-notifications.spec.ts`, `midnight-clock.spec.ts` | Covered |
| §5.7 | 3-column desktop + stacked mobile layout; Smart lists (Today w/ Overdue, Tomorrow, Next 7 Days grouped by day, Inbox, Completed); Tag view; manual/date/priority sort | `packages/core/src/smart-lists.test.ts` (33), `apps/server/src/tasks/views.integration.test.ts` (7), `apps/web/src/Workspace.test.tsx`, `accessibility.test.tsx`, `scripts/accessibility.mjs`, `dev/testenv/e2e/smart-lists-live.spec.ts`, `midnight-clock.spec.ts`, `trash-restore-undo-completed.spec.ts` | Covered |
| §5.7 | Quick add (`#tag`, `!prio`, `^List`, bounded English date grammar, dismissible chips, unknown tokens stay text, `en` parser in `core`) | `packages/core/src/quick-add/parser.test.ts` (128), `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | Covered |
| §5.7 | Search across title, description, and checklist (Postgres FTS + trigrams) with list and date | `packages/core/src/search-schemas.test.ts`, `apps/server/src/tasks/search.integration.test.ts` (7), `apps/web/src/Search.test.tsx`, `Workspace.test.tsx`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | Covered |
| §5.7 | Keyboard shortcuts: `N`/`Q` new task, `/` search, `Esc` close panel, arrows to navigate | `/`, `Esc`, `ArrowDown`/`ArrowUp`: `apps/web/src/Workspace.test.tsx`, `scripts/accessibility.mjs`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | **Product gap (UI, follow-up PR):** `N` and `Q` global shortcuts to focus/open Quick Add are not yet implemented in `apps/web` |
| §5.8 | Theme (System/Light/Dark), semantic tokens, ICU i18n catalog completeness (`en.json`, no hardcoded text, `Intl` dates/numbers), WCAG 2.2 AA (axe-core 0 critical/serious, keyboard nav, >= 24 px targets) | `apps/web/src/i18n/catalog.test.ts`, `accessibility.test.tsx` (30 tests incl. `Tomorrow`), `scripts/accessibility.mjs` (Chromium contrast + targets in both themes & viewports), `dev/testenv/e2e/preferences-notifications.spec.ts` | Covered (gap closed by adding `Tomorrow` view to axe-core audits) |
| §8 | `core` exhaustive unit tests (fixed clock, tables); server Postgres integration + 2-user isolation on every endpoint; scheduler idempotency/restart/cancellation; Playwright E2E with fixed clock + Pocket ID; `nix flake check` | `packages/core` (595), `apps/server` (414 incl. 43-route router-enumerated `isolation.integration.test.ts`), `apps/web` (271 + Chromium `audit:a11y`), `dev/testenv/e2e/` (10 Playwright E2E tests), `nix flake check` (25 checks incl. `nixos` & `nixos-login`) | Covered |

*(Also noted from §3 / `docs/api.md`: automated `/api/v1/openapi.json` generation remains tracked as a separate follow-up.)*

### Items not testable automatically (for Bruno's manual check)
1. **Real browser & OS push delivery with the tab closed** (Chrome, Firefox, and GrapheneOS/Android Chrome): real push service endpoints (FCM / Mozilla Autopush), OS notification tray rendering, clicking the notification to focus/open the task, and tapping Complete / Snooze (+10 min, +1 h, Tomorrow) actions from the OS notification shade while no BrinkeTask tab is open.
2. **Passkey (WebAuthn) OIDC login over the SSH tunnel** (`http://localhost:8080` and `http://localhost:1411`) in Chrome and Firefox, including hardware/platform authenticator UX.
3. **Real-world screen-reader announcement timing, forced-colors/high-contrast mode, browser zoom/magnification, native picker internals across engines (Firefox / Safari / Android), and physical touch ergonomics.**
4. **Phase 1b operational exit criterion (§9):** 2 weeks of real daily use without data loss, verifying in Settings -> Report that 100% of due notifications reach the provider in < 60 s and zero reminders go unseen.

## Three consecutive `dev/testenv/e2e.sh` runs (post-review round 2)

*(Historical note: the initial submission ran 9 tests in 46 s / 27 s / 27 s; review round 1 expanded the suite to 10 tests in 32 s / 30 s / 30 s. Review round 2 disabled retained trace/screenshot/video artifacts for all live-pod flows, added worker-teardown session revocation via `POST /auth/logout` + `401` verification, and added `check-artifact-hygiene.mjs` to `dev/testenv/e2e.sh`.)*

All three consecutive runs executed `dev/testenv/e2e.sh --skip-build` back-to-back with zero flakiness, total runtime well under the 10-minute budget (37 s, 35 s, and 34 s), and an unchanged live `sessions` row count (`34` before run 1, `34` after run 1, `34` after run 3 — zero leaked sessions):

### Run 1 (37 s total; Playwright 25.0 s)
```text
PASS  negative control: scanner detected cookie & one-time URL in traced failure
PASS  forced failure under real playwright.config.ts: 0 trace/media files, 0 cookie or one-time URL leaks
PASS  runtime guard: aliceSessionCookie fails closed when --trace on is forced
PASS  assertArtifactCaptureDisabled, recordVideo guard, and revokeSessionCookie (with negative controls)

All E2E artifact hygiene and session revocation checks passed.
==> running the Playwright tests

Running 10 tests using 1 worker

  ✓   1 …ice (in group brinketask) signs in, sees her name and signs out (816ms)
  ✓   2 …/login.spec.ts:83:1 › bob (in no group) gets 403 and no session (510ms)
  ✓   3 … (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.8s)
  ✓   4 …g CRUD, reorder (buttons + drag), move task and Inbox protection (4.2s)
  ✓   5 …(Keep and Switch), preferences, theme, and notification settings (1.4s)
  ✓   6 …earch across title/description/checklist, and keyboard shortcuts (2.6s)
  ✓   7 …ow, Next 7 Days, sort, dated subtask) roll across civil midnight (1.3s)
  ✓   8 …currence editor, reminders, subtasks, checklist and 409 conflict (2.6s)
  ✓   9 …kip with injected server clock advances to exact next occurrence (2.9s)
  ✓  10 …omplete, recurring undo, Completed view, soft-delete and restore (1.8s)
  10 passed (25.0s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 1 FINISHED IN 37s ===
```

### Run 2 (35 s total; Playwright 25.8 s)
```text
PASS  negative control: scanner detected cookie & one-time URL in traced failure
PASS  forced failure under real playwright.config.ts: 0 trace/media files, 0 cookie or one-time URL leaks
PASS  runtime guard: aliceSessionCookie fails closed when --trace on is forced
PASS  assertArtifactCaptureDisabled, recordVideo guard, and revokeSessionCookie (with negative controls)

All E2E artifact hygiene and session revocation checks passed.
==> running the Playwright tests

Running 10 tests using 1 worker

  ✓   1 …ice (in group brinketask) signs in, sees her name and signs out (724ms)
  ✓   2 …/login.spec.ts:83:1 › bob (in no group) gets 403 and no session (510ms)
  ✓   3 … (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.9s)
  ✓   4 …g CRUD, reorder (buttons + drag), move task and Inbox protection (4.4s)
  ✓   5 …(Keep and Switch), preferences, theme, and notification settings (1.5s)
  ✓   6 …earch across title/description/checklist, and keyboard shortcuts (2.7s)
  ✓   7 …ow, Next 7 Days, sort, dated subtask) roll across civil midnight (1.6s)
  ✓   8 …currence editor, reminders, subtasks, checklist and 409 conflict (2.7s)
  ✓   9 …kip with injected server clock advances to exact next occurrence (3.0s)
  ✓  10 …omplete, recurring undo, Completed view, soft-delete and restore (1.8s)
  10 passed (25.8s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 2 FINISHED IN 35s ===
```

### Run 3 (34 s total; Playwright 24.3 s)
```text
PASS  negative control: scanner detected cookie & one-time URL in traced failure
PASS  forced failure under real playwright.config.ts: 0 trace/media files, 0 cookie or one-time URL leaks
PASS  runtime guard: aliceSessionCookie fails closed when --trace on is forced
PASS  assertArtifactCaptureDisabled, recordVideo guard, and revokeSessionCookie (with negative controls)

All E2E artifact hygiene and session revocation checks passed.
==> running the Playwright tests

Running 10 tests using 1 worker

  ✓   1 …ice (in group brinketask) signs in, sees her name and signs out (743ms)
  ✓   2 …/login.spec.ts:83:1 › bob (in no group) gets 403 and no session (525ms)
  ✓   3 … (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.9s)
  ✓   4 …g CRUD, reorder (buttons + drag), move task and Inbox protection (3.9s)
  ✓   5 …(Keep and Switch), preferences, theme, and notification settings (1.4s)
  ✓   6 …earch across title/description/checklist, and keyboard shortcuts (2.0s)
  ✓   7 …ow, Next 7 Days, sort, dated subtask) roll across civil midnight (1.5s)
  ✓   8 …currence editor, reminders, subtasks, checklist and 409 conflict (2.5s)
  ✓   9 …kip with injected server clock advances to exact next occurrence (3.1s)
  ✓  10 …omplete, recurring undo, Completed view, soft-delete and restore (1.7s)
  10 passed (24.3s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 3 FINISHED IN 34s ===
```

## Review fix round 4 (`reviews/PR38-r4-gpt.md`)

- **Important (`dev/testenv/e2e/helpers.ts` rejected callback cookie cleanup):**
  - Added `extractCallbackSessionSetCookie(callback)` in `dev/testenv/e2e/helpers.ts` to capture any non-empty `__Host-brinketask-session` value and normalized lowercase attribute list from `/auth/callback`'s `Set-Cookie` headers BEFORE asserting callback HTTP status or cookie attributes, without exposing raw headers or cookie values in diagnostics.
  - Projected only non-secret fields (`domain`, `path`, `httpOnly`, `secure`, `sameSite`) when asserting browser-stored cookie attributes so Playwright diffs can never print a session token.
  - Updated `revokeSessionCookie` and `revokeContextSessionCookie` to accept `SessionCookieCredential` (`Pick<Cookie, 'name' | 'value'>`) and revoke any callback-captured credential(s) even when the browser rejected the `__Host-` cookie (e.g. `Domain` attribute or missing `Secure`).
- **Minor (`dev/testenv/e2e/helpers.ts` unscoped cookie lookup):**
  - Removed the unscoped `context.cookies()` fallback from `revokeContextSessionCookie` so teardown only uses callback-captured credentials plus the application-scoped `context.cookies(origin)` lookup and never sends a same-named cookie from another visited host to the app's `/auth/logout`.
  - Added a dedicated non-vacuous host-scoping test in `dev/testenv/e2e/check-artifact-hygiene.mjs` confirming a `__Host-brinketask-session` cookie stored on `127.0.0.1` is visible to unscoped `context.cookies()`, ignored by `revokeContextSessionCookie` for `http://localhost:<port>` (`0` logout calls, foreign token stays `200`), while an `origin`-scoped cookie is revoked (`401`).
- **Minor (`dev/testenv/e2e/check-artifact-hygiene.mjs` duplicated login teardown):**
  - Extracted the callback assertion + `Set-Cookie` capture + `finally` session revocation flow into one shared function `runLoginCallbackFlow(browser, options)` in `dev/testenv/e2e/helpers.ts`, used by both `dev/testenv/e2e/login.spec.ts` (`alice` and `bob`) and `dev/testenv/e2e/check-artifact-hygiene.mjs`.
  - Extended `check-artifact-hygiene.mjs` with (1) a non-vacuity check proving Chromium genuinely rejects `__Host-` cookies carrying `Domain=localhost` or missing `Secure` (leaving both `context.cookies(origin)` and `context.cookies()` empty and cookie-jar-only cleanup unable to revoke the active `200` session), and (2) 5 forced-failure tests calling `runLoginCallbackFlow` directly (`SameSite=Strict`, `Domain`-rejected, missing-`Secure`-rejected, bad HTTP `200` status with rejected cookie, and `forbidden` `403` with leaked rejected cookie), asserting all 5 fail on the expected assertion, issue 5 logouts, leave replay of all 5 issued values returning `401`, and retain 0 artifacts or secret leaks.
  - **Negative controls verified:**
    1. Temporarily removing `revokeContextSessionCookie(...)` from `runLoginCallbackFlow` caused `node dev/testenv/e2e/check-artifact-hygiene.mjs` to fail on the replay check (`Artifact hygiene check failed: expected samesite-strict callback session cookie to return 401 on replay after forced failure, got HTTP 200`, exit code `1`).
    2. Temporarily passing `undefined` instead of `capturedCredentials` to `revokeContextSessionCookie` (cookie-jar lookup only) passed `samesite-strict` and failed on the browser-rejected cookie replay check (`Artifact hygiene check failed: expected domain-rejected callback session cookie to return 401 on replay after forced failure, got HTTP 200`, exit code `1`).

## Review fix round 3 (`reviews/PR38-r3-gpt.md`)

- **Important (`dev/testenv/e2e/login.spec.ts:49` post-callback failure session cleanup):**
  - Added `revokeContextSessionCookie(context, savedCookie, options?)` in `dev/testenv/e2e/helpers.ts` and wired it into `login.spec.ts`'s `finally` blocks (before `context.close()`). When an assertion fails immediately after `/auth/callback` before `sessionCookie` is assigned, `revokeContextSessionCookie` fetches `__Host-brinketask-session` from the browser context and revokes it via `revokeSessionCookie` (`POST /auth/logout` -> `204`, `GET /api/v1/me` -> `401`).
  - Extended `dev/testenv/e2e/check-artifact-hygiene.mjs` with a fifth check mirroring `login.spec.ts`: the stub server's `/auth/callback` issues a valid synthetic session cookie with `SameSite=Strict`, forcing the post-callback `samesite=lax` header assertion to fail before `sessionCookie` is assigned. Verified that `finally` revokes the issued session, replaying the original cookie against `GET /api/v1/me` returns `401`, and zero artifacts or secret values are leaked.
- **Minor (`dev/testenv/e2e/check-artifact-hygiene.mjs:389` negative-control spec literals and ZIP record scoping):**
  - Passed `BT_SYNTHETIC_COOKIE` and `BT_SYNTHETIC_LOGIN_URL` via environment variables into the generated negative-control spec (matching the positive check) instead of embedding secret literals in the spec source.
  - Recorded `inZip` and `entryName` in `scanArtifactsDir` hits and required the negative-control matches to appear inside ZIP `.trace` or `.network` records (`isZipTraceOrNetworkHit`), not anywhere in the output directory.

## Review fix round 2 (`reviews/PR38-r2-gpt.md`)

- **Important (`dev/testenv/e2e/helpers.ts` session cookie in retained failure traces + missing worker-teardown logout):**
  - Disabled `trace`, `screenshot`, and `video` by default in `dev/testenv/e2e/playwright.config.ts` and explicitly via `test.use({ trace: 'off', screenshot: 'off', video: 'off' })` in all six live-flow specs (`organization.spec.ts`, `preferences-notifications.spec.ts`, `quick-add-search-shortcuts.spec.ts`, `smart-lists-live.spec.ts`, `tasks-detail.spec.ts`, `trash-restore-undo-completed.spec.ts`), keeping `trace: 'retain-on-failure'` scoped only to the isolated ephemeral throwaway-server `midnight-clock.spec.ts`.
  - Added fail-closed runtime guards in `dev/testenv/e2e/helpers.ts`: `assertArtifactCaptureDisabled` (invoked in `aliceSessionCookie` before acquiring/importing the cookie, handling both string and `{ mode }` option forms) and a `recordVideo` rejection check in `loginAsAlice`.
  - Added `revokeSessionCookie` in `dev/testenv/e2e/helpers.ts` (calling `POST http://127.0.0.1:8080/auth/logout` with `Origin: http://localhost:8080` and the session cookie via Node `fetch` outside Playwright's artifact recorder, asserting `204`, and verifying `GET /api/v1/me` returns `401` with sanitized errors that never contain the cookie value). Wired it into `aliceSessionCookie`'s `finally` worker teardown and `login.spec.ts`'s `finally` block. Verified against the live Podman database that the `sessions` table count stayed `34` -> `34` across three full runs.
  - Added permanent standalone verification script `dev/testenv/e2e/check-artifact-hygiene.mjs` (wired into `dev/testenv/e2e.sh` and documented in `dev/testenv/README.md`) covering: (1) a negative control proving `trace: 'retain-on-failure'` leaks both a synthetic session cookie and a synthetic `/lc/<code>` URL into `trace.zip` and that the recursive Central-Directory ZIP scanner catches both; (2) forced failures under the real `playwright.config.ts` and `helpers.ts` asserting 0 `.zip`/screenshot/video files and 0 cookie or one-time URL leaks in retained files or output; (3) fail-closed rejection of `--trace on` and `recordVideo`; and (4) `revokeSessionCookie` success + sanitized failure negative controls (`500`, still-active `200`, network failure).

## Review fix round 1 (`reviews/PR38-r1-gpt.md`)

All 4 `IMPORTANT` and 2 `MINOR` items were addressed:
- **I-1 (`CleanupTracker` & `trackPreferences`):** `await cleanup.trackPreferences()` snapshots Alice's current profile (`timeZone`, `locale`, `weekStart`, `dateFormat`, `timeFormat24h`, `defaultAlldayReminderTime`, `theme`) before any mutation and restores those exact values using the latest profile `version`. `CleanupTracker.run()` executes every remaining cleanup step, collects unexpected HTTP statuses (accepting `404` only for resources explicitly marked via `allowAlreadyDeleted`) and request errors, and throws an aggregated error after the loop. Verified with negative controls: non-default preferences (`Asia/Tokyo`, week start `7`, `yyyy-MM-dd`, 12 h, `08:15`, `dark`) survived `preferences-notifications.spec.ts` and `smart-lists-live.spec.ts` intact, and simulated `500` / unexpected `404` delete responses were collected after running all remaining steps.
- **I-2 (`preferences-notifications.spec.ts`):** Removed live clicking of `Send test notification` and the permissive regex assertion so routine live runs never send push notifications to existing subscriptions or alter subscription state; the live spec verifies the notification settings controls and Notification Report UI, while actual push delivery (`Attempted 1, accepted 1, failed 0, gone 0.` + decrypted RFC 8291 payload) stays isolated in `midnight-clock.spec.ts`.
- **I-3 (`tasks-detail.spec.ts` recurrence Skip):** Extracted `ClockHarness` to `dev/testenv/e2e/clock-harness.ts`, removed the real-date-dependent Skip check from the live pod test, and added a fixed-server-clock test (`2026-06-15T10:00:00Z`) asserting the exact saved rule (`FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4`), `status === 'open'`, `dueDate === '2027-02-08'`, `dueTime === '09:30:00'`, `timeZone === 'America/New_York'`, `occurrenceCount === 1`, and updated UI due date `08/02/2027`.
- **I-4 (`signInToPocketId` error & artifact hygiene):** Wrapped `page.goto` and redemption waiting in `try/catch` to navigate away (`about:blank`) and throw sanitized errors without the credential-bearing URL or original cause. Moved Alice's worker-level OIDC login to a standalone child process (`dev/testenv/e2e/alice-login-helper.mjs`) outside Playwright's artifact recorder and set `test.use({ trace: 'off', screenshot: 'off', video: 'off' })` in `login.spec.ts`. Verified with negative controls: aborted `/lc/*` navigation threw the exact sanitized message without URL or `cause`, and a forced failure after `loginAsAlice` produced a `trace.zip` containing zero Pocket ID or `/lc/` URLs.
- **m-1 (SPEC §5.5 `trigger_type` audit + test):** Added an explicit SPEC §5.5 `trigger_type` row to the gap audit table above and a targeted PostgreSQL integration test in `apps/server/src/tasks/tasks.integration.test.ts`.
- **m-2 (Temporal civil-day arithmetic):** Replaced `Date`-based civil-day arithmetic in `dev/testenv/e2e/helpers.ts` (`addCivilDays` and `formatCivilInZone`) with `Temporal.PlainDate.from(isoDate).add({ days }).toString()` and `Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone)`, backed by `"ESNext.Temporal"` in `dev/testenv/e2e/tsconfig.json` and a guarded `temporal-polyfill/global` bootstrap for Node 24.

## Full verification

All commands were executed inside `nix develop` (with a throwaway private-socket PostgreSQL 18 cluster for integration tests) and via Nix flake checks:

- `pnpm typecheck`: passed (`packages/core`, `apps/server`, `apps/web`).
- `pnpm exec tsc -p dev/testenv/e2e`: passed.
- `pnpm lint`: passed (`eslint . && prettier --check .`, 0 errors/warnings).
- `pnpm -r test` (with `BRINKETASK_TEST_DATABASE_URL`):
  - `packages/core`: 14 test files, 595 tests passed (0 failed, 0 skipped).
  - `apps/web`: 14 test files, 271 tests passed (0 failed, 0 skipped) — includes light & dark `Tomorrow` axe-core tests.
  - `apps/server`: 27 test files, 414 tests passed (0 failed, 0 skipped) — includes SPEC §5.5 `trigger_type` schema & time-only scheduling test.
- `pnpm --filter @brinketask/server exec drizzle-kit check`: passed (`Everything's fine`).
- `nix fmt -- --fail-on-change`: passed (`formatted 0 files (0 changed)`).
- `nix build --no-link .#checks.x86_64-linux.quality .#checks.x86_64-linux.format .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.module-eval -L`: passed (typecheck, lint, unit + Postgres integration tests, build, Nix formatting, shellcheck, module eval).
- `dev/testenv/e2e.sh --skip-build` 3 consecutive runs (37 s, 35 s, 34 s; 10/10 Playwright tests passed in 25.0 s, 25.8 s, 24.3 s; `check-artifact-hygiene.mjs` passed 4/4 checks on each run; live `sessions` table count stayed `34` -> `34` across all runs; round-2 baseline).
- Round-3 re-verification: `pnpm typecheck`, `pnpm exec tsc -p dev/testenv/e2e`, `pnpm lint`, `node dev/testenv/e2e/check-artifact-hygiene.mjs` (5/5 checks passed, including ZIP `.trace`/`.network` negative control and post-callback forced-failure session revocation), `nix build --no-link .#checks.x86_64-linux.shellcheck -L`, and `git diff --check` all passed.
- Round-4 re-verification: `pnpm typecheck`, `pnpm exec tsc -p dev/testenv/e2e`, `pnpm lint`, `node dev/testenv/e2e/check-artifact-hygiene.mjs` (5/5 checks passed, including host-scoped revocation, rejected-cookie non-vacuity, and all 5 shared `runLoginCallbackFlow` forced failures returning `401` on replay), negative controls (removing cleanup -> replay failed with `HTTP 200`; omitting `Set-Cookie` capture -> `domain-rejected` replay failed with `HTTP 200`), `nix build --no-link .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.format .#checks.x86_64-linux.module-eval -L`, and `git diff --check` all passed.
- `git diff --check origin/main...HEAD` and hygiene scan: clean.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Test-only scope:** Zero production server, core, web, schema, or NixOS module files were modified (`apps/server/src/test/e2e-clock-server.ts` is test-only and never imported by `src/main.ts`). Product gaps uncovered during the Section 8 audit are documented above for separate small PRs.
- [x] **Auth & secrets hygiene (§4, §7):** Real OIDC login against Pocket ID (and `FakeIdp` in the clock harness) with zero auth bypass; API keys are read from `dev/testenv/.state/pocket-id-api-key` (never passed in `argv`); `signInToPocketId` sanitizes navigation/redemption errors without URL or cause; `playwright.config.ts` and all live specs disable `trace`/`screenshot`/`video` with fail-closed guards in `helpers.ts`; `alice-login-helper.mjs` runs outside Playwright's artifact recorder; worker teardown and `runLoginCallbackFlow` (shared by `login.spec.ts` and `check-artifact-hygiene.mjs`) capture `/auth/callback` `Set-Cookie` credentials before assertions and revoke captured or origin-scoped sessions via `POST /auth/logout` + `401` verification without ever querying other hosts' cookies or printing cookie values in assertion diffs; `check-artifact-hygiene.mjs` verifies zero leaked synthetic cookies or one-time URLs on forced failure; `e2e-clock-server.ts` generates ephemeral VAPID/device keys in memory and binds only to loopback with `0700` temp dirs cleaned up on exit.
- [x] **Clocks & determinism (§6, §11):** Fixed clocks via Playwright `page.clock` and the existing `createApp({ nowInstant })` hook; Temporal civil-date math throughout `helpers.ts` (zero `Date` calendar arithmetic); zero sleep-based synchronization (`waitForResponse` / auto-retrying assertions / deterministic `scheduler.tick()` only); `CleanupTracker` snapshots and restores pre-existing preferences using the latest `version` and surfaces any cleanup failures after running all steps; non-vacuous exact assertions throughout.
- [x] **Shell scripts (§9):** `dev/testenv/e2e.sh` passes `.#checks.x86_64-linux.shellcheck` cleanly.
- [x] **Docs & report hygiene (§12):** `dev/testenv/README.md` updated to document the expanded suite, artifact-free login helper, artifact hygiene check, and clock hook; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file URI links; `research/` and `spikes/` untouched; `pnpm-lock.yaml` unchanged so `nix/package.nix` `pnpmDeps` hash did not need updating.

## Commits

```text
test(e2e): add shared OIDC helpers and fixed-clock server harness
test(e2e): add Playwright main-flow specs with fixed clocks
test(web): add Tomorrow view to jsdom and Chromium axe-core audits
docs(testenv): document main-flow E2E specs and server clock test hook
docs(tasks): add P1-T14b Playwright E2E and Section 8 gap audit report
docs: add PR38 r1 GPT review
test(e2e): harden cleanup snapshot, Temporal date math, and login artifact hygiene
test(e2e): restrict live notification settings spec to controls
test(e2e): run recurrence Skip against injected server clock
test(server): cover SPEC 5.5 reminder trigger_type schema and time-only scheduling
docs(testenv): update E2E guide and report for PR #38 review round 1
docs: add PR review round 2 reports
test(e2e): disable live-flow artifacts and revoke session in worker teardown
test(e2e): add forced-failure artifact hygiene and logout verification script
docs(testenv): document E2E artifact hygiene check and update report for PR #38 r2
docs: add PR #38 review round 3 (GPT)
test(e2e): revoke context session cookie on post-callback failure in login spec
test(e2e): harden negative-control trace check and verify login failure revocation
docs(testenv): update E2E guide and report for PR #38 review round 3
docs: add PR #38 review round 4 (GPT)
test(e2e): capture callback Set-Cookie before assertions and scope cookie revocation
test(e2e): verify rejected callback cookies and shared login cleanup in hygiene check
docs(testenv): update E2E guide and report for PR #38 review round 4
```
