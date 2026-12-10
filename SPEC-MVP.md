# BrinkeTask — MVP Specification (draft v0.1, 2026-12-10)

Source of truth together with `DECISIONS.md` (if they conflict, DECISIONS.md wins and this document gets corrected).
`research/` is historical context only: do not implement anything from there that is not here.
Data model: `DATA-MODEL.md`.

## 1. Goal
Personal, self-hosted, TickTick-style web task management app that replaces Bruno's daily use:
project lists, reliable reminders (push with the tab closed) and periodic tasks.
Only one real user at first, but with a multi-user architecture from day one.

## 2. Out of scope for the MVP (do not implement)
Android/iOS app, real offline/sync engine, list sharing/collaboration (schema only), Kanban/Calendar/Timeline/Eisenhower
views, habits, Pomodoro, notes, attachments, comments, persistent reminder, location/wifi reminders,
import/export, PAT/MCP (only the extensible auth design), backups, Storybook, internal authentication of any kind,
notification channels other than Web Push, languages other than English (but i18n is prepared).

## 3. Stack (closed)
- pnpm monorepo: `apps/server` (Node + Hono), `apps/web` (React + Vite + shadcn/ui + Tailwind), `packages/core`
  (pure domain: Zod types, recurrence, smart list computation, validations, typed API client; no server
  dependencies).
- Postgres (nixpkgs 26.11 version). Versioned migrations (Drizzle).
- Versioned JSON REST API `/api/v1`, Zod schemas → generated OpenAPI (`/api/v1/openapi.json`).
- A single process: serves API + static SPA + reminder scheduler (can be disabled with the flag
  `BRINKETASK_SCHEDULER=false` to scale in the future).
- Dates: Temporal API (polyfill if needed) in `core`; never `Date` for calendar logic.
- Recurrence: RRULE RFC 5545 via a Temporal-compatible library (validate `rrule-temporal` in phase 0).

## 4. Authentication and authorization
- OIDC only (tested with Pocket ID). Authorization Code + PKCE, discovery, validation of `state`, `nonce`,
  `iss`, `aud`, signature and expiry. Scopes: `openid profile email groups`.
- Admission: the user must have the configured group (`BRINKETASK_OIDC_ALLOWED_GROUP`, default `brinketask`)
  in the `groups` claim. Otherwise 403 and no account is created. Revalidated on every login.
- Identity = (`issuer`, `sub`). Email/name are informational only and are updated on every login.
- The first valid login creates the user and their Inbox list.
- `state` is bound to the initiating browser through a transient `__Host-` cookie, single-use, TTL 10 min;
  `redirect_to` only accepts relative local paths.
- Stateful session in Postgres; `__Host-` cookie `HttpOnly; Secure; SameSite=Lax`, rotated on login;
  30-day sliding expiry with an **absolute expiry of 30 days from login** (forces re-login and therefore
  group revalidation). Logout deletes the local session. RP-initiated logout: out of the MVP.
- CSRF: every mutating request requires an `Origin` header equal to `BRINKETASK_PUBLIC_URL`.
- Proxy: `BRINKETASK_TRUST_PROXY` = list of trusted IPs/CIDRs for `X-Forwarded-*`; if empty, they are ignored.
- All queries filter by list owner/member: access to any resource of another list
  returns 404 (not 403) so as not to leak existence.
- Extensible design: the auth middleware will support `Authorization: Bearer <PAT>` in the future; not implemented.

## 5. Features

### 5.1 Organization
- Folders (one level) that group lists. Lists with name, color, manual order. Fixed Inbox list per user
  (cannot be deleted or renamed, cannot be in a folder).
- Tags per user (unique name, color). A task can have several.
- Manual order of folders, lists, tasks and checklist items with fractional indexing (drag & drop with a
  keyboard alternative / "Move up/down", WCAG 2.5.7).

### 5.2 Tasks
- Fields: title (required), description (plain text/simple markdown), list, priority
  (none/low/medium/high), tags, date (see 5.3), recurrence, reminders, status (open/completed),
  completed_at.
- Subtasks: one level (`parent_id`); they have their own date and reminders; they inherit the parent's list; moving the
  parent moves the subtasks. Completing a **non-recurring** parent with open subtasks asks "Complete
  subtasks too?" (Yes/No). For recurring ones there is no prompt: subtasks are reopened on advance (5.4).
