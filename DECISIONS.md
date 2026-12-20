# BrinkeTask — Decisions made

## 2026-12-10 (Bruno)
- **Users:** for now only Bruno. The schema and architecture will be multi-user and sharing-ready from day 1 (user_id/owner everywhere, list members table, permissions), but collaboration is not in phase 1.
- **MVP based on his real TickTick usage:**
  - project lists
  - reminders
  - repeating or periodic tasks
- **What bothers him about TickTick:**
  - that it is paid (BrinkeTask is free and self-hosted by him)
  - that location-based reminders work poorly
- **Future (not in the MVP):** context-based reminders: on arriving at a zone (geofence) or on detecting a specific wifi, e.g. the one at home. This requires the native mobile app.
- **Platform:** start with the **web**. Mobile comes later.

- **Hosting:** on another server, not on the agent's dev/test host. Deployment deliverables:
  - an OCI image that works the same with Docker and Podman, with an example compose file;
  - a Nix flake with packages and a NixOS module (`services.brinketask`) to deploy it natively.
- **Network:** it will be reachable from the Internet. Bruno puts a reverse proxy in front that terminates HTTPS. The app listens on plain HTTP: it needs public URL configuration, trusting the X-Forwarded-* headers, Secure cookies, and WebAuthn/Web Push origins derived from the public URL.
- **No TickTick import:** no import tool is needed.
- **Visual style:** very similar to TickTick (list sidebar, central list, detail panel on the right, quick add at the top). Take inspiration without copying logos or assets.

- **Theme:** light and dark, following the operating system (`prefers-color-scheme`), with a manual override option.
- **Primary color:** blue, TickTick-style.
- **Language:** the interface is in English at first, but prepared for i18n from day 1:
  - no text hardcoded in the code;
  - message catalogs, e.g. with ICU MessageFormat;
  - dates and numbers formatted with Intl according to the locale;
  - the quick add natural-language parser designed for multiple languages.
- **Login:** generic OIDC, compatible with Pocket ID:
  - Authorization Code + PKCE, with discovery via `/.well-known/openid-configuration`;
  - configured with issuer, client_id, client_secret and redirect URI;
  - users are created or linked by the issuer's `sub`, not by email;
  - optional: restrict access by group (Pocket ID `groups` claim).
  - **No internal authentication at all** (confirmed by Bruno): no passwords, no registration, no mode without an IdP. BrinkeTask only manages the session after the OIDC login.
  - Development and tests: Pocket ID in a local container, included in the development compose file.
  - Since only OIDC plus sessions are needed, a lightweight OIDC library (e.g. `openid-client`) is preferable to a full auth framework. Review decision D9 of the architecture document.

- **Access for Hermes (agent):** not in the MVP, but it must be designed in from the start:
  - clean, versioned HTTP API, with service tokens / personal access tokens issued per user (humans log in via OIDC, this access is for machines);
  - later, an MCP server on top of that API.
- **Notification channels:** only two:
  - Web Push in the browser;
  - push in the Android app, once it exists.
  - No email, ntfy, WhatsApp or other channels.
  - iOS is not ruled out, but is left without priority until needed. It is not implemented, although the shared code must not prevent it.
  - Bruno uses GrapheneOS with sandboxed Google Play, so FCM works. Android push: FCM first; the sending code is abstracted behind a "push provider" interface so UnifiedPush can be added later without changes.

- **Reminders:** in the MVP, multiple reminders per task and a snooze option. The persistent reminder ("constant reminder") is left for later.
- **Organization:** like TickTick:
  - folders that group lists;
  - tags;
  - 4 priority levels (none, low, medium, high).
- **MVP smart lists:** Today, Tomorrow, Next 7 Days, Inbox, Completed.
- **Subtasks:** one level of subtasks, plus a checklist inside each task, like TickTick.
- **Format:** by default, week starting on Monday, European date and 24 h time format. Everything is configurable per user.

- **Offline:** the web MVP works online only, but the foundation is prepared for offline:
  - UUIDs generated on the client;
  - `updated_at` and soft delete on all tables;
  - a change log on the server.
  - Real offline arrives with the mobile app.
- **Database:** Postgres.
- **Backend language:** TypeScript. TS monorepo: web in React, server in Node, and mobile with Expo later. Domain logic (recurrence, validations) is shared in a common package.
- **Repository and license:** public repository `brusapa/brinketask`; license **AGPL-3.0-or-later** (decided 2026-12-19,
  before the v0.1.0 release). The app must link to its source code for network users (AGPL section 13).
