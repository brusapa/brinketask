# Deploying BrinkeTask

BrinkeTask is a single process that serves the JSON API (`/api/v1`) and the web app. It speaks
plain HTTP; put a reverse proxy in front of it that terminates HTTPS and forwards to it.
It needs a PostgreSQL database (version 18 is the tested one).

Two supported ways to run it:

- [OCI image](#docker--podman) with Docker or Podman (example `compose.yaml` included);
- [NixOS module](#nixos) that runs the native package as a hardened systemd service.

Both are built from the same Nix flake. Configuration is only through environment variables; see
the table in the [README](../README.md#configuration). Login needs an OpenID Connect identity
provider: see [Login (OIDC)](#login-oidc).

## Login (OIDC)

BrinkeTask has no passwords or local accounts: users log in through an OpenID Connect identity
provider (tested with [Pocket ID](https://pocket-id.org) 2.19.3, the version in nixpkgs
nixos-26.11; see DECISIONS.md) with the Authorization Code flow and
PKCE (S256). Only members of one group get in.

### Identity provider client

Create a **confidential** client (with a client secret) at the identity provider:

- **Redirect (callback) URI:** `https://tasks.example.com/auth/callback`, i.e. the public URL
  followed by `/auth/callback` (or the value of `BRINKETASK_OIDC_REDIRECT_URI`). It must be on
  the same origin as `BRINKETASK_PUBLIC_URL`.
- **PKCE:** enabled (BrinkeTask always sends an S256 code challenge).
- **Scopes:** `openid profile email groups`.
- **Client authentication:** `client_secret_basic` (HTTP Basic at the token endpoint).
- **Group:** create a group (default name `brinketask`) and add the users who may log in. The
  identity provider must put the user's groups in a `groups` claim. BrinkeTask reads it from the
  **ID token**; if the ID token has no `groups` claim at all, it reads it from the **userinfo**
  endpoint instead. Pocket ID puts it in both.

In Pocket ID: *OIDC Clients → Add OIDC Client*, set the callback URL, enable *PKCE*, leave
*Public client* off, then create the client secret. Create the group under *User Groups*. You
may leave the client unrestricted to groups: BrinkeTask itself answers 403 to users outside the
group (and creates nothing for them), and checks the group again at every login.

### Settings

| Variable | Default | Description |
| --- | --- | --- |
| `BRINKETASK_PUBLIC_URL` | — | Required for login. Cookies, the default redirect URI and the CSRF check derive from it |
| `BRINKETASK_OIDC_ISSUER` | — | Issuer URL; discovery reads `<issuer>/.well-known/openid-configuration`. Must be `https://`, except `http://` on `localhost`/`127.0.0.1`/`[::1]` for local tests |
| `BRINKETASK_OIDC_CLIENT_ID` | — | Client id |
| `BRINKETASK_OIDC_CLIENT_SECRET` or `BRINKETASK_OIDC_CLIENT_SECRET_FILE` | — | Client secret, or a file holding it. Never logged |
| `BRINKETASK_OIDC_REDIRECT_URI` | `${BRINKETASK_PUBLIC_URL}/auth/callback` | Must match the URI registered at the identity provider |
| `BRINKETASK_OIDC_ALLOWED_GROUP` | `brinketask` | Group required in the `groups` claim |
| `BRINKETASK_DEFAULT_TIME_ZONE` | `Europe/Madrid` | Time zone given to users on their first login; must be an IANA zone of a region (`Europe/Madrid`, `UTC`), not a fixed offset (`+01:00`, `Etc/GMT-1`) |
| `BRINKETASK_TRUST_PROXY` | — | IPs or CIDR ranges of the reverse proxies in front of BrinkeTask (e.g. `127.0.0.1`, or `192.0.2.0/24,::1` for a range and IPv6 loopback). `X-Forwarded-For` is only honoured when the direct peer is one of them; it is used for the client IP stored with each session |

Without `BRINKETASK_OIDC_ISSUER` the server still starts (health checks, the SPA), logs a warning
and answers 503 on `/auth/login`: nobody can log in. There is no other way in. When the issuer is
set, the client id, the secret and the public URL are required; startup fails otherwise.

The identity provider may be down when BrinkeTask starts: discovery is retried on the next login
(which answers 503 with a "try again" page meanwhile) and cached once it succeeds.

### Sessions and cookies

- The session is stored in PostgreSQL; the browser only holds a random 256-bit token in the
  cookie `__Host-brinketask-session` (`HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`). Only
  its SHA-256 hash is stored.
- A session lasts 30 days from the login at most (absolute expiry), whatever the activity; then
  the user logs in again and the group is checked again. The sliding expiry (30 days after the
  last activity, never beyond the absolute one) and `last_seen_at` are updated at most once every
  5 minutes.
- Logging in replaces any previous session of that browser. `POST /auth/logout` deletes the
  session (logout at the identity provider is not part of the MVP).
- During a login, the transient cookie `__Host-brinketask-login` (10 minutes) binds the OIDC
  `state` to the browser that started it.
- Every request other than GET/HEAD must carry an `Origin` header equal to the origin of
  `BRINKETASK_PUBLIC_URL`, or it is rejected with 403 (CSRF protection).
- Expired sessions, expired OIDC login states, expired/old-used notification action tokens, and
  soft-deleted trash rows older than 30 days (720 hours) are purged periodically every 15 minutes
  by default (configurable via `BRINKETASK_PURGE_INTERVAL_SECONDS`, 10–86400 s). Trash purge runs
  in bounded batches serialized across instances with a PostgreSQL transaction advisory lock.

`Secure` cookies work because browsers reach BrinkeTask over HTTPS through the reverse proxy
(or on `http://localhost`, which browsers treat as a secure context).

## Web Push and reminder scheduler

BrinkeTask runs a durable reminder scheduler in the same process (`BRINKETASK_SCHEDULER=true` by
default) and delivers encrypted Web Push notifications (RFC 8291 `aes128gcm` + RFC 8292 VAPID).

### Generating VAPID keys

BrinkeTask **never** generates VAPID keys at startup. Generate one persistent P-256 key pair per
deployment:

```sh
npx web-push generate-vapid-keys
```

Or with Node.js built-ins (no package install):

```sh
node -e 'const c=require("node:crypto"),e=c.createECDH("prime256v1");e.generateKeys();const p=e.getPrivateKey();const priv=p.length<32?Buffer.concat([Buffer.alloc(32-p.length),p]):p;console.log("BRINKETASK_VAPID_PUBLIC_KEY="+e.getPublicKey().toString("base64url"));console.log("BRINKETASK_VAPID_PRIVATE_KEY="+priv.toString("base64url"));'
```

> **Key rotation warning:** Rotating the VAPID key pair invalidates **all** existing browser push
> subscriptions. Every device will need to subscribe again after rotating keys. Keep the private
> key secret (use `BRINKETASK_VAPID_PRIVATE_KEY_FILE` or a root-owned `environmentFile`).

### Settings

| Variable | Default | Description |
| --- | --- | --- |
| `BRINKETASK_VAPID_PUBLIC_KEY` | — | Unpadded base64url P-256 public key (65 bytes decoded) |
| `BRINKETASK_VAPID_PRIVATE_KEY` or `BRINKETASK_VAPID_PRIVATE_KEY_FILE` | — | Unpadded base64url P-256 private key (32 bytes decoded), or a file holding it. Never logged |
| `BRINKETASK_VAPID_SUBJECT` | — | Contact URI (`mailto:admin@example.com` or `https://tasks.example.com`) |
| `BRINKETASK_SCHEDULER` | `true` | Enable the in-process reminder scheduler loop. Set to `false` on HTTP-only replicas |
| `BRINKETASK_PURGE_INTERVAL_SECONDS` | `900` | Interval (10–86400 s) for the periodic maintenance loop (expired sessions, OIDC states, action tokens, and 30-day soft-deleted trash) |

All three VAPID variables must be set together, or none at all; partial VAPID configuration is a
startup error. Without VAPID keys the server still starts, `/healthz` reports
`scheduler.status = "unconfigured"` (`push_not_configured`), the scheduler claims no reminder jobs,
and push endpoints return `503 push_not_configured`.

## Health and operations

- `GET /livez` — 200 while the process is alive (use for liveness probes).
- `GET /healthz` — checks both PostgreSQL (`SELECT 1` within 2 seconds) and the reminder scheduler:
  - 200 when DB is reachable and the scheduler is `ok`, `disabled` (`BRINKETASK_SCHEDULER=false`),
    or `unconfigured` (VAPID keys not set);
  - 503 when DB is unreachable/timed out, or when the scheduler is enabled and configured and
    either has not completed a tick for > 60 seconds (`scheduler_stalled`) or has a pending
    reminder job overdue by > 120 seconds and unclaimed (`overdue_jobs`).
  The 503 body only carries stable codes; underlying errors stay in the log. At most one DB ping
  runs at a time, so frequent probes against a stalled database do not pile up.
- Logs are JSON lines on stdout (`BRINKETASK_LOG_LEVEL` controls verbosity). Secrets, VAPID private
  keys, action tokens, and full push subscription endpoint URLs are never logged.
- Database migrations are applied automatically on startup while holding a PostgreSQL advisory
  lock, so several instances can start at the same time. Set `BRINKETASK_MIGRATE=false` to run
  them yourself.
- `SIGTERM` triggers a graceful shutdown: in-flight HTTP requests and any active scheduler tick
  finish before the database pool closes.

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
  -e BRINKETASK_OIDC_ISSUER=https://id.example.com \
  -e BRINKETASK_OIDC_CLIENT_ID=brinketask \
  -e BRINKETASK_OIDC_CLIENT_SECRET_FILE=/run/secrets/oidc_client_secret \
  -v ./oidc_client_secret:/run/secrets/oidc_client_secret:ro \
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
export OIDC_ISSUER=https://id.example.com OIDC_CLIENT_ID=brinketask OIDC_CLIENT_SECRET=...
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
            settings = {
              BRINKETASK_LOG_LEVEL = "info";
              BRINKETASK_OIDC_ISSUER = "https://id.example.com";
              BRINKETASK_OIDC_CLIENT_ID = "brinketask";
              # nginx below runs on the same host.
              BRINKETASK_TRUST_PROXY = "127.0.0.1";
            };
            # Optional Web Push (VAPID): public key & subject may be plain options; keep the
            # private key in vapidPrivateKeyFile (loaded via systemd LoadCredential, so a
            # root:root 0400 file from sops-nix or agenix works directly with DynamicUser)
            # or inside environmentFile (never in the Nix store).
            push = {
              vapidPublicKey = "<your-base64url-public-key>";
              vapidSubject = "mailto:admin@example.com";
              vapidPrivateKeyFile = "/run/secrets/brinketask-vapid-private-key";
            };
            # Secrets go in a file outside the Nix store, e.g. managed by sops-nix or agenix,
            # with BRINKETASK_OIDC_CLIENT_SECRET=... (and optionally BRINKETASK_VAPID_PRIVATE_KEY=...):
            environmentFile = "/run/secrets/brinketask.env";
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
| `settings` | `{ }` | Extra environment variables (no secrets: they end up in the Nix store). Variables owned by dedicated options (`HOST`, `PORT`, `BRINKETASK_PUBLIC_URL`, `BRINKETASK_SCHEDULER`, `BRINKETASK_VAPID_*`) and secret variables (`DATABASE_URL`, `BRINKETASK_OIDC_CLIENT_SECRET`, `BRINKETASK_VAPID_PRIVATE_KEY`; list in `apps/server/src/secret-variables.json`) are rejected: put secrets in `environmentFile`, `push.vapidPrivateKeyFile`, or a `<NAME>_FILE` runtime path (`DATABASE_URL_FILE`, `BRINKETASK_OIDC_CLIENT_SECRET_FILE`), which the module automatically loads via systemd `LoadCredential` so root-owned `0400` files work under `DynamicUser` and `PrivateUsers` (path literals, store paths, and relative paths are rejected). |
| `scheduler.enable` | `true` | Run the in-process reminder scheduler (`BRINKETASK_SCHEDULER`). |
| `push.vapidPublicKey` | `null` | Base64url-encoded VAPID public key (`BRINKETASK_VAPID_PUBLIC_KEY`). |
| `push.vapidSubject` | `null` | VAPID contact URI (`mailto:` or `https://`; sets `BRINKETASK_VAPID_SUBJECT`). |
| `push.vapidPrivateKeyFile` | `null` | Runtime path outside the Nix store to the VAPID private key. Passed to the hardened service via systemd `LoadCredential` (and exported via `BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/credentials/brinketask.service/vapid-private-key`), so root-owned `0400` files from sops-nix or agenix work directly with `DynamicUser` and `PrivateUsers`; path literals and store paths are rejected. |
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

`nix flake check` boots a NixOS VM (`checks.<system>.nixos`) with the module
(`database.createLocally = true`) behind nginx with a self-signed certificate and checks `/livez`,
`/healthz` (including `scheduler.status == "ok"` with runtime-generated root-owned `0400` VAPID
private key and OIDC client secret files loaded via `LoadCredential`), the API and the SPA over HTTPS, that `/auth/login`
redirects to the configured issuer (a static discovery document served by nginx) with the expected
login cookie, that `/api/v1/me` answers 401 and the `Origin` check, that a variable from a
root-owned `environmentFile` reaches the service, that secrets never reach the journal, and the
sanitized 503 health response when PostgreSQL refuses connections.

The identity provider integration itself is tested in a separate VM check
(`checks.<system>.nixos-login`) against nixpkgs's `services.pocket-id` (v2.19.3 on nixos-26.11) and
`services.brinketask`. It provisions secrets via root-owned files, seeds the group, users and
confidential OIDC client through Pocket ID's v2 API, and drives the authorization-code + PKCE flow
without a browser: checking member login and `__Host-` session cookie attributes, 403 rejection for
non-members without creating a user, logout with `Origin` validation, and that neither the OIDC
client secret nor the Pocket ID API key appears in either service's journal. Run it as part of
`nix flake check` or on its own with:

```sh
nix build .#checks.x86_64-linux.nixos-login -L
```

An evaluation-only check (`checks.module-eval`) proves that `environmentFile` accepts runtime path
strings and rejects path literals and store paths, and that the `settings` assertions fire.
