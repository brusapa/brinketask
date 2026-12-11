# Deploying BrinkeTask

BrinkeTask is a single process that serves the JSON API (`/api/v1`) and the web app. It speaks
plain HTTP; put a reverse proxy in front of it that terminates HTTPS and forwards to it.
It needs a PostgreSQL database (version 18 is the tested one).

Two supported ways to run it:

- [OCI image](#docker--podman) with Docker or Podman (example `compose.yaml` included);
- [NixOS module](#nixos) that runs the native package as a hardened systemd service.

Both are built from the same Nix flake. Configuration is only through environment variables; see
the table in the [README](../README.md#configuration).

## Health and operations

- `GET /livez` — 200 while the process is alive (use for liveness probes).
- `GET /healthz` — 200 when the database answers `SELECT 1` within 2 seconds, 503 otherwise
  (use for readiness probes and monitoring). The 503 body only carries a stable code,
  `database_unreachable` or `timeout`; the underlying error is logged, never returned. At most one
  check query runs at a time, so frequent probes against a stalled database do not pile up.
- Logs are JSON lines on stdout (`BRINKETASK_LOG_LEVEL` controls verbosity).
- Database migrations are applied automatically on startup while holding a PostgreSQL advisory
  lock, so several instances can start at the same time. Set `BRINKETASK_MIGRATE=false` to run
  them yourself.
- `SIGTERM` triggers a graceful shutdown: in-flight requests finish, then the database pool closes.

## Docker / Podman

### Build and load the image

```sh
nix build .#image          # writes ./result (a docker-archive tarball), tag brinketask:dev
docker load < result       # or: podman load < result
```

The image runs as an unprivileged user (UID/GID 10001), listens on port 8080 and works identically
under Docker and rootless Podman. Its only contents are the Nix closure of the server package (the
bundled server, the web assets, the migrations, a small compiled launcher, Node.js (slim build)
and the shared libraries Node.js links against: glibc, OpenSSL, ICU, zlib, libuv, ...) plus CA
certificates, minimal `/etc/passwd`, `/etc/group` and `nsswitch.conf` files and an empty `/tmp`.
There is no shell, no coreutils and no package manager, so `docker exec ... sh` does not work;
debug from the host or with a sidecar container instead.

### Run it

```sh
docker run --rm -p 127.0.0.1:8080:8080 \
  -e DATABASE_URL=postgres://brinketask:secret@db-host:5432/brinketask \
  -e BRINKETASK_PUBLIC_URL=https://tasks.example.com \
  brinketask:dev
```

Secrets can be passed as files instead of variables, e.g. with a mounted secret:
`-e DATABASE_URL_FILE=/run/secrets/database_url -v ./database_url:/run/secrets/database_url:ro`.

### Compose

[`compose.yaml`](../compose.yaml) starts PostgreSQL and BrinkeTask, with BrinkeTask published
on `127.0.0.1:8080` only:

```sh
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"   # keep it: the database is initialised with it
export PUBLIC_URL=https://tasks.example.com          # passed as BRINKETASK_PUBLIC_URL
docker compose up -d     # or: podman compose up -d
curl http://127.0.0.1:8080/healthz
```

`POSTGRES_PASSWORD` is inserted verbatim into the app's `DATABASE_URL`, so it must be URL-safe
(letters, digits, `-`, `_`, `.`, `~`); a hex string as above is ideal. Characters such as `@`, `:`,
`/`, `?`, `#` or `%` break the connection URI and the app fails to start.

The app container is hardened: read-only root file system with a `tmpfs` on `/tmp`, all Linux
capabilities dropped and `no-new-privileges`.

For anything beyond a test, store `POSTGRES_PASSWORD` in an `.env` file next to `compose.yaml`
(readable only by you) and back up the `db-data` volume.

## NixOS

The flake exposes `nixosModules.default`, which adds `services.brinketask`. It runs the native
package (not a container) as a systemd service with a dynamic, unprivileged user and a strict
sandbox (`ProtectSystem=strict`, `NoNewPrivileges`, no capabilities, system call filter, ...).

### Example with a local database and nginx

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    brinketask.url = "github:brusapa/brinketask";
  };

  outputs = { nixpkgs, brinketask, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        brinketask.nixosModules.default
        {
          services.brinketask = {
            enable = true;
            publicUrl = "https://tasks.example.com";
            # Creates the database and role "brinketask" in the local PostgreSQL and connects
            # through the Unix socket with peer authentication (no password needed).
            database.createLocally = true;
            # Non-secret settings; booleans become "true"/"false".
            settings.BRINKETASK_LOG_LEVEL = "info";
            # Secrets (later: OIDC client secret, VAPID keys) go in a file outside the Nix store,
            # e.g. managed by sops-nix or agenix:
            # environmentFile = "/run/secrets/brinketask.env";
          };

          services.nginx = {
            enable = true;
            recommendedProxySettings = true;
            recommendedTlsSettings = true;
            virtualHosts."tasks.example.com" = {
              enableACME = true;
              forceSSL = true;
              locations."/".proxyPass = "http://127.0.0.1:8080";
            };
          };
        }
      ];
    };
  };
}
```

The package is built with the flake's own pinned nixpkgs (the tested combination). Overriding it
with `brinketask.inputs.nixpkgs.follows = "nixpkgs"` also works on NixOS 26.11, but may require a
new pnpm dependency hash if your nixpkgs ships a different pnpm version.

### Options

| Option | Default | Description |
| --- | --- | --- |
| `enable` | `false` | Enable the service. |
| `package` | flake package | BrinkeTask package to run. |
| `host` | `"127.0.0.1"` | Listen address. |
| `port` | `8080` | Listen port. |
| `publicUrl` | `null` | Public URL (sets `BRINKETASK_PUBLIC_URL`). |
| `environmentFile` | `null` | systemd `EnvironmentFile` for secrets, e.g. `DATABASE_URL=...`. An absolute path string outside the Nix store (`"/run/secrets/brinketask.env"`); path literals such as `./secrets.env` are rejected because Nix would copy them into the store. |
| `settings` | `{ }` | Extra environment variables (no secrets: they end up in the Nix store). `HOST`, `PORT`, `BRINKETASK_PUBLIC_URL` and `DATABASE_URL` are rejected; use the options above or `environmentFile`. |
| `database.createLocally` | `false` | Provision a local PostgreSQL database and role (peer auth over the Unix socket). |
| `database.name` / `database.user` | `"brinketask"` | Database name; `user` is always the service's (dynamic) system user and, with `createLocally`, also the database role (both names must then be equal). |
| `openFirewall` | `false` | Open `port` in the firewall (not needed behind a local reverse proxy). |

### External database

Leave `database.createLocally = false` and provide the connection URL in the environment file:

```sh
# /run/secrets/brinketask.env (mode 0400, owned by root)
DATABASE_URL=postgres://brinketask:secret@db.example.com:5432/brinketask
```

### Tests

`nix flake check` boots a NixOS VM with the module (`database.createLocally = true`) behind nginx
with a self-signed certificate and checks `/livez`, `/healthz`, the API and the SPA over HTTPS,
that a variable from a root-owned `environmentFile` reaches the service, and the sanitized 503
health response when PostgreSQL refuses connections. An evaluation-only check
(`checks.module-eval`) proves that `environmentFile` accepts runtime path strings and rejects path
literals and store paths, and that the `settings` assertions fire.