- **Backups:** they will be done, but later. Left out of the MVP, without blocking their inclusion (NixOS module and compose).
- **Target server:** NixOS 26.11 stable. The flake uses `nixpkgs` at `nixos-26.11` as an input and the module must evaluate against that version.

## After the cross-review (GPT-6.2 Astra + Gemini 4 Neon, 2026-12-10) — decided by Hermes
The full reviews are in `reviews/`. From now on `research/` is **frozen**: it is context only. The source of truth is DECISIONS.md and the future SPEC-MVP.md.
- **No sync engine or client-side SQLite in the MVP.** The API is REST (Hono + Zod with generated OpenAPI) and search uses Postgres FTS (`tsvector` + `pg_trgm`). PowerSync, Zero and similar are evaluated when Android starts.
- **Minimal foundation for future offline, multi-user and sync, without premature abstractions:**
  - UUIDv7;
  - `owner_id`, `list_id`, `created_at`, `updated_at`, `deleted_at` and `version` (optimistic concurrency);
  - `list_members` table.
  - The change_log is not in the MVP.
- **TickTick-style recurrence:** one active task whose date advances on completion, plus an immutable completion log (`task_completions`). Future occurrences are only projected (read-only) when the Calendar view arrives. An RRULE is stored with an IANA zone and `repeat_from` = due | completion.
- **Dates:** all-day tasks (DATE, no zone) are distinguished from tasks with date and time (instant + IANA zone).
- **Subtasks:** they are `tasks` with `parent_id`, single-level and with their own date and reminder. The checklist lives in its own table, not in JSONB.
- **A single deployable process:** Hono serves the API and the SPA, and the reminder scheduler runs in the same process, separable by flag. The scheduler:
  - claims work with `SELECT … FOR UPDATE SKIP LOCKED`;
  - records the pending work in the same transaction as the task;
  - uses idempotency keys per occurrence, reminder and subscription.
- **Web Push:**
  - `push_subscriptions` table per device, with purge on 404/410;
  - "Send test notification" button in settings;
  - delivery log;
  - `/healthz` checks the DB and the scheduler (age of the oldest pending notification).
- **Sessions:** stateful in Postgres, HttpOnly + Secure + SameSite=Lax cookie, CSRF via Origin check. In OIDC, state, nonce, PKCE, issuer and audience are validated. `TRUST_PROXY` is restricted to a specific IP or hop count. Accounts are identified by (issuer, sub).
- **Secrets on NixOS:** `client_secret` and the VAPID keys via `EnvironmentFile` (compatible with sops/agenix). The NixOS module runs the native package, not a container.
- **Web and mobile:** the web UI (React + Vite + shadcn/ui) is not shared with mobile. Only `packages/core` is shared (domain, Zod, recurrence, API client).
- **Storybook:** out of the MVP.
- **First delivery = vertical slice:**
  - login with Pocket ID;
  - one list;
  - one weekly task with 2 reminders.
  - Test: with the tab closed the push arrives, it is snoozed, it is completed, the pending notifications are cancelled and the following week is scheduled.
- **Phase 0:** validate early the flake (pnpm), the OCI image and a minimal `nixosTest` against 26.11, before writing the domain.
- **Review:** two reviewers from different families on critical changes (auth, permissions, recurrence, reminders, migrations, NixOS) and one on the rest. The author model never arbitrates its own code.

## Bruno's answers after the review (2026-12-10)
- ~~Test HTTPS with Caddy and an internal CA~~ → **superseded (2026-12-10):** access to the test environment **only through an SSH tunnel** to `localhost` (no Caddy or CA, no ports opened in nftables). See "Test environment" in SPEC-MVP.md §7.
- **Test Pocket ID:** a dedicated container on the dev/test host, not Bruno's real Pocket ID.
- **Access:** only members of the Pocket ID group `brinketask` get in. Configurable group, the `groups` claim is validated.
- **Repeating task:** on completing it, the checklist and subtasks are unchecked for the next occurrence.
- **Today** includes overdue tasks. **Next 7 Days** includes today.
- **Reminder for all-day tasks:** at **06:00** local time by default, configurable per user.
- **Travel:** "floating" by default: a task at 09:00 notifies at 09:00 in the current time zone. A task can be anchored to a specific zone.
- **Snooze buttons in the notification** (e.g. +10 min, +1 h, tomorrow) without opening the app. Requires an authenticated endpoint that the Service Worker can call in the background.