- Subtasks with a date also appear on their own in Today/Tomorrow/Next 7 Days, with a reference to the parent.
- Checklist: simple items (text + checked + order), no date.
- Deletion: soft delete (trash not visible in the MVP, purge at 30 days). Deleting a folder → its lists are left without a
  folder. Deleting a list → its tasks are deleted (soft) and their notifications cancelled, in the same transaction. Deleting a
  parent → its subtasks likewise.
- Edit conflict (409 by `version`): the UI shows "This task changed elsewhere" and reloads the task, without
  overwriting. Actions from a notification do not use `version` (they use the action token). Undo ("Undo" toast, 10 s) for
  completing and deleting.
- Move a task between lists by dragging to the sidebar or from the menu.

### 5.3 Dates and time zones
- Three date modes: no date; all-day (civil date, no time); date and time.
- The source of truth is always the civil date + wall-clock time (+ IANA zone if pinned). For pinned
  tasks the computed instant `due_at` is also stored (denormalized, for queries and the scheduler).
- "Today", "tomorrow", "overdue" and "N days before" are always computed in **civil days** in the profile's zone;
  a pinned task is first converted to the profile's zone to classify it in Today/Tomorrow/Next 7 Days.
- A task with a time is overdue when its instant has passed; an all-day one, when its date < today.
- Date and time is **floating by default**: the local wall-clock time is stored and interpreted in the user's current
  zone. Per-task "Pin time zone" option that anchors it to a specific IANA zone.
- First login: the user is created with `BRINKETASK_DEFAULT_TIME_ZONE` (default `Europe/Madrid`) and the web
  immediately offers to change it if the browser reports another.
- User's current zone: profile (`users.time_zone`). Any web client where Bruno is active detects
  the browser's zone; if it differs, it shows a "Switch to <zone>?" notice (it does not change on its own, to prevent a
  browser with a misconfigured zone from moving all notifications). On change, pending notifications
  of floating tasks are recalculated. The scheduler uses the profile's zone.
- Per-user preferences: week start (Monday by default), date format (dd/mm/yyyy by default),
  24 h by default, default reminder time for all-day tasks (06:00 by default).
