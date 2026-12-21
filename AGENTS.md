# BrinkeTask — Agent Guide

BrinkeTask is a personal, self-hosted, TickTick-style web task manager: project lists, reliable Web Push reminders (delivered with the tab closed), and repeating tasks. Web ships first (Android later); single-user today, multi-user ready from day one. Authentication is **OIDC-only** (tested with Pocket ID v2.19.3).

## Source of truth & required reading

Read these before changing code or docs (if documents conflict, `DECISIONS.md` wins):

- `DECISIONS.md` — binding architectural and product decisions.
- `SPEC-MVP.md` — MVP scope, features, auth, deployment, and quality criteria.
- `DATA-MODEL.md` — PostgreSQL schema, invariants, lock/idempotency rules.
- `PROCESS.md` — multi-agent workflow, branching, commits, review policy.
- `docs/CONVENTIONS.md` — distilled rules from past reviews + pre-finish self-review checklist.
- `docs/api.md`, `docs/deployment.md`, `docs/domain/recurrence.md` — current REST, ops, and recurrence references.
- `research/` and `spikes/` are **frozen historical context**: never implement from `research/` alone and do not modify either tree.

## Repository layout

- `packages/core` — pure shared domain package (Zod schemas, RFC 5545/7529 recurrence, Temporal dates/reminders/snooze, IANA regional time zones, fractional sort keys). Zero server dependencies; never use `Date` for calendar logic.
- `apps/server` — single-process Node.js + Hono server serving `/api/v1`, `/auth/*`, the built SPA, and the in-process reminder scheduler.
- `apps/web` — React + Vite + Tailwind v4 + shadcn/ui SPA (`apps/web/src/i18n/locales/en.json` for ICU i18n).
- `nix/` — Nix package (`nix/package.nix`), OCI image (`nix/image.nix`), NixOS module (`nix/module.nix`), and flake checks (`nix/tests/`). Wired in `flake.nix` against `nixpkgs` `nixos-26.11`.
- `dev/testenv/` — rootless Podman pod scripts (PostgreSQL + pinned Pocket ID v2.19.3 + app), smoke check, and Playwright E2E suite.
- `compose.yaml` — hardened Docker/Podman Compose example (deployment guide in `docs/deployment.md`).
- `docs/`, `design/`, `tasks/`, `reviews/` — docs, UI prototypes/decisions, task briefs/reports, and cross-model reviews.

## Key subsystem map

| Area | Paths |
| --- | --- |
| DB schema & migrations | `apps/server/src/db/schema.ts`, `apps/server/drizzle/0000_baseline.sql`..`0008_notification_report_and_tokens.sql`, `apps/server/src/db/migrate.ts`, `apps/server/drizzle.config.ts` |
| Shared schemas & domain | `packages/core/src/schemas.ts`, `task-schemas.ts`, `org-schemas.ts`, `push-schemas.ts`, `smart-lists.ts`, `search-schemas.ts`, `me.ts`, `rrule.ts`, `recurrence.ts`, `dates.ts`, `reminders.ts`, `time-zone.ts`, `zone-links.generated.ts`, `sort-key.ts` |
| Auth, sessions & HTTP | `apps/server/src/auth/` (`routes.ts`, `oidc.ts`, `sessions.ts`, `login-states.ts`, `users.ts`, `middleware.ts`, `cookies.ts`, `redirect.ts`, `expiry.ts`, `tokens.ts`, `purge.ts`), `apps/server/src/http/` (`origin.ts`, `client-ip.ts`, `secure-url.ts`) |
| Organization (folders, lists, tags) | `apps/server/src/org/` (`service.ts`, `routes.ts`) |
| Tasks & reminder jobs | `apps/server/src/tasks/` (`service.ts`, `views.ts`, `search.ts`, `routes.ts`, `reminder-jobs.ts`, `snapshot.ts`, `clock.ts`, `errors.ts`) |
| Scheduler & Web Push | `apps/server/src/scheduler/` (`scheduler.ts`, `health.ts`), `apps/server/src/push/` (`routes.ts`, `report.ts`, `subscriptions.ts`, `action-tokens.ts`, `web-push-provider.ts`, `outbound-policy.ts`, `payload.ts`, `provider.ts`) |
| Server wiring & config | `apps/server/src/app.ts`, `apps/server/src/main.ts`, `apps/server/src/config.ts`, `apps/server/src/secret-variables.json`, `apps/server/src/db/errors.ts`, `apps/server/src/db/client.ts`, `apps/server/src/maintenance/trash-purge.ts` |

