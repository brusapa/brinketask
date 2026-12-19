# Deploying BrinkeTask

BrinkeTask is a single process that serves the JSON API (`/api/v1`), the web app, and the
in-process reminder scheduler. It speaks plain HTTP; place a TLS-terminating reverse proxy in
front of it. It requires PostgreSQL (version 18 is the tested target).

If you modify BrinkeTask and make it available to others over a network, AGPL section 13
requires you to offer them the corresponding source for the version they use. Before building,
set `SOURCE_CODE_URL` in `apps/web/src/Settings.tsx` so **Settings → About → Source code**
links to your modified source.

Two supported deployment paths, both built from the same Nix flake:

- [NixOS (native module)](#nixos-native) — runs the native package as a hardened systemd service;
- [Docker / Podman (OCI image)](#docker--podman) — runs the published `ghcr.io/brusapa/brinketask`
  image with Compose or Podman Quadlet.

Every configuration option is controlled by environment variables (and `<NAME>_FILE` variants for
secrets); see the full table in [README.md](../README.md#configuration). Login requires an OpenID
Connect identity provider (tested with Pocket ID 2.19.3).

---

## 1. Pocket ID (OIDC login)

BrinkeTask has no passwords or local accounts: users sign in exclusively via OpenID Connect
(Authorization Code flow + PKCE S256), tested with [Pocket ID](https://pocket-id.org) **2.19.3**
(the version packaged in nixpkgs `nixos-26.11`; see `DECISIONS.md`). Only members of a configured
group are admitted.

### Create the OIDC client and group in Pocket ID

1. **Create the allowed group** under *User Groups*:
   - Name: `brinketask` (or any name you set in `BRINKETASK_OIDC_ALLOWED_GROUP`).
   - Add every user allowed to sign in to BrinkeTask.
2. **Create a confidential OIDC client** under *OIDC Clients → Add OIDC Client*:
   - **Callback (redirect) URL:** `https://tasks.example.com/auth/callback` — must match
     `${BRINKETASK_PUBLIC_URL}/auth/callback` (or `BRINKETASK_OIDC_REDIRECT_URI`) and share the
     exact origin of `BRINKETASK_PUBLIC_URL`.
   - **PKCE:** enabled (BrinkeTask always sends an `S256` code challenge).
   - **Public client:** **off** (BrinkeTask authenticates at the token endpoint using
     `client_secret_basic`).
   - Generate and copy the **client secret** (store it only in a secret file, never in git or the
     Nix store).
   - You may leave client-level group restriction off in Pocket ID: BrinkeTask enforces group
     membership itself, returns HTTP 403 to non-members without creating an account, and
     revalidates the group on every login.
3. **Required scopes and claims:**
   - BrinkeTask requests scopes `openid profile email groups`.
   - Identity is keyed by `(iss, sub)`; `email` and `name` are informational and refreshed on each
     login.
   - BrinkeTask reads the `groups` claim from the **ID token**; if the ID token omits `groups`, it
     falls back to the **userinfo** endpoint. Pocket ID includes `groups` in both.

### OIDC settings

| Variable | Default | Description |
| --- | --- | --- |
| `BRINKETASK_PUBLIC_URL` | — | Required for login. Must be the public `https://` URL (e.g. `https://tasks.example.com`). Cookies, default redirect URI, and CSRF checks derive from it. |
| `BRINKETASK_OIDC_ISSUER` | — | Issuer URL (e.g. `https://id.example.com`); discovery reads `<issuer>/.well-known/openid-configuration`. Must use `https://` (`http://` is permitted only on `localhost`/`127.0.0.1`/`[::1]` for local testing). |
| `BRINKETASK_OIDC_CLIENT_ID` | — | OIDC client ID from Pocket ID. |
| `BRINKETASK_OIDC_CLIENT_SECRET` or `BRINKETASK_OIDC_CLIENT_SECRET_FILE` | — | Client secret or path to a file holding it. Never logged. |
| `BRINKETASK_OIDC_REDIRECT_URI` | `${BRINKETASK_PUBLIC_URL}/auth/callback` | Must match the callback URL registered in Pocket ID and share the origin of `BRINKETASK_PUBLIC_URL`. |
| `BRINKETASK_OIDC_ALLOWED_GROUP` | `brinketask` | Group name required in the `groups` claim. |
| `BRINKETASK_DEFAULT_TIME_ZONE` | `Europe/Madrid` | Default IANA regional time zone assigned on first login (e.g. `Europe/Madrid`, `UTC`; fixed offsets like `+01:00` or `Etc/GMT-1` are rejected). |
| `BRINKETASK_TRUST_PROXY` | — | Comma- or space-separated IPs/CIDRs of trusted reverse proxies (e.g. `127.0.0.1` or `192.0.2.0/24,::1`). `X-Forwarded-For` is honored only when the direct TCP peer matches one of these entries. |

Without `BRINKETASK_OIDC_ISSUER`, the server still starts (health endpoints and SPA work), logs a
warning, and answers `503` on `/auth/*`: nobody can sign in. When the issuer is set, client ID,
client secret, and `BRINKETASK_PUBLIC_URL` are required at startup. If the identity provider is
temporarily unreachable when BrinkeTask starts, discovery retries on subsequent login attempts.

### Sessions and cookies

- Sessions are stored in PostgreSQL; the browser receives a 256-bit random token in
  `__Host-brinketask-session` (`HttpOnly; Secure; SameSite=Lax; Path=/`, no `Domain`). Only its
  SHA-256 hash is stored in the database.
- Sessions expire after at most **30 days** from login (absolute cap forcing re-login and group
  revalidation), with a 30-day sliding window updated at most every 5 minutes.
- During login, a 10-minute single-use `__Host-brinketask-login` cookie binds OIDC `state` to the
  initiating browser.
- Every mutating request (not `GET`/`HEAD`) requires an `Origin` header matching
  `BRINKETASK_PUBLIC_URL` (CSRF protection; only the cookie-free Service Worker action/click
  endpoints allow an absent `Origin`, still rejecting any foreign origin).
- Expired sessions, OIDC login states, notification action tokens, and 30-day soft-deleted trash
  rows are purged automatically every 15 minutes (`BRINKETASK_PURGE_INTERVAL_SECONDS`, 10–86400 s).

---

## 2. Web Push (VAPID) and reminder scheduler

BrinkeTask runs a durable reminder scheduler in the same process (`BRINKETASK_SCHEDULER=true` by
default) and sends encrypted Web Push notifications (RFC 8291 `aes128gcm` + RFC 8292 VAPID).

### Generating VAPID keys (no external packages)

BrinkeTask **never** generates VAPID keys at startup. Generate one persistent P-256 key pair per
deployment and store the private key in a secret file.

With **Node.js** (built-in `node:crypto`, no npm packages required):

```sh
node -e '
const c = require("node:crypto");
const e = c.createECDH("prime256v1");
e.generateKeys();
const raw = e.getPrivateKey();
const priv = raw.length < 32 ? Buffer.concat([Buffer.alloc(32 - raw.length), raw]) : raw;
console.log("BRINKETASK_VAPID_PUBLIC_KEY=" + e.getPublicKey().toString("base64url"));
console.log("BRINKETASK_VAPID_PRIVATE_KEY=" + priv.toString("base64url"));
'
```

Or with **OpenSSL** (on hosts without Node.js):

```sh
(
  umask 077
  tmp=$(mktemp)
  trap 'rm -f "$tmp"' EXIT
  openssl ecparam -name prime256v1 -genkey -noout -out "$tmp"
  priv=$(openssl ec -in "$tmp" -outform DER 2>/dev/null | tail -c +8 | head -c 32 | openssl base64 -A | tr '+/' '-_' | tr -d '=')
  pub=$(openssl ec -in "$tmp" -pubout -outform DER 2>/dev/null | tail -c 65 | openssl base64 -A | tr '+/' '-_' | tr -d '=')
  printf 'BRINKETASK_VAPID_PUBLIC_KEY=%s\nBRINKETASK_VAPID_PRIVATE_KEY=%s\n' "$pub" "$priv"
)
```

> **Warning — never lose or casually rotate your VAPID keys:** Rotating or losing the VAPID key
> pair invalidates **every** existing browser push subscription. Every subscribed device will stop
> receiving reminders until the user opens BrinkeTask and re-subscribes. Back up both keys with
> your secrets.

### Why HTTPS is mandatory for Web Push

Browsers restrict Service Workers, the Push API (`PushManager`), and `__Host-` `Secure` cookies to
**Secure Contexts**. On any real domain (e.g. `tasks.example.com`), browsers refuse to register
the Service Worker or create a push subscription unless the site is served over **HTTPS with a
valid, trusted TLS certificate** (for example Let's Encrypt via Caddy or nginx + ACME). Plain HTTP
on `http://localhost` is a browser-only exception for local development and cannot be used across a
network or on mobile devices.

### VAPID and scheduler settings

| Variable | Default | Description |
| --- | --- | --- |
| `BRINKETASK_VAPID_PUBLIC_KEY` | — | Unpadded base64url P-256 public key (65 bytes decoded). |
| `BRINKETASK_VAPID_PRIVATE_KEY` or `BRINKETASK_VAPID_PRIVATE_KEY_FILE` | — | Unpadded base64url P-256 private key (32 bytes decoded), or a file holding it. Never logged. |
| `BRINKETASK_VAPID_SUBJECT` | — | Contact URI for push service operators: `mailto:admin@example.com` (recommended) or `https://tasks.example.com`. |
| `BRINKETASK_SCHEDULER` | `true` | Run the in-process reminder scheduler loop. Set to `false` on HTTP-only replicas. |
| `BRINKETASK_PURGE_INTERVAL_SECONDS` | `900` | Periodic cleanup interval in seconds (10–86400). |

All three `BRINKETASK_VAPID_*` settings must be set together, or all omitted; partial VAPID
configuration fails startup. When omitted, the server runs without push notifications, `/healthz`
reports `scheduler.status = "unconfigured"`, and push API endpoints return `503`.

---

## 3. Reverse proxy

BrinkeTask listens on plain HTTP (`127.0.0.1:8080` by default). Put a TLS-terminating reverse
proxy in front of it:

- **`BRINKETASK_PUBLIC_URL` must be the exact public HTTPS URL** (e.g.
  `https://tasks.example.com`, no trailing slash). BrinkeTask derives OIDC redirect URIs and CSRF
  origin checks solely from `BRINKETASK_PUBLIC_URL` — it intentionally does not construct URLs from
  `Host` or `X-Forwarded-Host` / `X-Forwarded-Proto` (preventing host-header injection).
- **Forwarded headers (`X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-For`):**
  - Forward standard proxy headers (`Host`, `X-Forwarded-Proto`, `X-Forwarded-Host`,
    `X-Forwarded-For`) and preserve the browser's `Origin` header untouched (required for CSRF
    checks).
  - Set `BRINKETASK_TRUST_PROXY` to the **immediate TCP peer** IP or CIDR seen by BrinkeTask:
    - **Native deployment (proxy on the same host):** `127.0.0.1` (and `::1` if proxying over
      IPv6 loopback).
    - **Native deployment (proxy on another host):** the proxy's private IP or CIDR (e.g.
      `192.0.2.10` or `192.0.2.0/24`).
    - **Container deployment (Docker / Podman):** do **not** use `127.0.0.1` — inside a
      container's network namespace, `127.0.0.1` is the container's own loopback. When a host
      reverse proxy forwards to `-p 127.0.0.1:8080:8080`, BrinkeTask sees the container network's
      bridge gateway or rootless port-forwarder peer IP instead, so `TRUST_PROXY=127.0.0.1` would
      never match and `X-Forwarded-For` would be ignored. Identify the actual peer for your
      network setup:
      - *Docker Compose (proxy on host):* inspect the Compose bridge network gateway/subnet:
        ```sh
        docker network inspect brinketask_default \
          --format '{{range .IPAM.Config}}{{.Gateway}} ({{.Subnet}}){{end}}'
        ```
        Set `TRUST_PROXY` to the reported gateway IP (or narrower bridge CIDR if needed).
      - *Rootless Podman / Quadlet (proxy on host):* inspect the Podman network gateway
        (`brinketask_default` for Podman Compose, or `systemd-brinketask` for the Quadlet unit
        below):
        ```sh
        podman network inspect systemd-brinketask \
          --format '{{range .Subnets}}{{.Gateway}} ({{.Subnet}}){{end}}'
        ```
        Depending on the rootless network backend (`pasta` / `slirp4netns` vs. bridge), the
        published-port peer may be that network gateway or the rootless forwarder address. To
        confirm the exact peer address observed by the container, start with `BRINKETASK_TRUST_PROXY`
        empty (so BrinkeTask records the direct TCP peer instead of `X-Forwarded-For`), sign in
        once through the reverse proxy, and read the recorded peer from PostgreSQL:
        ```sql
        SELECT ip FROM sessions ORDER BY created_at DESC LIMIT 1;
        ```
        Then set `BRINKETASK_TRUST_PROXY` (or `TRUST_PROXY` in `.env`) to that exact IP or CIDR
        and recreate/restart the container.
      - *Reverse proxy in a container on the same network:* attach the proxy container to the
        Compose/Podman network and set `TRUST_PROXY` to the proxy container's static IP (or
        dedicated proxy subnet).
    BrinkeTask walks `X-Forwarded-For` right-to-left only when the direct TCP peer matches
    `BRINKETASK_TRUST_PROXY`, recording the client IP on each session. If `BRINKETASK_TRUST_PROXY`
    is empty (or does not match the peer), BrinkeTask fails safe and ignores `X-Forwarded-For`.
- **WebSockets are NOT needed:** BrinkeTask uses standard HTTP/1.1 or HTTP/2 REST calls and
  outbound HTTPS Web Push. No WebSocket `Upgrade` proxying rules are required.

### HTTP security headers (app vs. reverse proxy)

BrinkeTask sets a baseline set of HTTP security headers on **every** response (SPA pages and static
assets, `/api/*`, `/auth/*`, `/sw.js`, 404s, and 500s):

| Header | Value sent by BrinkeTask |
| --- | --- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Permissions-Policy` | `accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), picture-in-picture=(), serial=(), usb=()` |
| `X-Frame-Options` | `DENY` |
| `Cache-Control` | `no-store` on all `/api/*` and `/auth/*` responses; `no-cache` on `/sw.js` |

Notes on the app's CSP:

- **`script-src 'self'`** allows no `'unsafe-inline'`, no `'unsafe-eval'`, and no per-request
  nonces (preserving static SPA caching).
- **`style-src 'self' 'unsafe-inline'`** is required because Radix UI Dialog/Sheet scroll locking
  (`react-remove-scroll-bar` / `react-style-singleton`) injects a `<style>` element with runtime
  scrollbar measurements (which cannot be statically hashed and cannot use per-request nonces
  without breaking static SPA caching).
- **`connect-src 'self'`** is sufficient for Web Push: browser push endpoints are contacted
  server-side by BrinkeTask (`WebPushProvider`), `PushManager.subscribe()` is handled by the
  browser outside page CSP, and the Service Worker only calls same-origin `/api/v1/notification-*`
  endpoints.
- **`form-action 'self'`** is sufficient for OIDC login because sign-in uses a GET link navigation
  (`/auth/login`) and sign-out uses a same-origin `fetch('/auth/logout')`.

What the reverse proxy **must add**:

- **`Strict-Transport-Security` (HSTS):** BrinkeTask listens on plain HTTP and intentionally does
  **not** send `Strict-Transport-Security` (HSTS must only be emitted by the TLS-terminating layer).
  Configure HSTS on your reverse proxy — for example
  `Strict-Transport-Security: max-age=31536000` (add `; includeSubDomains` only if every subdomain
  under that host serves HTTPS).

What the reverse proxy **must not override or strip**:

- **Do not add, replace, or strip** `Content-Security-Policy`, `X-Content-Type-Options`,
  `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Permissions-Policy`, or `X-Frame-Options`.
  Browsers enforce the **intersection** of duplicate `Content-Security-Policy` headers, so a
  generic proxy-level CSP can break Service Worker registration, Radix dialogs, or API calls.
- **Do not override `Cache-Control`** on `/api/*`, `/auth/*` (must remain `no-store` so user data
  and OIDC callbacks are never cached), or `/sw.js` (must remain `no-cache` so browsers revalidate
  Service Worker updates).
- **Do not strip or rewrite the request `Origin` header** (required for same-origin CSRF checks).

### Caddy (minimal)

Caddy automatically obtains TLS certificates and sets `X-Forwarded-For`, `X-Forwarded-Proto`, and
`X-Forwarded-Host`. Add HSTS on the HTTPS vhost and let BrinkeTask's own security headers pass
through untouched:

```caddyfile
tasks.example.com {
    header Strict-Transport-Security "max-age=31536000"
    reverse_proxy 127.0.0.1:8080
}
```

### nginx (minimal)

Standalone `nginx` virtual host (assuming TLS certificates are already provisioned). Add HSTS at
the TLS proxy with `always` (so error responses also carry HSTS) and do not override BrinkeTask's
`Content-Security-Policy` or `Cache-Control` headers:

```nginx
server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name tasks.example.com;

    ssl_certificate     /etc/letsencrypt/live/tasks.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/tasks.example.com/privkey.pem;

    add_header Strict-Transport-Security "max-age=31536000" always;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

On NixOS, `services.nginx.recommendedProxySettings = true` sets `Host`, `X-Forwarded-Proto`,
`X-Forwarded-Host`, and `X-Forwarded-For` automatically (see the NixOS example below, including
`extraConfig` for HSTS).

---

## 4. NixOS (native)

The flake exposes `nixosModules.default`, providing `services.brinketask`. It runs the native
package (no container) under a dynamic, unprivileged systemd user (`DynamicUser=true`,
`PrivateUsers=true`, `ProtectSystem=strict`, `NoNewPrivileges=true`, empty capability bounding set,
and syscall filtering).

### Complete example with `database.createLocally`, sops-nix (`LoadCredential`), and nginx

Secret files (`push.vapidPrivateKeyFile`, `settings.BRINKETASK_OIDC_CLIENT_SECRET_FILE`,
`settings.DATABASE_URL_FILE`) must be runtime path strings outside `/nix/store`. The module
automatically loads them via systemd `LoadCredential`, so root-owned `0400` files managed by
**sops-nix** or **agenix** work directly with `DynamicUser` and `PrivateUsers` without loosening
file permissions:

```nix
{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.11";
    sops-nix.url = "github:Mic92/sops-nix";
    # Pin to a release tag (recommended) or track main:
    brinketask.url = "github:brusapa/brinketask/v0.1.0";
  };

  outputs = { nixpkgs, sops-nix, brinketask, ... }: {
    nixosConfigurations.myhost = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux";
      modules = [
        ./configuration.nix
        sops-nix.nixosModules.sops
        brinketask.nixosModules.default
        {
          # Example sops-nix secret declarations (encrypted in your own NixOS config repo;
          # agenix works the same way via config.age.secrets.<name>.path).
          sops.secrets."brinketask/oidc_client_secret" = { };
          sops.secrets."brinketask/vapid_private_key" = { };

          services.brinketask = {
            enable = true;
            # Listen on localhost only (default); keep openFirewall = false when the reverse
            # proxy runs on the same host. If the reverse proxy is on another host on a private
            # network, bind host = "192.0.2.10" (your private interface) and allow only the proxy
            # IP in networking.firewall rather than opening port 8080 globally.
            host = "127.0.0.1";
            port = 8080;
            openFirewall = false;
            publicUrl = "https://tasks.example.com";

            # Provisions local PostgreSQL database and role "brinketask" using peer auth over
            # /run/postgresql (no database password required).
            database.createLocally = true;

            settings = {
              BRINKETASK_LOG_LEVEL = "info";
              BRINKETASK_OIDC_ISSUER = "https://id.example.com";
              BRINKETASK_OIDC_CLIENT_ID = "brinketask";
              BRINKETASK_OIDC_ALLOWED_GROUP = "brinketask";
              BRINKETASK_DEFAULT_TIME_ZONE = "Europe/Madrid";
              # Loaded via systemd LoadCredential from the root-owned 0400 sops-nix file.
              BRINKETASK_OIDC_CLIENT_SECRET_FILE = "/run/secrets/brinketask/oidc_client_secret";
              # Trust X-Forwarded-For from the local nginx proxy only.
              BRINKETASK_TRUST_PROXY = "127.0.0.1";
            };

            push = {
              vapidPublicKey = "<your-base64url-vapid-public-key>";
              vapidSubject = "mailto:admin@example.com";
              # Also loaded via systemd LoadCredential from a root-owned 0400 file.
              vapidPrivateKeyFile = "/run/secrets/brinketask/vapid_private_key";
            };
          };

          services.nginx = {
            enable = true;
            recommendedProxySettings = true;
            recommendedTlsSettings = true;
            virtualHosts."tasks.example.com" = {
              enableACME = true;
              forceSSL = true;
              extraConfig = ''
                add_header Strict-Transport-Security "max-age=31536000" always;
              '';
              locations."/".proxyPass = "http://127.0.0.1:8080";
            };
          };

          networking.firewall.allowedTCPPorts = [ 80 443 ];
        }
      ];
    };
  };
}
```

> **Note on `nixpkgs.follows`:** By default, the BrinkeTask package builds with the flake's own
> pinned `nixos-26.11` nixpkgs (the tested combination). Setting
> `brinketask.inputs.nixpkgs.follows = "nixpkgs"` also works on NixOS 26.11, but may fail if your
> nixpkgs pins a different pnpm version whose lockfile hash differs.

### NixOS module options

| Option | Default | Description |
| --- | --- | --- |
| `enable` | `false` | Enable `brinketask.service`. |
| `package` | flake package | BrinkeTask package to run. |
| `host` | `"127.0.0.1"` | Listen address (loopback or private interface; keep behind TLS proxy). |
| `port` | `8080` | Listen port. |
| `publicUrl` | `null` | Public HTTPS URL (`BRINKETASK_PUBLIC_URL`). |
| `environmentFile` | `null` | Optional systemd `EnvironmentFile` (runtime path string outside `/nix/store`, e.g. `"/run/secrets/brinketask.env"`). Nix path literals and store paths are rejected. |
| `settings` | `{ }` | Non-secret environment variables (booleans become `"true"`/`"false"`). Dedicated option vars (`HOST`, `PORT`, `BRINKETASK_PUBLIC_URL`, `BRINKETASK_SCHEDULER`, `BRINKETASK_VAPID_*`) and direct secret vars (`DATABASE_URL`, `BRINKETASK_OIDC_CLIENT_SECRET`, `BRINKETASK_VAPID_PRIVATE_KEY`; from `apps/server/src/secret-variables.json`) are rejected at evaluation time. Runtime `*_FILE` variants (`DATABASE_URL_FILE`, `BRINKETASK_OIDC_CLIENT_SECRET_FILE`) are automatically delivered via systemd `LoadCredential`. |
| `scheduler.enable` | `true` | Enable the in-process reminder scheduler (`BRINKETASK_SCHEDULER`). |
| `push.vapidPublicKey` | `null` | Base64url P-256 VAPID public key (`BRINKETASK_VAPID_PUBLIC_KEY`). |
| `push.vapidSubject` | `null` | VAPID contact URI (`mailto:` or `https://`; sets `BRINKETASK_VAPID_SUBJECT`). |
| `push.vapidPrivateKeyFile` | `null` | Runtime path outside `/nix/store` to the VAPID private key file, loaded via `LoadCredential` (`BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/credentials/brinketask.service/vapid-private-key`). |
| `database.createLocally` | `false` | Provision local PostgreSQL database and role with Unix-socket peer authentication. |
| `database.name` / `database.user` | `"brinketask"` | Database name and system user/group (must be equal when `createLocally = true`). |
| `openFirewall` | `false` | Open `port` in `networking.firewall` (keep `false` behind a local proxy). |

### External PostgreSQL on NixOS

Leave `database.createLocally = false` and point `settings.DATABASE_URL_FILE` to a root-owned
`0400` file (loaded via `LoadCredential`), or set `DATABASE_URL=...` inside `environmentFile`:

```nix
services.brinketask = {
  enable = true;
  database.createLocally = false;
  settings.DATABASE_URL_FILE = "/run/secrets/brinketask/database_url";
};
```

### Upgrading and rolling back on NixOS

1. **Take a PostgreSQL backup first** (SQL migrations are forward-only; see [Backups](#backups)).
2. Update the flake input to the new release tag (e.g. `v0.1.0` → `v0.2.0`) and refresh the lock:
   ```sh
   nix flake update brinketask
   sudo nixos-rebuild switch --flake .#myhost
   ```
   BrinkeTask automatically applies any new Drizzle SQL migrations on startup under a PostgreSQL
   advisory lock.
3. Verify the new version and health:
   ```sh
   curl --fail https://tasks.example.com/api/v1/meta
   curl --fail https://tasks.example.com/healthz
   ```
4. **Rolling back:**
   - If the release did **not** apply a new schema migration, switch back to the previous NixOS
     generation:
     ```sh
     sudo nixos-rebuild switch --rollback
     ```
   - If the release **did** apply a schema migration, run the NixOS restore procedure in
     [Backups](#backups) (which stops `brinketask.service` first, verifies the full archive before
     dropping the database, restores into a fresh database owned by `brinketask`, verifies an
     application query as role `brinketask`, and **leaves `brinketask.service` stopped**). Only
     after that verification succeeds, switch back to the previous NixOS generation (which switches
     the binary and starts the rolled-back service — never restart the newer release first):
     ```sh
     sudo nixos-rebuild switch --rollback
     ```

---

## 5. Docker / Podman

### Published OCI image (`ghcr.io/brusapa/brinketask`)

GitHub Actions builds the OCI image (`linux/amd64`) from `nix/image.nix` and publishes it to GitHub
Container Registry:

- **Release tags** (`vX.Y.Z` git tags): `ghcr.io/brusapa/brinketask:vX.Y.Z` and (for stable SemVer
  tags without a prerelease suffix) `ghcr.io/brusapa/brinketask:latest`.
- **Main branch**: `ghcr.io/brusapa/brinketask:edge`.

The image runs as unprivileged UID/GID `10001`, listens on port `8080`, and contains **only** the
Nix runtime closure of BrinkeTask (Node.js slim + shared libraries + compiled binary wrapper +
bundled server, SPA, and SQL migrations), CA certificates, minimal `/etc/passwd`/`/etc/group`, and
an empty `/tmp`. There is no shell, coreutils, or package manager (`docker exec ... sh` will fail).
It includes a built-in shell-less `HEALTHCHECK`: `["CMD", "/bin/brinketask", "--healthcheck"]`.

> **GHCR package visibility (first publish):** GitHub Container Registry creates newly published
> packages as **private** by default. After the first GitHub Actions publish run, make the package
> public so hosts can pull `ghcr.io/brusapa/brinketask` without authentication:
>
> 1. Open **GitHub → `brusapa` → Packages → `brinketask` → Package settings**.
> 2. Under **Danger Zone → Change visibility**, set the package to **Public** (and confirm under
>    **Manage Actions access / Connect repository** that it is linked to `brusapa/brinketask`).
>
> Until the package is public (or if you keep a fork's package private), log in with a GitHub token
> carrying `read:packages` before pulling:
>
> ```sh
> printf '%s\n' "$GHCR_READ_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
> # Or with Podman:
> printf '%s\n' "$GHCR_READ_TOKEN" | podman login ghcr.io -u <github-user> --password-stdin
> ```

### Verifying the image digest

Each GitHub Actions publish run records the immutable manifest digest
(`ghcr.io/brusapa/brinketask@sha256:...`) in its workflow summary. Before deploying or upgrading,
inspect the remote digest and OCI labels (`org.opencontainers.image.source`,
`org.opencontainers.image.revision`, `org.opencontainers.image.version`):

```sh
# Inspect remotely without pulling (choose either tool):
skopeo inspect docker://ghcr.io/brusapa/brinketask:v0.1.0
docker buildx imagetools inspect ghcr.io/brusapa/brinketask:v0.1.0

# Verify a locally pulled image's digest and OCI labels:
docker image inspect \
  --format '{{index .RepoDigests 0}} {{json .Config.Labels}}' \
  ghcr.io/brusapa/brinketask:v0.1.0
# Or with Podman:
podman image inspect \
  --format '{{.Digest}} {{json .Config.Labels}}' \
  ghcr.io/brusapa/brinketask:v0.1.0
```

Pin the verified digest in `.env` (for `compose.yaml`) or in your Quadlet unit:

```sh
BRINKETASK_IMAGE=ghcr.io/brusapa/brinketask:v0.1.0@sha256:<verified-digest>
```

You can also build the image directly from source with Nix (`nix build .#image && docker load < result`,
or `podman load < result`, producing local tag `brinketask:dev`).

### Docker Compose / Podman Compose (`compose.yaml`)

[`compose.yaml`](../compose.yaml) runs PostgreSQL 18 and BrinkeTask with named volume `db-data`,
healthchecks on both services (explicit `pg_isready` on `db`, built-in `/bin/brinketask --healthcheck`
on `app`), read-only root filesystem, dropped capabilities, and **file-based secrets only** — no
secrets appear in `compose.yaml` or `.env`.

#### Fresh install (new database volume)

Use these steps only for a **new** deployment without an existing `db-data` volume. If you are
upgrading an existing Compose installation that previously passed secrets as environment variables,
follow [Upgrading an existing Compose deployment](#upgrading-an-existing-compose-deployment-pre-v010-to-file-secrets)
instead so you do not regenerate the PostgreSQL password.

1. **Create the secret files** inside a mode `0700` directory:

   ```sh
   mkdir -m 0700 secrets

   # URL-safe hex password (special characters like @ : / ? # % would break DATABASE_URL)
   pw="$(openssl rand -hex 24)"
   printf '%s\n' "$pw" > secrets/postgres_password
   printf 'postgres://brinketask:%s@db:5432/brinketask\n' "$pw" > secrets/database_url

   # Paste your Pocket ID client secret and generated VAPID private key:
   printf '%s\n' '<your-oidc-client-secret>' > secrets/oidc_client_secret
   printf '%s\n' '<your-vapid-private-key>'  > secrets/vapid_private_key

   # Restrict host access via the 0700 parent directory while allowing container UID 10001
   # to read the mounted /run/secrets/* files under both Docker and rootless Podman:
   chmod 0444 secrets/*
   ```

   > Leaving `secrets/vapid_private_key` as a 0-byte empty file (together with empty or omitted
   > `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` in `.env`) starts BrinkeTask without Web Push.

2. **Create `.env`** next to `compose.yaml` with non-secret settings only:

   ```dotenv
   BRINKETASK_IMAGE=ghcr.io/brusapa/brinketask:v0.1.0
   PUBLIC_URL=https://tasks.example.com
   OIDC_ISSUER=https://id.example.com
   OIDC_CLIENT_ID=brinketask
   OIDC_ALLOWED_GROUP=brinketask
   DEFAULT_TIME_ZONE=Europe/Madrid
   # Set to the immediate reverse-proxy peer IP/CIDR seen inside the container (NOT 127.0.0.1;
   # see Section 3 to inspect your Compose bridge/rootless gateway). Leave empty until verified.
   TRUST_PROXY=
   VAPID_PUBLIC_KEY=<your-base64url-vapid-public-key>
   VAPID_SUBJECT=mailto:admin@example.com
   ```

3. **Start and verify:**

   ```sh
   docker compose up -d      # or: podman compose up -d
   curl --fail http://127.0.0.1:8080/healthz
   curl --fail http://127.0.0.1:8080/api/v1/meta
   ```

   BrinkeTask binds only `127.0.0.1:8080` on the host; put Caddy or nginx in front of it, then
   inspect the Compose network gateway (e.g.
   `docker network inspect brinketask_default --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'`)
   and set `TRUST_PROXY` in `.env` accordingly before recreating `app`.

### Podman Quadlet (rootless systemd units)

For native systemd integration with rootless Podman (no `podman-compose` required), store the
secret files as Podman secrets and place the following four unit files in
`~/.config/containers/systemd/`:

```sh
# Create Podman secrets once from your generated secret files (then remove any temporary copies):
podman secret create brinketask_postgres_password ./secrets/postgres_password
podman secret create brinketask_database_url      ./secrets/database_url
podman secret create brinketask_oidc_secret       ./secrets/oidc_client_secret
podman secret create brinketask_vapid_private_key ./secrets/vapid_private_key
```

`~/.config/containers/systemd/brinketask.network`:

```ini
[Network]
```

`~/.config/containers/systemd/brinketask-db.volume`:

```ini
[Volume]
```

`~/.config/containers/systemd/brinketask-db.container`:

```ini
[Unit]
Description=BrinkeTask PostgreSQL 18

[Container]
Image=docker.io/library/postgres:18-alpine
Network=brinketask.network
NetworkAlias=db
Volume=brinketask-db.volume:/var/lib/postgresql
Environment=POSTGRES_DB=brinketask
Environment=POSTGRES_USER=brinketask
Environment=POSTGRES_PASSWORD_FILE=/run/secrets/brinketask_postgres_password
Secret=brinketask_postgres_password,type=mount,mode=0444
HealthCmd=pg_isready -U brinketask -d brinketask
HealthInterval=5s
HealthTimeout=5s
HealthRetries=10

[Service]
Restart=on-failure

[Install]
WantedBy=default.target
```

`~/.config/containers/systemd/brinketask.container`:

```ini
[Unit]
Description=BrinkeTask task manager
After=brinketask-db.service
Requires=brinketask-db.service

[Container]
Image=ghcr.io/brusapa/brinketask:v0.1.0
Network=brinketask.network
PublishPort=127.0.0.1:8080:8080
ReadOnly=true
Tmpfs=/tmp
DropCapability=ALL
NoNewPrivileges=true
Environment=DATABASE_URL_FILE=/run/secrets/brinketask_database_url
Environment=BRINKETASK_PUBLIC_URL=https://tasks.example.com
Environment=BRINKETASK_OIDC_ISSUER=https://id.example.com
Environment=BRINKETASK_OIDC_CLIENT_ID=brinketask
Environment=BRINKETASK_OIDC_CLIENT_SECRET_FILE=/run/secrets/brinketask_oidc_secret
Environment=BRINKETASK_OIDC_ALLOWED_GROUP=brinketask
Environment=BRINKETASK_DEFAULT_TIME_ZONE=Europe/Madrid
# Set to the immediate reverse-proxy peer IP/CIDR seen inside the container (NOT 127.0.0.1;
# see Section 3 and `podman network inspect systemd-brinketask`). Uncomment after verifying the peer IP.
# Environment=BRINKETASK_TRUST_PROXY=<proxy-gateway-ip-or-cidr>
Environment=BRINKETASK_VAPID_PUBLIC_KEY=<your-base64url-vapid-public-key>
Environment=BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/secrets/brinketask_vapid_private_key
Environment=BRINKETASK_VAPID_SUBJECT=mailto:admin@example.com
Secret=brinketask_database_url,type=mount,uid=10001,gid=10001,mode=0400
Secret=brinketask_oidc_secret,type=mount,uid=10001,gid=10001,mode=0400
Secret=brinketask_vapid_private_key,type=mount,uid=10001,gid=10001,mode=0400
# Do NOT set a string-form HealthCmd here: Podman turns plain HealthCmd strings into CMD-SHELL
# (/bin/sh -c), which fails on this shell-less image. Leaving HealthCmd unset inherits the image's
# built-in exec-form HEALTHCHECK (["CMD", "/bin/brinketask", "--healthcheck"]).

[Service]
Restart=on-failure

[Install]
WantedBy=default.target
```

Reload Quadlet and start the stack (with lingering enabled so rootless user services survive
logout):

```sh
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user start brinketask.service
systemctl --user status brinketask-db.service brinketask.service
```

> Quadlet-generated units cannot be enabled with `systemctl --user enable`: the
> `WantedBy=default.target` lines in `[Install]` already wire them to start at boot when
> `daemon-reload` runs, and `Requires=brinketask-db.service` starts PostgreSQL automatically when
> `brinketask.service` starts.

### Upgrading containers with database migrations

#### Upgrading an existing Compose deployment (pre-v0.1.0 to file secrets)

If you already run an earlier `compose.yaml` where secrets were supplied via environment variables
(`POSTGRES_PASSWORD`, `OIDC_CLIENT_SECRET`, `VAPID_PRIVATE_KEY`) against an existing `db-data`
volume, migrate to file secrets **without** regenerating credentials:

1. **Back up the database first** (see [Backups](#backups)).
2. **Preserve the existing database password and move existing secrets into `./secrets/`:**
   PostgreSQL ignores `POSTGRES_PASSWORD_FILE` on an already-initialized `db-data` volume and keeps
   the existing password for role `brinketask`, so generating a new password would break
   `DATABASE_URL` authentication. Write the **existing** values into the four secret files:
   ```sh
   mkdir -m 0700 secrets
   # Use your EXISTING POSTGRES_PASSWORD (do NOT run openssl rand):
   printf '%s\n' '<existing-POSTGRES_PASSWORD>' > secrets/postgres_password
   printf 'postgres://brinketask:%s@db:5432/brinketask\n' '<existing-POSTGRES_PASSWORD>' > secrets/database_url
   # Move existing OIDC client secret and VAPID private key (empty file if unset; never regenerate VAPID):
   printf '%s\n' '<existing-OIDC_CLIENT_SECRET>' > secrets/oidc_client_secret
   printf '%s\n' '<existing-VAPID_PRIVATE_KEY>'  > secrets/vapid_private_key
   chmod 0444 secrets/*
   ```
3. **Update `.env` (and any exported host variables):**
   - Remove `POSTGRES_PASSWORD`, `OIDC_CLIENT_SECRET`, and `VAPID_PRIVATE_KEY` so secrets live only
     in `./secrets/`.
   - Rename the two host variables whose names changed in `compose.yaml` if you previously set them:
     - `BRINKETASK_SCHEDULER` → `SCHEDULER`
     - `BRINKETASK_PURGE_INTERVAL_SECONDS` → `PURGE_INTERVAL_SECONDS`
   - Set `BRINKETASK_IMAGE` (for example `ghcr.io/brusapa/brinketask:v0.1.0` or a digest-pinned
     reference) and verify `TRUST_PROXY` matches your container network's immediate proxy peer (see
     [Section 3](#3-reverse-proxy)).
4. **Pull and recreate both services** so `db` and `app` mount `./secrets/*`:
   ```sh
   docker compose pull app && docker compose up -d
   # Or with Podman Compose:
   podman compose pull app && podman compose up -d
   ```
5. Verify `curl --fail http://127.0.0.1:8080/healthz` and
   `curl --fail http://127.0.0.1:8080/api/v1/meta`.

#### Standard image upgrade (already using file secrets)

1. **Back up the database first** (see [Backups](#backups)).
2. Verify the digest of the new release tag and update `BRINKETASK_IMAGE` in `.env` (or `Image=` in
   `brinketask.container`).
3. Pull and recreate `app`:
   ```sh
   docker compose pull app && docker compose up -d app
   # Or with Podman Compose:
   podman compose pull app && podman compose up -d app
   ```
   On startup, BrinkeTask acquires a PostgreSQL advisory lock and applies pending Drizzle SQL
   migrations automatically (`BRINKETASK_MIGRATE=true`). Set `BRINKETASK_MIGRATE=false` only if you
   manage migrations externally.
4. Check `curl --fail http://127.0.0.1:8080/healthz` and `curl --fail http://127.0.0.1:8080/api/v1/meta`.
   If an upgrade fails after applying a migration, run the Compose restore procedure in
   [Backups](#backups) (which stops `app` first, verifies the full archive before dropping the
   database, restores into a fresh database owned by `brinketask`, verifies an application query,
   and **leaves `app` stopped**). Only after that verification succeeds, revert `BRINKETASK_IMAGE`
   in `.env` to the previous release (tag or digest) and recreate `app` so the previous image is
   started — never restart the newer release first, and do **not** use `docker compose start app`
   (which reuses the existing container):
   ```sh
   docker compose up -d --force-recreate app
   # Or with Podman Compose:
   podman compose up -d --force-recreate app
   ```
   (For Podman Quadlet, run the same fail-fast restore sequence in [Backups](#backups) using
   `systemctl --user stop brinketask.service` first and `podman exec -i systemd-brinketask-db` for
   the database commands; once verification succeeds, revert `Image=` in `brinketask.container`,
   run `systemctl --user daemon-reload`, and start `brinketask.service`.)

---

## 6. Operations

### Backups

Back up **all three** of the following (encrypted, off-host):

1. **PostgreSQL database** — holds all tasks, lists, folders, tags, recurrence history, push
   subscriptions, and notification delivery logs.
2. **VAPID key pair** (`BRINKETASK_VAPID_PUBLIC_KEY` and the VAPID private key file) — **losing the
   VAPID keys invalidates every existing push subscription** across all browsers and phones.
3. **Secrets and credentials** — OIDC client secret, PostgreSQL password / `DATABASE_URL`, and your
   sops-nix / agenix decryption key.

Create a consistent PostgreSQL dump (`-Fc` custom format, compressed):

```sh
# NixOS (local PostgreSQL):
sudo -u postgres pg_dump -Fc --no-owner --no-acl brinketask > "brinketask-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Docker Compose (or replace `docker` with `podman`):
docker compose exec -T db pg_dump -U brinketask -Fc --no-owner --no-acl brinketask \
  > "brinketask-$(date -u +%Y%m%dT%H%M%SZ).dump"
```

Restore into a **fresh** database owned by the application role (`brinketask`). Each procedure
below runs inside a fail-fast `bash` block (`set -euo pipefail`) that **stops the application
first**, reads and verifies the full dump archive **before** dropping the database, and **ends with
the application stopped** so any error (including a missing, unreadable, or truncated dump) leaves
BrinkeTask stopped and a rollback never restarts the newer release before switching versions. Do
**not** rely on `pg_restore --clean`: `--clean` only drops objects present in the dump, so tables,
columns, or indexes introduced by a later migration would remain after a rollback. Passing
`--role=brinketask` ensures every restored schema, table, sequence, and index is owned by the
application role rather than the database administrator (`postgres`):

```sh
# NixOS (local PostgreSQL — role "brinketask" is a non-superuser DynamicUser role):
bash <<'EOF'
set -euo pipefail
DUMP="brinketask-YYYYMMDDTHHMMSSZ.dump"
# Stop the application first so any subsequent preflight or restore failure leaves it stopped:
sudo systemctl stop brinketask.service
# Verify the full archive is readable and intact BEFORE dropping the database
# (`pg_restore --list` only reads the TOC and can miss truncated table-data blocks):
test -r "$DUMP"
sudo -u postgres pg_restore --file=- < "$DUMP" > /dev/null

sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS brinketask;" \
  -c "CREATE DATABASE brinketask OWNER brinketask;"
sudo -u postgres pg_restore -d brinketask \
  --no-owner --no-acl --role=brinketask --exit-on-error \
  < "$DUMP"
# Verify ownership and readability as the non-superuser application role:
sudo -u postgres psql -d brinketask -v ON_ERROR_STOP=1 \
  -c "SET ROLE brinketask; SELECT count(*) AS users FROM users; SELECT count(*) AS tasks FROM tasks; SELECT count(*) AS migrations FROM drizzle.__drizzle_migrations;"
EOF
```

```sh
# Docker Compose (or replace `docker` with `podman`; for Podman Quadlet, use
# `systemctl --user stop brinketask.service` and replace `docker compose exec -T db` with
# `podman exec -i systemd-brinketask-db`):
bash <<'EOF'
set -euo pipefail
DUMP="brinketask-YYYYMMDDTHHMMSSZ.dump"
# Stop the application first so any subsequent preflight or restore failure leaves it stopped:
docker compose stop app
# Verify the full archive is readable and intact BEFORE dropping the database
# (`pg_restore --list` only reads the TOC and can miss truncated table-data blocks):
test -r "$DUMP"
docker compose exec -T db pg_restore --file=- < "$DUMP" > /dev/null

docker compose exec -T db psql -U brinketask -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS brinketask;" \
  -c "CREATE DATABASE brinketask OWNER brinketask;"
docker compose exec -T db pg_restore -U brinketask -d brinketask \
  --no-owner --no-acl --role=brinketask --exit-on-error \
  < "$DUMP"
# Verify ownership and readability (if using an external DB with a separate admin role,
# prepend `SET ROLE <app_role>;` just like the NixOS check above):
docker compose exec -T db psql -U brinketask -d brinketask -v ON_ERROR_STOP=1 \
  -c "SELECT count(*) AS users FROM users; SELECT count(*) AS tasks FROM tasks; SELECT count(*) AS migrations FROM drizzle.__drizzle_migrations;"
EOF
```

Both blocks intentionally leave BrinkeTask **stopped**. **Only after** the block exits `0` and
the verification counts look right, bring the right release back up:

- **Rolling back to a previous release** (never restart the release being rolled back first, or
  automatic startup migrations can re-apply the schema change):
  - **NixOS:** switch to the previous generation (switches the binary and starts
    `brinketask.service`):
    ```sh
    sudo nixos-rebuild switch --rollback
    ```
  - **Docker / Podman Compose:** select the previous `BRINKETASK_IMAGE` in `.env`, then recreate
    the `app` container so it runs the previous image (do **not** use `docker compose start app`,
    which reuses the existing container):
    ```sh
    docker compose up -d --force-recreate app
    # Or with Podman Compose:
    podman compose up -d --force-recreate app
    ```
- **In-place restore on the same release** (no binary or image version change):
  - **NixOS:** `sudo systemctl start brinketask.service`
  - **Docker / Podman Compose:** `docker compose start app` (or `podman compose start app`)

> If another client session holds a connection to `brinketask`, `DROP DATABASE` refuses to drop it;
> close that session first (or use `DROP DATABASE IF EXISTS brinketask WITH (FORCE);` on PostgreSQL
> 13+).

### Health endpoints for monitoring

| Endpoint | Expected HTTP | Purpose |
| --- | --- | --- |
| `GET /livez` | `200` (`{"status":"ok"}`) | Liveness probe (process is alive). |
| `GET /healthz` | `200` healthy / `503` degraded | Readiness & monitoring probe. Checks PostgreSQL (`SELECT 1`, 2 s timeout, coalesced to one probe in flight) and the reminder scheduler. Returns `200` when DB is `ok` and scheduler is `ok`, `disabled`, or `unconfigured`. Returns `503` with stable error codes (`database_unreachable`, `timeout`, `scheduler_stalled` if no tick for > 60 s, or `overdue_jobs` if a pending reminder is unclaimed > 120 s past `fire_at`). |
| `GET /api/v1/meta` | `200` (`{"name":"BrinkeTask","version":"0.1.0"}`) | Deployed version verification. |

Inside the OCI container, `HOST` (`0.0.0.0`, mapped to `127.0.0.1` by the probe) and `PORT`
(`8080`) are already set, so `/bin/brinketask --healthcheck` probes local `/healthz` directly and
exits `0` on HTTP 200 or `1` otherwise. When running `brinketask --healthcheck` from an admin shell
on NixOS, the shell does **not** inherit systemd's `HOST`/`PORT` and defaults to `127.0.0.1:8080`.
Pass the configured bind address and port explicitly for any non-default deployment:

```sh
HOST=192.0.2.10 PORT=8081 brinketask --healthcheck
```

### Logs and graceful shutdown

- Logs are structured JSON lines on stdout (`BRINKETASK_LOG_LEVEL`: `fatal`, `error`, `warn`,
  `info`, `debug`, `trace`, or `silent`).
  - NixOS: `journalctl -u brinketask.service -f`
  - Compose: `docker compose logs -f app` (or `podman compose logs -f app`)
- Secrets, VAPID private keys, session tokens, notification action tokens, and full push
  subscription endpoint URLs are never written to logs or HTTP error bodies.
- `SIGTERM` triggers a graceful shutdown (up to 10 s): in-flight HTTP requests and any active
  scheduler tick complete before closing the PostgreSQL pool.

### Notification report (Phase 1b exit metric)

BrinkeTask records every scheduled reminder job and push delivery in PostgreSQL and exposes a
caller-scoped delivery and latency report at **Settings → Notifications → Delivery report**
(`GET /api/v1/notifications/report`, default window: last 14 civil days):

- **Counts:** `scheduled`, `accepted` (by the push service), `failed` (provider/transport errors
  after retries), `gone` (browser/OS 404/410 subscription revocation, counted separately),
  `expired` (jobs discarded > 1 h late), `cancelled`, `clicked`, and `actioned` (Complete / Snooze
  buttons from the notification).
- **Latency & 60 s SLA:** reports `p50Ms`, `p95Ms`, `maxMs`, `within60sCount / eligibleCount`, and
  `slaMet`.
- **Phase 1b exit criterion:** two weeks of daily production use without data loss, with **100%**
  of eligible due notifications accepted by the push provider in **< 60 s** (`slaMet = true`, OS or
  browser `gone` failures counted separately) and no missed notifications.

---

## 7. First-run checklist

Follow this checklist top to bottom on a new production deployment:

1. **DNS and HTTPS:** Point `tasks.example.com` (and your Pocket ID domain `id.example.com`) at
   your reverse proxy and confirm valid HTTPS certificates are issued.
2. **Pocket ID:** Create user group `brinketask`, add your user, create a confidential OIDC client
   with callback `https://tasks.example.com/auth/callback` and PKCE enabled, and save the client
   secret.
3. **VAPID keys:** Generate one P-256 VAPID key pair using the Node.js or OpenSSL command in
   [Web Push](#2-web-push-vapid-and-reminder-scheduler) and back up both keys immediately.
4. **Secrets:** Store `oidc_client_secret`, `vapid_private_key`, and (for containers/external DB)
   `postgres_password` and `database_url` in secret files (`sops-nix`/`agenix` on NixOS, or
   `./secrets/` / Podman secrets for containers). Never place secrets in git, `compose.yaml`,
   `.env`, or Nix `settings`.
5. **Deploy BrinkeTask:** Switch your NixOS configuration (`nixos-rebuild switch`) or start the
   container stack (`docker compose up -d` / `podman compose up -d` / Quadlet — after confirming
   the GHCR package is public or logging in to `ghcr.io`) bound to `127.0.0.1:8080`, with
   `BRINKETASK_PUBLIC_URL=https://tasks.example.com` and `BRINKETASK_TRUST_PROXY` set to
   `127.0.0.1` (native NixOS with a local proxy) or your container network's immediate proxy peer
   IP/CIDR (Docker/Podman; not `127.0.0.1`).
6. **Verify health and version through the proxy:**
   - `curl --fail https://tasks.example.com/livez` → `{"status":"ok"}`
   - `curl --fail https://tasks.example.com/healthz` → `status: "ok"`, `database.status: "ok"`,
     `scheduler.status: "ok"`
   - `curl --fail https://tasks.example.com/api/v1/meta` → `{"name":"BrinkeTask","version":"0.1.0"}`
7. **Verify OIDC login & access control:** Open `https://tasks.example.com`, sign in via Pocket ID,
   and confirm your Inbox loads (optional: verify a user outside group `brinketask` receives 403).
8. **Configure preferences:** Confirm your time zone (accept the browser zone prompt if shown),
   week start, date/time format, and default all-day reminder time in **Settings**.
9. **Enable and test Web Push:** Open **Settings → Notifications**, enable notifications on each
   browser/phone you use, click **Send test notification**, and verify the push arrives with the
   tab closed. Create a test task due in 2 minutes, test a **Snooze** or **Complete** action from
   the notification, and confirm the delivery appears in the **Notification report**.
10. **Enable backups & monitoring:** Schedule automated `pg_dump` backups (plus encrypted backups of
    your VAPID keys and secrets) and point your uptime monitor at
    `https://tasks.example.com/healthz`.

---

## 8. Automated deployment tests

- **NixOS VM checks (`nix flake check -L`):**
  - `checks.<system>.nixos`: boots a NixOS 26.11 VM with `services.brinketask` (`database.createLocally = true`,
    root-owned `0400` `BRINKETASK_OIDC_CLIENT_SECRET_FILE` and `push.vapidPrivateKeyFile` via
    `LoadCredential`, `BRINKETASK_TRUST_PROXY = "127.0.0.1"`, loopback-only bind) behind nginx TLS
    and verifies `/livez`, `/healthz` (`scheduler.status == "ok"`), `/api/v1/meta` version,
    `--healthcheck` CLI exit codes on healthy and DB-outage states, migrations, OIDC redirect &
    cookies, CSRF, systemd hardening, graceful restart, and zero secret leaks in the journal.
  - `checks.<system>.nixos-login`: boots a NixOS 26.11 VM running both `services.pocket-id` (v2.19.3)
    and `services.brinketask`, driving the full Authorization Code + PKCE login for a group member,
    403 denial for a non-member, logout with `Origin` check, and journal leak scanning.
  - `checks.<system>.module-eval`: evaluation-only assertions verifying secret rejection and
    `LoadCredential` wiring.
- **Docker and Podman Compose smoke test (`dev/compose-smoke.sh`):**
  - Builds `.#image`, validates OCI labels and built-in healthcheck metadata, starts the exact
    `compose.yaml` recipe in an isolated temporary directory with generated file-based secrets on a
    non-conflicting loopback port, and verifies `/livez`, `/healthz` (`database=ok`, `scheduler=ok`),
    `/api/v1/meta` version, `/bin/brinketask --healthcheck`, native container health status, and
    zero leaked secrets in logs under **both Docker and Podman**:
    ```sh
    dev/compose-smoke.sh --engine both
    ```