## Confirmations (2026-12-10)
- Bruno approves the details decided while drafting the SPEC: all-day reminder at 06:00, maximum 5 reminders per task, 30-day trash (invisible in the MVP), 10 s Undo, discard notifications more than 1 h late, session with an absolute 30-day expiry and default time zone Europe/Madrid.
- Quick add in the MVP: `#tag`/`!prio`/`^List` shortcuts and simple dates in English. Natural-language recurrence goes to phase 2.
- UI: the base is `design/proposals/gemini-a` (see design/ui-decisions.md).

## CI and image publishing (2026-12-10)
- **CI:** GitHub Actions on every pull request and on `main`: typecheck, lint, tests, Nix build and the NixOS module `nixosTest` (KVM on GitHub-hosted runners). Required to be green before Hermes merges.
- **Image publishing:** from phase 1, release images are published to `ghcr.io/brusapa/brinketask` (built with Nix, tagged by version and `latest`). The NixOS module keeps building from the flake and does not depend on the registry.

## Recurrence engine (P0-S1 review, 2026-12-11) — decided by Hermes
- **Day 29–31 clamping is expressed in the stored rule (RFC 7529), not as a private dialect:** editor monthly and yearly presets (including implicit-day presets) unconditionally store `RSCALE=GREGORIAN;SKIP=BACKWARD` (e.g. `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31`, `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY`). The parser accepts only `RSCALE=GREGORIAN` with `SKIP=BACKWARD|OMIT` (default `OMIT` per RFC 7529) and rejects other `RSCALE` values. In due-based recurrence, clamping to the last day of the month happens only when `SKIP=BACKWARD` is present; without it, standard RFC 5545 omit semantics apply (missing dates are skipped). **Approved by Bruno 2026-12-11.**
- **`repeat_from=completion` is restricted to plain interval rules:** validation enforces an explicit allowlist of RRULE parts present in the source string — only `FREQ`, `INTERVAL`, `COUNT`, and `UNTIL` are permitted (rejecting `WKST`, `RSCALE`, `SKIP`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, and `BYSETPOS` with a typed error, even when default-valued). The next date is `completion_civil_day + INTERVAL × FREQ unit` using Temporal `constrain` month/year arithmetic (e.g. Jan 31 + 1 month → Feb 28, independent of `SKIP`), preserving the original wall-clock time (mirroring TickTick's "N days/weeks/months/years after completion"). Completing early may intentionally move the due date backwards. **Approved by Bruno 2026-12-11.**
- **Civil day of completion uses the user's profile time zone:** following SPEC §5.3, the civil day of completion is always computed in `users.time_zone`, including for pinned-zone tasks; the resulting civil date then receives the task's original wall-clock time in its effective zone. **Approved by Bruno 2026-12-11.**
- **Timed reminders "N days before" use civil-day arithmetic from civil parts:** `offset_minutes` is split into `days = floor(offset_minutes / 1440)` and `rest = offset_minutes % 1440`. The day-shifted target is built from civil parts (`resolveWallClock(due_date.subtract({ days }), due_time, effective_zone)`, DST-compatible disambiguation) so a DST-gap shift on `due_date` does not carry into the earlier day, then `rest` is subtracted as exact elapsed minutes. Thus "1 day before 2026-03-29 02:30 `Europe/Madrid`" fires at `2026-03-28 02:30+01:00` (`01:30Z`), "1 day before 09:00" stays at `09:00` across DST transitions, and "90 minutes before" is exact. **Approved by Bruno 2026-12-11.**
- **Horizon bounds, create/update validation, stored-rule leniency & completion exhaustion:** On create/update, `parseRRule` (default strict mode) caps `INTERVAL × FREQ unit` within the 200-year horizon (`YEARLY <= 200`, `DAILY`/`WEEKLY`/`MONTHLY <= 999`), and endpoints validate rules with `assertHasOccurrence(rule, anchor)` (enforcing the same strict per-frequency interval cap with `RRuleParseError` for both string and `ParsedRRule` inputs, and rejecting unsatisfiable rules with `RecurrenceExhaustedError` → HTTP 400). **Principle:** completing or skipping a stored task never throws because of a validation limit that is stricter than what may already be stored; it ends the series instead. Accordingly, `nextOccurrence` uses a lenient stored-rule parse path (`mode: 'stored'`) accepting any `INTERVAL` in `1..999` for every `FREQ`, then applies the existing count/cutoff/horizon logic (malformed/unparseable rules still throw `RRuleParseError`). On complete/skip, horizon exhaustion ends the series cleanly (`status: 'ended'`, `reason: 'count'` when `COUNT` is set, `'exhausted'` otherwise). Caller-provided `horizonYears` is validated as an integer in `1..1000` (`RecurrenceValidationError`) before any Temporal arithmetic or position consumption in `nextOccurrence` and the exported search helpers.
- **Regional IANA time zones:** One shared validator (`normalizeRegionTimeZone`, with throwing domain wrapper `validateIanaTimeZone`) is used across recurrence, configuration, and `/api/v1/me` inputs. It case-normalizes identifiers (`europe/madrid` → `Europe/Madrid`, `utc` → `UTC`), rejects fixed offsets (`+01:00`, `-0530`, `Z`), `Etc/GMT±N` / `GMT±N` fixed-offset aliases, and identifiers unsupported by `Temporal` or outside the supported primary zone set (**Approved by Bruno 2026-12-11**). IANA link → primary-id resolution (always returning IANA primary ids such as `Asia/Kolkata` and `Europe/Kyiv`, never CLDR legacy aliases) and mapping UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, etc.) to `UTC` are **implemented in P1-T1**.
- **Snooze 'Tomorrow'** = the civil day after the day of the action (in the task's effective zone) at the wall-clock time at which the reminder fired (all-day tasks: the user's default reminder time). Proposed by Hermes, approved by Bruno 2026-12-11.
- **Server runtime and Temporal polyfill:** Node >= 26 with native `globalThis.Temporal` is the target server runtime. The guarded `await import('temporal-polyfill/global')` bootstrap is the only supported fallback (e.g. if a host or CI runner uses Node 24 LTS). `--harmony-temporal` is not recommended because it is experimental and rejected by Node in `NODE_OPTIONS`.

