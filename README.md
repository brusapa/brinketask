# BrinkeTask

A self-hosted, TickTick-style task manager: projects/lists, reliable reminders (Web Push) and recurring tasks.
Web first; Android later. Single-user today, multi-user ready. Authentication via OIDC only (e.g. Pocket ID).

**Status:** v0.1.0, the complete web MVP (Phases 0, 1a and 1b). See [CHANGELOG.md](CHANGELOG.md).

## Features
- **Organization:** folders, color-coded lists, tags, four priorities, subtasks (one level) and checklists;
  drag and drop, context menus and multi-select.
- **Smart lists:** Today (with an Overdue section), Tomorrow, Next 7 Days, Inbox and Completed; sort by
  manual order, date or priority.
- **Recurring tasks** (TickTick model): daily, weekly, monthly ("day N" or "Nth weekday", including "last")
  and yearly rules with intervals, end date or count; repeat from the due date or from completion; skip and
  undo. Correct across DST changes and short months.
- **Reliable reminders:** up to five per task, durable scheduler (no duplicates or losses across restarts),
  Web Push with the tab closed and notification actions (Complete, Snooze +10 min / +1 h / Tomorrow).
- **Quick add** with chips: `#tag`, `!high`, `^List` and simple English dates (`tomorrow 9am`, `fri 18:00`,
  `24/12`).
- **Search** over titles, descriptions and checklists (`/` shortcut) and keyboard shortcuts.
- **Preferences:** time zone (floating or pinned per task), week start, date and time formats, light/dark
  theme following the system; notification delivery report.
- **Self-hosting:** one process plus PostgreSQL; OCI image for Docker/Podman and a NixOS module; OIDC-only
  login restricted to a group.

## Documents
- [CHANGELOG.md](CHANGELOG.md) — release notes
- [docs/deployment.md](docs/deployment.md) — production deployment guide (NixOS, Docker/Podman, reverse proxy, Pocket ID, Web Push, operations)
- [docs/api.md](docs/api.md) — REST API reference (`/api/v1`)
- [docs/domain/recurrence.md](docs/domain/recurrence.md) — recurrence and reminder semantics
- [SPEC-MVP.md](SPEC-MVP.md) — MVP specification (source of truth, together with DECISIONS.md)
- [DATA-MODEL.md](DATA-MODEL.md) — data model
- [DECISIONS.md](DECISIONS.md) — decision log
- [PROCESS.md](PROCESS.md) — AI-agent development workflow
- [MODELS.md](MODELS.md) — which AI model does what
- [research/](research/) — background research (frozen, context only)
- [reviews/](reviews/) — cross-model reviews
- [design/](design/) — UI briefs, prototypes and decisions ([design/ui-decisions.md](design/ui-decisions.md))

## Repository layout
- `packages/core` — pure domain code shared by server and web: Zod schemas, the Temporal-based date and
  recurrence engine, reminder and snooze rules, smart-list classification, the quick-add parser and sort keys
- `apps/server` — Node.js + Hono API server; also serves the built SPA; Drizzle migrations in `apps/server/drizzle`
- `apps/web` — React + Vite + Tailwind v4 + shadcn/ui single-page app (i18n catalogs in `src/i18n/locales`)
- `nix/` — Nix package, OCI image, NixOS module and checks (wired up in `flake.nix`)
- `dev/testenv/` — scripts for the Podman test environment (Postgres + test Pocket ID + app)