- Time changes (DST): nonexistent time → shifted forward (Europe/Madrid 02:30 → 03:30, compatible
  with Temporal's `disambiguation: 'compatible'`); ambiguous time → first instant. Covered by tests.

### 5.4 Recurrence (TickTick model)
- A recurring task is a single active row; on completing it:
  1. an immutable record is inserted into `task_completions` (occurrence date, completed_at);
  2. the next occurrence is computed and the task advances its date;
  3. checklist and subtasks are unchecked (subtasks of a recurring task are reopened; if they have a date, they
     are shifted by the same number of civil days as the parent, and their reminders are rescheduled; subtasks cannot
     have their own recurrence);
  4. reminders are rescheduled relative to the new date.
- `repeat_from`: `due` (next one from the scheduled date) or `completion` (from the civil day of
  completion, keeping the original wall-clock time). If `due` and there are overdue occurrences, it jumps to the first
  strictly future occurrence (all-day: date > today; with time: instant > now); it does not generate overdue ones.
- `COUNT` counts positions of the scheduled series: completed, skipped and omitted overdue ones
  all consume. `UNTIL` is inclusive (civil date).
- Rules supported in the MVP: daily/weekly (specific days)/monthly (day N or "Nth weekday", incl.
  "last")/yearly, with interval, and optional end by date (`UNTIL`) or count (`COUNT`). Day 31 in short months
  → last day of the month (like TickTick), without drift: the "day 31" rule gives 31 Jan → 28 Feb → 31 Mar (always computed
  from the rule, not from the previous occurrence). Table tests for these cases. Editor with presets (Daily, Weekdays, Weekly, Monthly, Yearly, Custom).
- `UNTIL` always as a civil date (`YYYYMMDD`, no `Z`). Editing the recurrence rule restarts the series
  (`series_start` = the task's current date, counter to 0).
- On reaching the end, completing the last occurrence completes the task for good.
- Undo complete (recurring or not): in one transaction, inserts a reversal record linked to the completion
  (history is not modified) and restores task, subtasks, checklist and reminders to the previous state.
  Only available during the toast (10 s) and if the task has not been edited since (`version`); otherwise an error
  "Can't undo". Completed excludes skips and reverted completions.
- "Skip this occurrence": advances without recording a completion.

### 5.5 Reminders
- Several per task (max. 5; validated by locking the task row). MVP types: "at time" / "N minutes|hours|days before" (tasks with time);
  "on the day at HH:MM" / "N days before at HH:MM" (all-day; default 06:00).
- `fire_at` = the occurrence's instant already resolved in its effective zone (with the DST rule) minus `offset_minutes`;
  "N days before" = N civil days before, at that wall-clock time.
- Changing the date type: to "no date" removes the reminders; between all-day and with time, the UI requires
  redefining the reminders (the API rejects incompatible reminders with 400).
- Send retries: up to 3 with exponential backoff on 5xx/network errors; 404/410 revokes the subscription.
- The schema supports `trigger_type` = time | location | wifi (only `time` implemented).
- Snooze from the notification (buttons: +10 min, +1 h, Tomorrow = tomorrow at the same wall-clock time; for all-day, at the default time) and from the
  app. Snoozing affects that occurrence of the reminder on all devices. If two devices
  snooze the same notification, only the first has effect; the other receives "already handled" with no effects.
- An action on a notification for an occurrence that is no longer current (the task advanced or was edited) has no effect.
- Completing, deleting or changing the date cancels/reschedules the pending notifications (same transaction).
- Late delivery: if the server was down, notifications overdue by < 1 h are sent; older ones
  are discarded and logged.

### 5.6 Notifications (Web Push)
- Service Worker + VAPID. One subscription per browser/device, multi-device; purge on 404/410.
- Clicking the notification opens the task. Action buttons: Complete, Snooze (+10 min, +1 h, Tomorrow
  depending on browser support; if only 2 actions fit: Complete + Snooze 10 min).
- SW actions call an endpoint with an action token included in the payload (the SW does not always have a
  cookie). The token is bound to user + notification + the task's current generation (`version`), expires in 24 h, is
  consumed atomically together with the action, and invalidates sibling tokens (other devices) of the same notification.
- Each send carries a stable `tag` per notification so the browser replaces duplicates.
- Settings: permission status, list of subscribed devices, "Send test notification" button.
- Delivery log (`notification_deliveries`) with the provider's result.

### 5.7 Views and navigation (TickTick style)
- 3-column layout on desktop: sidebar (smart lists, folders/lists, tags) · task list ·
  detail panel on the right. Responsive: on mobile, stacked navigation.
- Smart lists: **Today** (overdue + today, overdue highlighted in an "Overdue" section), **Tomorrow**,
  **Next 7 Days** (today + 6 days, grouped by day), **Inbox**, **Completed** (by completion date, includes
  completions of recurring tasks from `task_completions`).
- Tag view: tasks with that tag.
- Grouping/ordering in lists: manual order by default; option to sort by date or priority.
- Quick add at the top of each view: title + deterministic shortcuts `#tag`, `!high|!medium|!low`,
  `^List` (they only link existing entities; if they do not exist, they stay as text) + a bounded date grammar in
  English (today, tomorrow, day names, "next week", `9am`/`21:00`, `dd/mm` dates) shown as dismissible chips. Natural-language
  recurrence ("every monday") and a broad grammar: phase 2. Parser in `core`,
  designed per language (only `en` in the MVP).
- Search: title, description and checklist (Postgres FTS + trigrams); results with list and date.
- Basic keyboard shortcuts: `N`/`Q` new task, `/` search, `Esc` close panel, arrows to navigate.

### 5.8 Interface
- Light and dark theme following `prefers-color-scheme`, with a manual selector (System/Light/Dark).
- Blue primary color. Semantic design tokens (CSS variables).
- i18n: all texts in catalogs (ICU MessageFormat), only `en` in the MVP; dates and numbers with `Intl`.
- Accessibility: WCAG 2.2 AA; measurable: axe-core with no critical/serious failures on the main views;
  full keyboard navigation; touch targets ≥ 24 px.
- Visual inspiration from TickTick, without copying logos or assets.

## 6. Deployment
- Configuration only through environment variables (and `*_FILE` for secrets): `BRINKETASK_PUBLIC_URL`,
  `DATABASE_URL`, `BRINKETASK_OIDC_ISSUER`, `..._CLIENT_ID`, `..._CLIENT_SECRET(_FILE)`,
  `BRINKETASK_OIDC_REDIRECT_URI` (default `${PUBLIC_URL}/auth/callback`),
  `..._ALLOWED_GROUP`, `BRINKETASK_VAPID_PUBLIC_KEY`, `..._VAPID_PRIVATE_KEY(_FILE)`, `..._VAPID_SUBJECT`,
  `BRINKETASK_TRUST_PROXY`, `BRINKETASK_SCHEDULER`, `PORT`, `HOST`.
- Listens on plain HTTP; TLS is terminated by Bruno's reverse proxy.
- Automatic migrations on startup (with lock), can be disabled.
- `/healthz`: DB + scheduler (503 if a pending notification is > 120 s overdue and unprocessed; the scheduler
  polls every 15 s). `/livez`: process alive only.
- JSON logs to stdout.
- **OCI image** (built with Nix, works with Docker and Podman) + example `compose.yaml` with Postgres.
- **Flake**: `packages.brinketask`, `nixosModules.default` (`services.brinketask`: native package as a
  hardened systemd service, dedicated user, `EnvironmentFile`, `database.createLocally` option),
  `checks` with a `nixosTest` against nixpkgs `nixos-26.11`, `devShells.default`.

## 7. Test environment (dev/test host)
- Access **only through an SSH tunnel**: nothing is published outside `127.0.0.1` and no ports are opened in nftables.
- A Podman pod (sharing `localhost`) with: Postgres, test Pocket ID and BrinkeTask. Ports published
  only on `127.0.0.1`: BrinkeTask `8080`, Pocket ID `1411`.
- Bruno: `ssh -L 8080:127.0.0.1:8080 -L 1411:127.0.0.1:1411 <user>@<test-host>` and opens `http://localhost:8080`.
- `BRINKETASK_PUBLIC_URL=http://localhost:8080` and OIDC issuer `http://localhost:1411`. They are the same URL for the
  browser (through the tunnel) and for the server (inside the pod).
- `http://localhost` is a *secure context* for browsers: Service Worker, Web Push, WebAuthn (Pocket ID
  passkeys) and `Secure` / `__Host-` cookies work without TLS. **Verify in the phase 0 spike** in Chrome and
  Firefox, including Pocket ID serving over http on localhost. If something fails, plan B is Caddy with an internal CA,
  also on localhost only.
- The "behind a reverse proxy with HTTPS" behavior (X-Forwarded-*, `TRUST_PROXY`, cookies) is covered in the
  `nixosTest`, which includes its own TLS proxy.

## 8. Quality
- `core`: exhaustive unit tests of recurrence, DST, smart lists and the NL parser (fixed clock, table of cases).
- Server: integration tests against real Postgres (container), including isolation tests between two
  users for every endpoint and for smart lists/search.
- Scheduler: tests of idempotency, restart with pending work, cancellation on completion.
- E2E with Playwright (fixed clock) for the main flows, including OIDC login against the test Pocket ID.
- Local CI: `nix flake check` = typecheck + lint + tests + build + nixosTest.

## 9. Phases and exit criteria

### Phase 0 — Foundations
- Repo, monorepo, flake with devShell, Nix package build with pnpm, OCI image, minimal `nixosTest` green.
- Test environment (Podman pod: Pocket ID, Postgres, app) working; Bruno accesses it via SSH tunnel.
- Spikes with a written verdict: recurrence library (DST cases, day 31, COUNT/UNTIL); Web Push with actions
  from the SW in Chrome and Firefox (and Android Chrome).
- TickTick-style wireframe approved by Bruno (in parallel; does not block the technical foundations).
- **Exit:** `nix flake check` green (includes the native module's `nixosTest` against 26.11 answering HTTP); the
  same OCI image starts and answers HTTP with Docker **and** with Podman; in the test environment (via SSH tunnel to
  localhost) a real OIDC login against Pocket ID works and a user outside the group receives 403; the Web Push spike demonstrates
  an action from the SW with the tab closed.

### Phase 1a — Vertical slice
- Pocket ID login (with group control) → Inbox → create a weekly task with 2 reminders → push with the tab
  closed → snooze from the notification → complete → pending notifications cancelled → next week
  scheduled.
- **Exit (measurable):** Bruno sees the push with the tab closed; the snooze produces exactly one new
  notification; after completing, 0 pending jobs from the previous occurrence and exactly 2 for the next;
  a server restart with pending jobs neither duplicates nor loses notifications; a user without the group receives
  403 (automated tests).

### Phase 1b — Complete MVP
- Everything in section 5.
- **Exit:** all criteria in this document covered by tests; Bruno uses it daily for 2 weeks without
  data loss. Notification report that separates scheduled / accepted by the provider / discarded (expired)
  / clicked or actioned; 100% of due notifications delivered to the provider in < 60 s (OS or
  browser failures are counted separately), and Bruno reports no unseen notifications.

## 10. Open questions (do not block phase 0)
- Repository and license (pending from Bruno).