## Commands (run inside `nix develop`)

`nix develop` provides Node.js 24, pnpm 12, PostgreSQL, `nixfmt`, `shellcheck`, and nixpkgs Playwright browsers.

### Fast local checks (unit tests only; DB integration tests skip without a DB URL)

```sh
pnpm typecheck
pnpm lint          # eslint . && prettier --check .
pnpm test          # core + web + server unit tests
pnpm build
pnpm --filter @brinketask/server exec drizzle-kit check
```

### Server DB integration tests (throwaway private-socket PostgreSQL)

```sh
tmp=$(mktemp -d)
export PGDATA="$tmp/pgdata" PGHOST="$tmp/pgsock"
mkdir -p "$PGHOST" && chmod 0700 "$PGHOST"
initdb -U postgres --auth=trust
pg_ctl -w -l "$tmp/pg.log" -o "-c listen_addresses= -c unix_socket_directories=$PGHOST" start
createdb -U postgres brinketask_test
export BRINKETASK_TEST_DATABASE_URL="postgres://postgres@/brinketask_test?host=$PGHOST"
pnpm --filter @brinketask/server test
pg_ctl -w stop && rm -rf "$tmp"
```

After editing `apps/server/src/db/schema.ts`, generate migrations with `pnpm --filter @brinketask/server db:generate`. After editing `pnpm-lock.yaml`, update the `pnpmDeps` hash in `nix/package.nix`.

### Nix checks & builds (CI parity)

```sh
nix build --no-link .#checks.x86_64-linux.quality -L          # typecheck, lint, unit + Postgres integration tests, build
nix build --no-link .#checks.x86_64-linux.format .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.module-eval -L
nix fmt -- --fail-on-change
nix flake check --no-write-lock-file -L                       # all checks incl. NixOS VM tests nixos, nixos-login & nixos-guide (needs KVM)
```

### Test environment (rootless Podman pod — unverified in this docs-only task)

Publishes only on `127.0.0.1` (`8080` app, `1411` Pocket ID); access via SSH tunnel (`dev/testenv/README.md`). Never touch the shared test pod unless your task explicitly requires it.

```sh
dev/testenv/up.sh           # build + load OCI image and start pod (idempotent)
dev/testenv/seed.sh         # create test group, alice/bob, and OIDC client (idempotent)
dev/testenv/status.sh       # health check
dev/testenv/e2e.sh          # Playwright login E2E against Pocket ID (non-destructive)
dev/testenv/down.sh         # stop/remove pod, keep volumes and generated state
dev/testenv/reset.sh --yes  # delete pod, volumes, and generated state
dev/testenv/smoke.sh        # DESTRUCTIVE: reset + up + seed + assertions
```

## Git, PR & review workflow

- **One task per branch/worktree.** Keep PRs small and focused; never push or merge unless asked.
- **Conventional Commits** (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`), split into small logical commits.
- **English only** for code, docs, comments, commit messages, and file names.
- **CI and cross-review:** `nix flake check -L` must pass before merging. Critical areas (auth, permissions, recurrence, reminders, migrations, NixOS) require two reviewers from model families different from the implementer (`PROCESS.md`).

## Hard rules

- **No secrets or private data in git:** never commit secrets, credentials, internal IPs, hostnames, usernames, personal emails, or absolute paths. Use RFC 5737 / `example.com` / `<user>@<test-host>` placeholders.
- **No `file://` links** anywhere in docs, reports, code, or comments.
- **OIDC-only auth:** never add passwords, local registration, or auth-bypass/skip-OIDC flags.
- **No `Date` for calendar logic:** use Temporal in `packages/core` and fixed injected clocks in tests.
- **Self-review before finishing:** check every change against `docs/CONVENTIONS.md` and run `git diff --check`.