## Development quick start
Requires [Nix](https://nixos.org/download) with flakes enabled. The dev shell provides Node.js 24, pnpm and PostgreSQL.

```sh
nix develop
pnpm i

# A throwaway local PostgreSQL that only you can reach: TCP is disabled and the Unix socket lives
# in a private directory (mode 0700), so the passwordless "trust" login is not open to other
# local users. PGDATA/PGHOST also point psql, createdb and pg_ctl at it.
export PGDATA="$PWD/.pgdata" PGHOST="$PWD/.pgsocket"
mkdir -p "$PGHOST" && chmod 0700 "$PGHOST"
initdb -U postgres --auth=trust
pg_ctl -l "$PGDATA/log" -o "-c listen_addresses='' -c unix_socket_directories='$PGHOST'" start
createdb -U postgres brinketask

export DATABASE_URL="postgres://postgres@/brinketask?host=$PGHOST"
# API on http://127.0.0.1:8080, Vite dev server on http://localhost:5173 (proxies /api)
HOST=127.0.0.1 pnpm dev
```

Stop the database with `pg_ctl stop` (in a shell with the same `PGDATA`/`PGHOST`); delete
`.pgdata` and `.pgsocket` to start over. Unix socket paths are limited to about 100 characters, so
use a shorter `PGHOST` if the checkout is deeply nested.

Quality gates (the same ones CI runs):

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
nix flake check -L   # the above in the Nix sandbox + build + NixOS VM test (needs KVM)
nix fmt              # format Nix files
```

Server integration tests against a real database run when `BRINKETASK_TEST_DATABASE_URL` is set
(the Nix check does it automatically). Database schema changes: edit `apps/server/src/db/schema.ts`
and run `pnpm --filter @brinketask/server db:generate`.

Test environment with PostgreSQL, a test Pocket ID and the app in a rootless Podman pod, reachable
through an SSH tunnel: see [dev/testenv/README.md](dev/testenv/README.md) (`dev/testenv/up.sh`).

After changing dependencies (`pnpm-lock.yaml`), update the pnpm dependency `hash` in
`nix/package.nix`: set it to `lib.fakeHash`, run `nix build .#brinketask` and copy the `got:` hash.

## Build

```sh
nix build .#brinketask   # ./result/bin/brinketask (server + web assets)
DATABASE_URL=postgres://user:pass@localhost/brinketask ./result/bin/brinketask

nix build .#image        # OCI image brinketask:dev
docker load < result     # or: podman load < result
```

## Configuration
Only through environment variables. Secrets also accept a `<NAME>_FILE` variant pointing to a file.

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` (`_FILE`) | — (required) | `postgres://` connection URL. Unix sockets: `postgresql://user@/db?host=/run/postgresql` |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | Listen address (plain HTTP; terminate TLS in a reverse proxy) |
| `BRINKETASK_PUBLIC_URL` | — | Public URL as seen by users (e.g. `https://tasks.example.com`); required for login. Every non-GET/HEAD request must carry an `Origin` equal to it (CSRF) |
| `BRINKETASK_OIDC_ISSUER` | — | OIDC issuer URL (`https://`; `http://` only on localhost). Unset: login is disabled |
| `BRINKETASK_OIDC_CLIENT_ID` | — | OIDC client id (required with the issuer) |
| `BRINKETASK_OIDC_CLIENT_SECRET` (`_FILE`) | — | OIDC client secret (required with the issuer) |
| `BRINKETASK_OIDC_REDIRECT_URI` | `${BRINKETASK_PUBLIC_URL}/auth/callback` | Redirect URI registered at the identity provider |
| `BRINKETASK_OIDC_ALLOWED_GROUP` | `brinketask` | Only users with this group in the `groups` claim may log in |
| `BRINKETASK_DEFAULT_TIME_ZONE` | `Europe/Madrid` | Time zone of new users (an IANA region zone, not a fixed offset) |
| `BRINKETASK_TRUST_PROXY` | — | IPs/CIDRs of reverse proxies whose `X-Forwarded-For` is trusted (comma-separated) |
| `BRINKETASK_SCHEDULER` | `true` | Run the in-process reminder scheduler loop (`false` disables claiming/sending on this replica) |
| `BRINKETASK_PURGE_INTERVAL_SECONDS` | `900` | Interval in seconds (10–86400) for periodic maintenance (expired sessions, OIDC states, action tokens, and 30-day trash purge) |
| `BRINKETASK_VAPID_PUBLIC_KEY` | — | Base64url P-256 public VAPID key for Web Push (set all three `VAPID_*` vars or none) |
| `BRINKETASK_VAPID_PRIVATE_KEY` (`_FILE`) | — | Base64url P-256 private VAPID key for Web Push (rotating keys invalidates all subscriptions) |
| `BRINKETASK_VAPID_SUBJECT` | — | VAPID contact URI (`mailto:` or `https://`) |
| `BRINKETASK_MIGRATE` | `true` | Apply database migrations at startup (under a Postgres advisory lock) |
| `BRINKETASK_STATIC_DIR` | bundled web assets | Directory with the built SPA |
| `BRINKETASK_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |

Endpoints: `GET /livez` (process alive), `GET /healthz` (database and reminder scheduler health;
otherwise 503 with stable error codes, details only in the log), `GET /api/v1/meta` (name and
version), `GET /api/v1/me` (signed-in profile or 401), `GET /auth/login`, `GET /auth/callback`,
`POST /auth/logout`, and `/api/v1/*` (see [docs/api.md](docs/api.md)). Logs are JSON lines on
stdout.

## Deployment
Published OCI image (`ghcr.io/brusapa/brinketask`, Docker / Podman) with an example
[`compose.yaml`](compose.yaml), or natively on NixOS with the flake module (tested against
NixOS 26.11). Minimal NixOS example (login needs the OIDC settings; reminders need the VAPID keys):

```nix
{
  inputs.brinketask.url = "github:brusapa/brinketask/v0.1.0";

  outputs = { nixpkgs, brinketask, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        brinketask.nixosModules.default
        {
          services.brinketask = {
            enable = true;
            publicUrl = "https://tasks.example.com"; # behind your HTTPS reverse proxy
            database.createLocally = true;
            settings = {
              BRINKETASK_OIDC_ISSUER = "https://id.example.com";
              BRINKETASK_OIDC_CLIENT_ID = "brinketask";
              # Runtime paths outside the Nix store (sops-nix, agenix...), loaded via LoadCredential.
              BRINKETASK_OIDC_CLIENT_SECRET_FILE = "/run/secrets/brinketask/oidc_client_secret";
            };
            push = {
              vapidPublicKey = "<base64url VAPID public key>";
              vapidSubject = "mailto:admin@example.com";
              vapidPrivateKeyFile = "/run/secrets/brinketask/vapid_private_key";
            };
          };
        }
      ];
    };
  };
}
```

See [docs/deployment.md](docs/deployment.md) for the step-by-step guide: Pocket ID client, VAPID key generation,
reverse proxy, Docker/Podman, all module options, upgrades and backups.

## License
BrinkeTask is free software licensed under the [GNU Affero General Public License v3.0 or later](LICENSE)
(`AGPL-3.0-or-later`). If you run a modified version as a network service, you must offer its source code to
its users (AGPL section 13).
