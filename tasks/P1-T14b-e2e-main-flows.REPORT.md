# P1-T14b: Playwright E2E of the main flows (fixed clock) and Section 8 gap audit — Report

Branch: `p1/e2e-main-flows`

## What was built

### 1. Playwright E2E suite (`dev/testenv/e2e/`)
- **`dev/testenv/e2e/helpers.ts`** & **`dev/testenv/e2e/login.spec.ts`**:
  - Extracted shared real-OIDC Pocket ID helpers (`signInToPocketId`, `loginToApp`, `loginAsAlice`), authenticated API helpers, `CleanupTracker` (so repeated non-destructive runs leave Alice's workspace and preferences clean), and `findMidnightZonePair` (deterministic safe-margin civil-midnight zone pairs for the live Podman container).
  - `loginAsAlice` performs one real OIDC login per Playwright worker and injects only `__Host-brinketask-session` into each spec's fresh `BrowserContext` (clean `localStorage`, `timezoneId`, and `page.clock`) so the suite stays well below Pocket ID's `/api/one-time-access-token/` rate limit across consecutive runs, while `login.spec.ts` exercises a full fresh OIDC login + cookie attribute verification + sign-out for `alice` and `403 Access denied` (no session, no DB user) for `bob`.
  - Redacted `sessionSetCookie` error diagnostics so raw `Set-Cookie` headers are never printed on failure (`docs/CONVENTIONS.md §7`).
- **`apps/server/src/test/e2e-clock-server.ts`** & **`dev/testenv/e2e/midnight-clock.spec.ts`** (server clock test hook):
  - **Existing server clock hook documented:** `apps/server/src/main.ts` does not expose a runtime clock override; the existing server clock injection hook is `createApp({ nowInstant })` together with `ReminderScheduler({ now })`.
  - Added test-only `apps/server/src/test/e2e-clock-server.ts` (never imported by `src/main.ts` or bundled into `dist/main.js` / OCI images) that runs `createApp({ nowInstant })` against a throwaway PostgreSQL 18 cluster, the built `apps/web/dist` SPA, `FakeIdp`, and `FakePushServer`, controlled via JSON lines on `stdin` (`setNow`, `authorize`, `runSchedulerTick`, `getPushPayloads`, `resetPush`).
  - `midnight-clock.spec.ts` synchronizes Playwright's `page.clock` API with the server's `nowInstant` hook to advance `Europe/Madrid` from `2026-06-15 23:55` to `2026-06-16 00:05` across midnight (verifying Today, Overdue, Tomorrow, Next 7 Days, and dated subtasks with parent references), then exercises a subscribed device, `Send test notification` (`Attempted 1, accepted 1, failed 0, gone 0.` with RFC 8291 `aes128gcm` payload decryption), a scheduled reminder delivery tick, and the Settings Notification Report (`Pass · 1 of 1 eligible (100%)`).
- **Live Podman pod specs (`http://localhost:8080` + Pocket ID `http://localhost:1411`):**
  - `dev/testenv/e2e/organization.spec.ts`: folder/list/tag CRUD, Inbox immutability, keyboard `Move up` and pointer `dragTo` reordering, task move between lists via detail panel, folder delete detaching lists, list delete soft-deleting tasks, and tag delete detaching from tasks.
  - `dev/testenv/e2e/tasks-detail.spec.ts`: fixed Playwright clock; title, description, priority, `allday` vs `datetime` dates, pinned IANA time zone, recurrence editor (Monthly day 31, Custom interval/weekdays/count, preview, `Skip occurrence`), reminders (add, remove, 5-reminder cap, date-type change warnings, clearing date removes recurrence & reminders), optimistic-concurrency `409` reload, subtasks & checklist display, and non-recurring parent "Complete subtasks too?" `No`/`Yes` prompt.
  - `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts`: fixed Playwright clock (`2026-06-15T10:00:00Z`); Quick Add chips (`#tag`, `!high`, `^List`, `tomorrow 14:30`), dismissing a chip restores raw text, list override, unknown tokens remain plain text; Search across title, description, and checklist; keyboard shortcuts (`/`, `Esc`, `ArrowDown`, `ArrowUp`).
  - `dev/testenv/e2e/trash-restore-undo-completed.spec.ts`: Undo complete (non-recurring and recurring with `Next: <date>` toast), Completed view (one-off + recurring badge + opening detail), soft-delete (trash) + Undo restore (`POST /api/v1/tasks/:id/restore`), and `404` / "Task not found." after deletion.
  - `dev/testenv/e2e/preferences-notifications.spec.ts`: browser time zone notice (`Switch to America/New_York?` with `Keep` persistence across reload and `Switch`), Preferences (time zone, week start, date format, 12h/24h clock, default all-day reminder time, System/Light/Dark theme), Notification settings, live `Send test notification`, and Notification Report range switching.
  - `dev/testenv/e2e/smart-lists-live.spec.ts`: Today (Overdue + Today), Tomorrow, Next 7 Days, priority sort, dated subtasks with parent references, and civil midnight rollover across a profile time zone transition on the live Podman pod.
- **`dev/testenv/e2e.sh`** & **`dev/testenv/README.md`**: updated `e2e.sh` to build `apps/web` for the clock harness before running Playwright and documented the full E2E suite and `createApp({ nowInstant })` clock hook in `dev/testenv/README.md`.

### 2. Automated test gap closed
- Added the `Tomorrow` smart list view to `apps/web/src/audit-fixture.test-data.ts`, `apps/web/src/accessibility.test.tsx` (light & dark jsdom axe-core audits, bringing `apps/web` to 271 tests), and `apps/web/scripts/accessibility.mjs` (Chromium contrast + >= 24 px target audit across light/dark themes and 1280/390 px viewports).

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
| §5.6 | Service Worker + VAPID, multi-device subscriptions, purge on 404/410, click opens task + telemetry, action buttons (full & compact 2), cookie-free atomic action token invalidating siblings, stable `tag`, Settings (permission, devices, Send test notification), delivery log, notification report + < 60 s latency SLA | `apps/server/src/push/outbound-policy.test.ts` (73), `web-push-provider.test.ts`, `notification-report.integration.test.ts` (9), `scheduler/scheduler-push.integration.test.ts`, `apps/web/src/sw/logic.test.ts` (25), `sw/worker.test.ts` (5), `Settings.test.tsx`, `Workspace.push.test.tsx`, `NotificationReport.test.tsx`, `dev/testenv/e2e/preferences-notifications.spec.ts`, `midnight-clock.spec.ts` | Covered |
| §5.7 | 3-column desktop + stacked mobile layout; Smart lists (Today w/ Overdue, Tomorrow, Next 7 Days grouped by day, Inbox, Completed); Tag view; manual/date/priority sort | `packages/core/src/smart-lists.test.ts` (33), `apps/server/src/tasks/views.integration.test.ts` (7), `apps/web/src/Workspace.test.tsx`, `accessibility.test.tsx`, `scripts/accessibility.mjs`, `dev/testenv/e2e/smart-lists-live.spec.ts`, `midnight-clock.spec.ts`, `trash-restore-undo-completed.spec.ts` | Covered |
| §5.7 | Quick add (`#tag`, `!prio`, `^List`, bounded English date grammar, dismissible chips, unknown tokens stay text, `en` parser in `core`) | `packages/core/src/quick-add/parser.test.ts` (128), `apps/web/src/Workspace.test.tsx`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | Covered |
| §5.7 | Search across title, description, and checklist (Postgres FTS + trigrams) with list and date | `packages/core/src/search-schemas.test.ts`, `apps/server/src/tasks/search.integration.test.ts` (7), `apps/web/src/Search.test.tsx`, `Workspace.test.tsx`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | Covered |
| §5.7 | Keyboard shortcuts: `N`/`Q` new task, `/` search, `Esc` close panel, arrows to navigate | `/`, `Esc`, `ArrowDown`/`ArrowUp`: `apps/web/src/Workspace.test.tsx`, `scripts/accessibility.mjs`, `dev/testenv/e2e/quick-add-search-shortcuts.spec.ts` | **Product gap (UI, follow-up PR):** `N` and `Q` global shortcuts to focus/open Quick Add are not yet implemented in `apps/web` |
| §5.8 | Theme (System/Light/Dark), semantic tokens, ICU i18n catalog completeness (`en.json`, no hardcoded text, `Intl` dates/numbers), WCAG 2.2 AA (axe-core 0 critical/serious, keyboard nav, >= 24 px targets) | `apps/web/src/i18n/catalog.test.ts`, `accessibility.test.tsx` (30 tests incl. `Tomorrow`), `scripts/accessibility.mjs` (Chromium contrast + targets in both themes & viewports), `dev/testenv/e2e/preferences-notifications.spec.ts` | Covered (gap closed by adding `Tomorrow` view to axe-core audits) |
| §8 | `core` exhaustive unit tests (fixed clock, tables); server Postgres integration + 2-user isolation on every endpoint; scheduler idempotency/restart/cancellation; Playwright E2E with fixed clock + Pocket ID; `nix flake check` | `packages/core` (595), `apps/server` (413 incl. 43-route router-enumerated `isolation.integration.test.ts`), `apps/web` (271 + Chromium `audit:a11y`), `dev/testenv/e2e/` (9 Playwright E2E tests), `nix flake check` (25 checks incl. `nixos` & `nixos-login`) | Covered |

*(Also noted from §3 / `docs/api.md`: automated `/api/v1/openapi.json` generation remains tracked as a separate follow-up.)*

### Items not testable automatically (for Bruno's manual check)
1. **Real browser & OS push delivery with the tab closed** (Chrome, Firefox, and GrapheneOS/Android Chrome): real push service endpoints (FCM / Mozilla Autopush), OS notification tray rendering, clicking the notification to focus/open the task, and tapping Complete / Snooze (+10 min, +1 h, Tomorrow) actions from the OS notification shade while no BrinkeTask tab is open.
2. **Passkey (WebAuthn) OIDC login over the SSH tunnel** (`http://localhost:8080` and `http://localhost:1411`) in Chrome and Firefox, including hardware/platform authenticator UX.
3. **Real-world screen-reader announcement timing, forced-colors/high-contrast mode, browser zoom/magnification, native picker internals across engines (Firefox / Safari / Android), and physical touch ergonomics.**
4. **Phase 1b operational exit criterion (§9):** 2 weeks of real daily use without data loss, verifying in Settings -> Report that 100% of due notifications reach the provider in < 60 s and zero reminders go unseen.

## Three consecutive `dev/testenv/e2e.sh` runs

All three consecutive runs executed `dev/testenv/e2e.sh` back-to-back with zero flakiness and total runtime well under the 10-minute budget (46 s including fresh OCI image build + load on run 1; 27 s each on runs 2 and 3):

### Run 1 (46 s total; Playwright 22.3 s)
```text
Running 9 tests using 1 worker

  ✓  1 …lice (in group brinketask) signs in, sees her name and signs out (869ms)
  ✓  2 …e/login.spec.ts:65:1 › bob (in no group) gets 403 and no session (546ms)
  ✓  3 …t (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.9s)
  ✓  4 …ag CRUD, reorder (buttons + drag), move task and Inbox protection (4.5s)
  ✓  5 … (Keep and Switch), preferences, theme, and notification settings (2.7s)
  ✓  6 …search across title/description/checklist, and keyboard shortcuts (2.7s)
  ✓  7 …row, Next 7 Days, sort, dated subtask) roll across civil midnight (1.3s)
  ✓  8 …ecurrence editor, reminders, subtasks, checklist and 409 conflict (3.0s)
  ✓  9 …complete, recurring undo, Completed view, soft-delete and restore (2.0s)
  9 passed (22.3s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 1 FINISHED IN 46s ===
```

### Run 2 (27 s total; Playwright 22.5 s)
```text
Running 9 tests using 1 worker

  ✓  1 …lice (in group brinketask) signs in, sees her name and signs out (891ms)
  ✓  2 …e/login.spec.ts:65:1 › bob (in no group) gets 403 and no session (568ms)
  ✓  3 …t (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.9s)
  ✓  4 …ag CRUD, reorder (buttons + drag), move task and Inbox protection (4.5s)
  ✓  5 … (Keep and Switch), preferences, theme, and notification settings (2.6s)
  ✓  6 …search across title/description/checklist, and keyboard shortcuts (2.8s)
  ✓  7 …row, Next 7 Days, sort, dated subtask) roll across civil midnight (1.5s)
  ✓  8 …ecurrence editor, reminders, subtasks, checklist and 409 conflict (3.0s)
  ✓  9 …complete, recurring undo, Completed view, soft-delete and restore (1.9s)
  9 passed (22.5s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 2 FINISHED IN 27s ===
```

### Run 3 (27 s total; Playwright 22.2 s)
```text
Running 9 tests using 1 worker

  ✓  1 …lice (in group brinketask) signs in, sees her name and signs out (875ms)
  ✓  2 …e/login.spec.ts:65:1 › bob (in no group) gets 403 and no session (567ms)
  ✓  3 …t (23:55 -> 00:05 Europe/Madrid), encrypted test push, and report (3.8s)
  ✓  4 …ag CRUD, reorder (buttons + drag), move task and Inbox protection (4.4s)
  ✓  5 … (Keep and Switch), preferences, theme, and notification settings (2.7s)
  ✓  6 …search across title/description/checklist, and keyboard shortcuts (2.7s)
  ✓  7 …row, Next 7 Days, sort, dated subtask) roll across civil midnight (1.3s)
  ✓  8 …ecurrence editor, reminders, subtasks, checklist and 409 conflict (3.0s)
  ✓  9 …complete, recurring undo, Completed view, soft-delete and restore (1.9s)
  9 passed (22.2s)
PASS  exactly 1 user in the database
PASS  the user is alice
PASS  no user for bob
PASS  exactly 1 Inbox
PASS  alice owns the Inbox

All end-to-end checks passed.
=== E2E RUN 3 FINISHED IN 27s ===
```

## Full verification

All commands were executed inside `nix develop` (with a throwaway private-socket PostgreSQL 18 cluster for integration tests) and via `nix flake check`:

- `pnpm typecheck`: passed (`packages/core`, `apps/server`, `apps/web`).
- `pnpm lint`: passed (`eslint . && prettier --check .`, 0 errors/warnings).
- `pnpm -r test` (with `BRINKETASK_TEST_DATABASE_URL`):
  - `packages/core`: 14 test files, 595 tests passed (0 failed, 0 skipped).
  - `apps/web`: 14 test files, 271 tests passed (0 failed, 0 skipped) — includes light & dark `Tomorrow` axe-core tests.
  - `apps/server`: 27 test files, 413 tests passed (0 failed, 0 skipped).
- `pnpm build`: passed (`packages/core`, `apps/server`, `apps/web`).
- `pnpm --filter @brinketask/server exec drizzle-kit check`: passed (`Everything's fine`).
- `pnpm --filter @brinketask/web audit:a11y`: passed (`Accessibility, contrast and target checks passed in both themes and viewports.`).
- `nix fmt -- --fail-on-change`: passed (`formatted 10 files (0 changed)`).
- `nix flake check --no-write-lock-file -L`: **`all checks passed!`** in `2m42s` (all 25 flake checks including `brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`).
- `dev/testenv/e2e.sh` x3 consecutive runs: passed 3/3 (46 s, 27 s, 27 s).
- `git diff --check origin/main...HEAD` and hygiene scan: clean.

## Self-review against `docs/CONVENTIONS.md`

- [x] **Test-only scope:** Zero production server, core, web, schema, or NixOS module files were modified (`apps/server/src/test/e2e-clock-server.ts` is test-only and never imported by `src/main.ts`). Product gaps uncovered during the Section 8 audit are documented above for separate small PRs.
- [x] **Auth & secrets hygiene (§4, §7):** Real OIDC login against Pocket ID (and `FakeIdp` in the clock harness) with zero auth bypass; API keys are read from `dev/testenv/.state/pocket-id-api-key` (never passed in `argv`); `login.spec.ts` no longer interpolates raw `Set-Cookie` headers in failure messages; `e2e-clock-server.ts` generates ephemeral VAPID/device keys in memory and binds only to loopback with `0700` temp dirs cleaned up on exit.
- [x] **Clocks & determinism (§6, §11):** Fixed clocks via Playwright `page.clock` and the existing `createApp({ nowInstant })` hook; zero sleep-based synchronization (`waitForResponse` / auto-retrying assertions / deterministic `scheduler.tick()` only); every live-pod spec tracks and deletes its created records and restores Alice's preferences in `finally`; non-vacuous exact assertions throughout.
- [x] **Shell scripts (§9):** `dev/testenv/e2e.sh` passes `.#checks.x86_64-linux.shellcheck` cleanly.
- [x] **Docs & report hygiene (§12):** `dev/testenv/README.md` updated to document the expanded suite and clock hook; `git diff --check` clean; diff scan confirms zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file URI links; `research/` and `spikes/` untouched; `pnpm-lock.yaml` unchanged so `nix/package.nix` `pnpmDeps` hash did not need updating.

## Commits

```text
test(e2e): add shared OIDC helpers and fixed-clock server harness
test(e2e): add Playwright main-flow specs with fixed clocks
test(web): add Tomorrow view to jsdom and Chromium axe-core audits
docs(testenv): document main-flow E2E specs and server clock test hook
docs(tasks): add P1-T14b Playwright E2E and Section 8 gap audit report
```
