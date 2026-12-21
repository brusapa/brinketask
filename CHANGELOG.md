# Changelog

All notable changes to BrinkeTask are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `checks.<system>.nixos-guide`: NixOS VM test that rehearses the deployment guide (the NixOS example
  and its backup, off-host copy, and restore commands are extracted from `docs/deployment.md`).
- Deployment guide: **Automated backups** (NixOS `services.postgresqlBackup` with off-host copy,
  Compose/Podman systemd timer), a "what to back up" table, and a tested restore for plain SQL dumps.

### Fixed

- Deployment guide: the Compose restore block silently skipped the restore (`docker compose exec -T`
  consumed the script from stdin); NixOS example lacked the required ACME terms; secret-file and
  VAPID key handling, Compose prerequisites, and local-image instructions were incomplete or wrong.

## [0.1.0] - 2026-12-19

First MVP release completing Phase 0 (foundations), Phase 1a (vertical slice), and Phase 1b
(complete web MVP).

### Added

- Licensed under AGPL-3.0-or-later (`LICENSE`, package metadata, Nix `meta.license`, OCI
  `org.opencontainers.image.licenses` label).

#### Foundations, packaging, and deployment (Phase 0 & release)
- TypeScript pnpm monorepo: `packages/core` (pure domain logic, Zod schemas, Temporal date and
  recurrence engine, quick-add parser, fractional sort keys), `apps/server` (single-process
  Node.js + Hono API, static SPA host, and reminder scheduler), and `apps/web` (React + Vite +
  Tailwind v4 + shadcn/ui SPA).
- PostgreSQL 18 schema and versioned Drizzle SQL migrations (`0000`–`0008`), applied automatically
  on startup under a PostgreSQL advisory lock.
- Nix flake targeting `nixpkgs` `nixos-26.11`: `packages.brinketask`, `packages.image` (minimal,
  shell-less OCI image with built-in `/bin/brinketask --healthcheck` probe and OCI labels),
  `nixosModules.default` (`services.brinketask` with `DynamicUser`, `PrivateUsers`,
  `LoadCredential` secret delivery, and `database.createLocally`), `devShells.default`, and
  `checks` (`quality`, `nixos`, `nixos-login`, `module-eval`, `format`, `shellcheck`, `actionlint`).
- GitHub Actions CI (`nix flake check`) and GHCR OCI image publishing workflow
  (`ghcr.io/brusapa/brinketask`, `linux/amd64`, tagged `vX.Y.Z`, `latest`, and `edge`).
- Hardened `compose.yaml` recipe (PostgreSQL 18 + BrinkeTask using file-based secrets), Podman
  Quadlet example, and complete deployment guide in `docs/deployment.md`.
- Rootless Podman development/test environment (`dev/testenv/`) with PostgreSQL, pinned
  Pocket ID v2.19.3, smoke checks, and Playwright E2E suite.

#### Authentication and security
- OIDC-only authentication (Authorization Code + PKCE S256, `openid profile email groups`,
  discovery via `/.well-known/openid-configuration`, tested with Pocket ID v2.19.3).
- Group-based admission (`BRINKETASK_OIDC_ALLOWED_GROUP`, default `brinketask`), revalidated on
  every login; non-members receive HTTP 403 without creating accounts.
- Stateful PostgreSQL sessions with `__Host-brinketask-session` (`HttpOnly; Secure; SameSite=Lax`)
  cookies, 30-day sliding and absolute expiry, and periodic expired-session cleanup.
- Strict CSRF `Origin` enforcement against `BRINKETASK_PUBLIC_URL`, trusted reverse-proxy
  `X-Forwarded-For` resolution (`BRINKETASK_TRUST_PROXY`), and multi-user-ready isolation scoped by
  `list_members` (returning 404 for foreign resources).

#### Tasks, organization, and recurrence (Phase 1a & 1b)
- Folders (one level), project lists with colors and fixed immutable Inbox, tags, 4 priority levels
  (none, low, medium, high), single-level subtasks, checklists, and fractional-index manual
  ordering with drag-and-drop and keyboard reordering.
- Optimistic concurrency (`version`) with conflict recovery, soft delete with undo, and automatic
  30-day trash purge.
- Temporal-based RFC 5545/7529 recurrence engine (`RSCALE=GREGORIAN;SKIP=BACKWARD` for day 29–31
  clamping, `repeat_from=due|completion`, `COUNT` and inclusive civil `UNTIL`, DST-safe wall-clock
  disambiguation, floating and pinned IANA regional time zones, skip occurrence, and append-only
  completion history with 10-second UI undo).

#### Reminders, scheduler, and Web Push
- Up to 5 reminders per task (offset reminders for timed tasks; day/time reminders for all-day
  tasks with configurable default time, 06:00 by default).
- Durable in-process reminder scheduler (`SELECT ... FOR UPDATE SKIP LOCKED`, exponential-backoff
  retries, 1-hour late-delivery discard, automatic 404/410 subscription revocation, SSRF-hardened
  outbound HTTP delivery).
- Encrypted Web Push (RFC 8291 `aes128gcm` + RFC 8292 VAPID) with Service Worker action buttons
  (Complete, Snooze +10 min / +1 h / Tomorrow) authenticated by single-use, generation-bound
  action tokens, device subscription management, and a test notification button.
- Health endpoints (`/livez`, `/healthz` covering PostgreSQL and scheduler liveness/overdue lag)
  and the notification delivery/latency report (`/api/v1/notifications/report` and Settings UI)
  tracking the 60-second delivery SLA.

#### Web interface, views, search, and accessibility
- Responsive 3-column TickTick-style layout with smart lists (**Today** with Overdue section,
  **Tomorrow**, **Next 7 Days**, **Inbox**, **Completed**), list views, and tag views.
- Quick add with `#tag`, `!high|!medium|!low`, and `^List` shortcuts plus bounded English date
  parsing with dismissible chips.
- Full-text and trigram search across task titles, descriptions, and checklist items
  (`/api/v1/search`).
- Per-user preferences (regional time zone with browser-mismatch notice, week start, date format,
  24 h/12 h time format, default all-day reminder time, System/Light/Dark theme), keyboard
  shortcuts, ICU MessageFormat i18n catalog (`en`), and WCAG 2.2 AA accessibility.

[Unreleased]: https://github.com/brusapa/brinketask/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/brusapa/brinketask/releases/tag/v0.1.0