## Pocket ID version (P0-T3 review, 2026-12-11)
- **Supported/tested Pocket ID = the version in the targeted nixpkgs release (26.11: 2.19.3).** Production runs the `pocket-id` package of nixpkgs nixos-26.11; the test environment (`dev/testenv`) pins `ghcr.io/pocket-id/pocket-id:v2.19.3` by tag and digest, and the smoke and e2e tests run against it. Moving to another Pocket ID version follows the nixpkgs release BrinkeTask targets. **Approved by Bruno 2026-12-11.**

## Reopen semantics (PR #45 review, 2026-12-19; updated 2026-12-20)
- ~~Reopen supersedes the series-ending completion without appending a row (2026-12-19)~~ → **superseded (2026-12-20, decided by Hermes/Opus):** inferring reopen from mutable task recurrence fields broke when users edited a task's recurrence after reopening or edited rules away and back without reopening.
- **Reopen records a durable append-only `kind = 'reopened'` reversal row in `task_completions`:** migration `0009_task_completions_reopened.sql` extends `task_completions_kind_check` to `('completed', 'skipped', 'reverted', 'reopened')` and `task_completions_reverts_check` to require `reverts_id IS NOT NULL` for `kind IN ('reverted', 'reopened')` (and `NULL` otherwise; `task_completions_reverts_id_key` ensures at most one reversal/reopen per completion). `POST /api/v1/tasks/:id/reopen` appends a `kind = 'reopened'` row referencing the superseded completion (when one exists; cascade-completed subtasks have no completion row of their own) with `completed_at` = reopen time, `completed_by` = caller, copied occurrence fields, and `snapshot = { "taskVersion": <version before reopen> }`. `task_completions` remains strictly append-only (never updated or deleted). One shared SQL predicate (`isCurrentCompletionSql`: `kind IN ('completed', 'skipped')` with no `reverted` or `reopened` row referencing it) governs the per-occurrence uniqueness guard, `GET /api/v1/views/completed`, `POST /api/v1/tasks/:id/undo` (`409 cannot_undo` on reopened completions), and `reopen`'s own completion lookup. For series-ended recurring tasks, `reopen` restores `occurrence_count` from the ending completion's snapshot only when the task still belongs to the series that ended (rule unchanged since that completion).

## Technical consequences
- Reminders on web: they need Web Push sent from the server (Service Worker + VAPID). The server has a reminder scheduler from the MVP.
- Web Push on iOS only works with the PWA installed on the home screen (verify current status).
- Location or wifi reminders (future):
  - Native geofencing is reliable on iOS and Android, though with a region limit (iOS ~20).
  - Detecting a wifi in the background is heavily restricted, especially on iOS (verify). Alternative: iOS Shortcuts automation / Tasker on Android that calls the BrinkeTask API.
  - Data model prepared: a reminder has `trigger` = {time | location | wifi}.
- Since we start with the web, the sync spike can prioritize the web; the mobile client will reuse the shared logic.
