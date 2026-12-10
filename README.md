# BrinkeTask

A self-hosted, TickTick-style task manager: projects/lists, reliable reminders (Web Push) and recurring tasks.
Web first; Android later. Single-user today, multi-user ready. Authentication via OIDC only (e.g. Pocket ID).

**Status:** phase 0 (foundations). Project skeleton only: no task features yet.

## Documents
- [SPEC-MVP.md](SPEC-MVP.md) — MVP specification (source of truth, together with DECISIONS.md)
- [DATA-MODEL.md](DATA-MODEL.md) — data model
- [DECISIONS.md](DECISIONS.md) — decision log
- [PROCESS.md](PROCESS.md) — AI-agent development workflow
- [MODELS.md](MODELS.md) — which AI model does what
- [research/](research/) — background research (frozen, context only)
- [reviews/](reviews/) — cross-model reviews of the plan
- [design/](design/) — UI briefs, prototypes and decisions ([design/ui-decisions.md](design/ui-decisions.md))
- [docs/deployment.md](docs/deployment.md) — deployment guide (Docker/Podman, NixOS)

## Repository layout
- `packages/core` — pure domain code shared by server and web (Zod schemas, version)
- `apps/server` — Node.js + Hono API server; also serves the built SPA; Drizzle migrations in `apps/server/drizzle`
- `apps/web` — React + Vite + Tailwind v4 + shadcn/ui single-page app (i18n catalogs in `src/i18n/locales`)
- `nix/` — Nix package, OCI image, NixOS module and checks (wired up in `flake.nix`)

## Development quick start
Requires [Nix](https://nixos.org/download) with flakes enabled. The dev shell provides Node.js 24, pnpm and PostgreSQL.

```sh
nix develop
pnpm i

# A throwaway local PostgreSQL (any reachable Postgres works)
initdb -D .pgdata -U postgres --auth=trust
pg_ctl -D .pgdata -o "-k /tmp -c listen_addresses=127.0.0.1" -l .pgdata/log start
createdb -h 127.0.0.1 -U postgres brinketask

export DATABASE_URL=postgres://postgres@127.0.0.1:5432/brinketask
pnpm dev   # API on http://localhost:8080, Vite dev server on http://localhost:5173 (proxies /api)
```

Quality gates (the same ones CI runs):

```sh
pnpm typecheck && pnpm lint && pnpm test && pnpm build
nix flake check -L   # the above in the Nix sandbox + build + NixOS VM test (needs KVM)
nix fmt              # format Nix files
```

Server integration tests against a real database run when `BRINKETASK_TEST_DATABASE_URL` is set
(the Nix check does it automatically). Database schema changes: edit `apps/server/src/db/schema.ts`
and run `pnpm --filter @brinketask/server db:generate`.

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
| `BRINKETASK_PUBLIC_URL` | — | Public URL as seen by users (e.g. `https://tasks.example.com`) |
| `BRINKETASK_MIGRATE` | `true` | Apply database migrations at startup (under a Postgres advisory lock) |
| `BRINKETASK_STATIC_DIR` | bundled web assets | Directory with the built SPA |
| `BRINKETASK_LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |

Endpoints: `GET /livez` (process alive), `GET /healthz` (database reachable, 503 otherwise),
`GET /api/v1/meta` (name and version). Logs are JSON lines on stdout.

## Deployment
OCI image (Docker / Podman) with an example [`compose.yaml`](compose.yaml), or natively on NixOS
with the flake module (tested against NixOS 26.11). Minimal NixOS example:

```nix
{
  inputs.brinketask.url = "github:brusapa/brinketask";

  outputs = { nixpkgs, brinketask, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      modules = [
        brinketask.nixosModules.default
        {
          services.brinketask = {
            enable = true;
            publicUrl = "https://tasks.example.com";
            database.createLocally = true;
          };
        }
      ];
    };
  };
}
```

See [docs/deployment.md](docs/deployment.md) for Docker/Podman, all module options and the reverse proxy.

## License
Not decided yet. Until a license is added, all rights are reserved.
