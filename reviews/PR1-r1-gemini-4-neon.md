# Review of PR #1 by Gemini 4 Neon

## Summary

PR #1 delivers a clean, well-structured Phase 0 scaffold for BrinkeTask: a strict ESM TypeScript pnpm monorepo (`packages/core`, `apps/server`, `apps/web`), a Nix flake targeting `nixos-26.11` with `packages.brinketask`, `packages.image`, `nixosModules.default`, `devShells.default`, `formatter`, and `checks` (including a sandboxed Postgres-backed quality check and an end-to-end HTTPS reverse-proxy `nixosTest`), an example `compose.yaml` bound exclusively to `127.0.0.1`, a GitHub Actions workflow, and clear documentation.

All acceptance criteria that could be executed in this environment passed, no secrets or internal data are committed, and the systemd hardening and NixOS VM test are thorough. However, there are three **IMPORTANT** findings in the critical deployment/security area that should be addressed before merging:

1. `services.brinketask.environmentFile` uses `types.path`, which silently copies a Nix path literal into the world-readable `/nix/store`.
2. `GET /healthz` returns raw database error messages on an unauthenticated, reverse-proxied endpoint.
3. `packages.brinketask` uses `makeWrapper` instead of `makeBinaryWrapper`, pulling `bash` into the runtime closure and OCI image despite the documented "no shell" image posture.

---

## Findings

### BLOCKING

None.

### IMPORTANT

#### 1. `services.brinketask.environmentFile` allows secrets to be copied into `/nix/store`
- **Location:** `nix/module.nix:69-78`
- **Issue:** `environmentFile` is typed as `types.nullOr types.path`. While string paths like `"/run/secrets/brinketask.env"` remain external, passing a Nix path literal (e.g., `environmentFile = ./secrets.env;`) is accepted by `types.path` and interpolates into `EnvironmentFile=/nix/store/<hash>-secrets.env` in the generated systemd unit, copying secret material into the world-readable Nix store. This contradicts the option's own description (`nix/module.nix:75`: *"Loaded by systemd, so it is never copied to the Nix store"*) and weakens the store-leak guard already enforced for `settings.DATABASE_URL` (`nix/module.nix:143-145`).
- **Fix:** Change `type = types.nullOr types.path;` to `type = types.nullOr types.externalPath;` (verified present in the flake's pinned `nixos-26.11` `nixpkgs`; it rejects Nix path literals, store-context strings, and relative paths while accepting runtime paths such as `"/run/secrets/brinketask.env"` and sops-nix/agenix `.path` strings).

#### 2. `/healthz` exposes raw database error strings on an unauthenticated endpoint
- **Location:** `apps/server/src/app.ts:44-50`
- **Issue:** On failure, `GET /healthz` returns raw `error.message` in `checks.database.error` (`503`). Because BrinkeTask is deployed behind an Internet-facing reverse proxy that forwards `/` directly to the app (`docs/deployment.md:108`, `nix/tests/nixos.nix:44`), raw driver/OS/DNS/Postgres errors (such as internal hostnames, ports, role names, or auth failure reasons) can leak to unauthenticated callers.
- **Fix:** Keep logging the full error server-side (`logger.warn({ err: error }, 'health check failed')`), and return a sanitized error code/message in the HTTP JSON payload (for example `error: 'database_unreachable'`, or `'timeout'` vs `'database_unreachable'`). Update the unit test expectation in `apps/server/src/app.test.ts:41-44` accordingly.

#### 3. `makeWrapper` pulls `bash` into the runtime closure and OCI image
- **Location:** `nix/package.nix:9`, `nix/package.nix:48`, `nix/package.nix:65`, `docs/deployment.md:37`
- **Issue:** `packages.brinketask` builds `bin/brinketask` with the shell-based `makeWrapper`. Running `nix why-depends` on the built package confirms `bin/brinketask` is the sole reference pulling `bash` into the runtime closure and the OCI image. This increases image size and container attack surface, and directly contradicts `docs/deployment.md:37` (*"It contains only the server, the web assets, Node.js and CA certificates (no shell or package manager)"*).
- **Fix:** Replace `makeWrapper` with `makeBinaryWrapper` in `nix/package.nix:9` and `nix/package.nix:48` (`makeBinaryWrapper` provides a drop-in `makeWrapper` function supporting `--add-flags` and `--set-default`). Verify with `nix why-depends` that `bash` is no longer in the package or OCI image closure.

### MINOR

#### 1. `nixosTest` does not exercise `services.brinketask.environmentFile`
- **Location:** `nix/tests/nixos.nix:29-34`, `docs/deployment.md:150`
- **Issue:** `environmentFile` is the only sanctioned mechanism for injecting secrets into the `DynamicUser = true` + `ProtectSystem = "strict"` + `PrivateUsers = true` service, but `nix/tests/nixos.nix` does not configure or test it. Also, `docs/deployment.md:150` states that the VM test checks the 503 response *"when PostgreSQL is stopped"*, whereas `nix/tests/nixos.nix:94` sets `ALLOW_CONNECTIONS false` (stopping `postgresql.target` would stop `brinketask.service` via `Requires=`).
- **Fix:** Add a root-owned `0400` test environment file in `nix/tests/nixos.nix` and assert that a variable defined in it is loaded by the service (or add a subtest covering `database.createLocally = false` with `environmentFile`). Update `docs/deployment.md:150` to say *"when PostgreSQL refuses connections"*.

#### 2. `settings` can silently override dedicated typed module options
- **Location:** `nix/module.nix:29-36`, `nix/module.nix:118-126`, `nix/module.nix:181-182`
- **Issue:** Because `cfg.settings` is merged last (`// lib.mapAttrs (_: toEnvValue) cfg.settings`), setting `settings.PORT`, `settings.HOST`, or `settings.BRINKETASK_PUBLIC_URL` silently overrides the dedicated options (e.g., causing `openFirewall` to open `cfg.port` while the app listens on `settings.PORT`). Additionally, `database.user` (`nix/module.nix:122-124`) is documented as applying *"when `database.createLocally` is true"*, but lines `181-182` apply it unconditionally to `User`/`Group`.
- **Fix:** Merge `cfg.settings` before the dedicated options (or add assertions forbidding `HOST`, `PORT`, and `BRINKETASK_PUBLIC_URL` in `settings`), and clarify the `database.user` description.

#### 3. Unguarded `pg_advisory_unlock` in `finally` can mask migration failures
- **Location:** `apps/server/src/db/migrate.ts:27-29`
- **Issue:** If `migrate()` fails because the database connection dropped or was terminated, the `finally` block awaits `SELECT pg_advisory_unlock(...)`, which throws a second error and replaces the original migration error (even though PostgreSQL automatically releases session-level advisory locks when the connection closes).
- **Fix:** Wrap the unlock query in `try { ... } catch (unlockError) { logger.warn({ err: unlockError }, 'failed to release migration lock'); }`.

#### 4. CI cache key, Nix format enforcement, and `quality` fileset parity
- **Location:** `.github/workflows/ci.yml:11-13`, `.github/workflows/ci.yml:21-39`, `flake.nix:23-33`, `nix/package.nix:21-34`
- **Issue:**
  - `.github/workflows/ci.yml:37` omits `flake.nix` from `hashFiles('flake.lock', 'pnpm-lock.yaml', 'nix/**')`, so edits to `flake.nix` alone do not rotate the cache key.
  - `.github/workflows/ci.yml:13` sets `cancel-in-progress: true` unconditionally, which can cancel in-progress `push` runs on `main`.
  - Neither `flake.nix` `checks` nor `.github/workflows/ci.yml` runs `nix fmt -- --fail-on-change`, so unformatted Nix changes can pass CI.
  - `nix/package.nix:21-34` excludes `compose.yaml` from `src`, so `nix/tests/quality.nix` does not Prettier-check `compose.yaml` even though local `pnpm lint` does (`.prettierignore` does not exclude `compose.yaml`).
  - Third-party actions in `.github/workflows/ci.yml:21,30,35` are pinned to mutable major tags (`@v5`, `@v31`, `@v6`) rather than full commit SHAs.
- **Fix:** Add `'flake.nix'` to the cache key `hashFiles(...)`; use `cancel-in-progress: ${{ github.ref != 'refs/heads/main' }}`; add a Nix format check step (or flake check); align `quality.nix`'s source fileset (or `.prettierignore`) with local `pnpm lint`; and consider pinning GitHub Actions to commit SHAs.

#### 5. Example `compose.yaml` container hardening and URL-safe password guidance
- **Location:** `compose.yaml:27-38`, `docs/deployment.md:57`
- **Issue:** `compose.yaml` correctly publishes only `127.0.0.1:8080:8080` and keeps Postgres internal, and correctly mounts `/var/lib/postgresql` for Postgres 18. However, `services.app` does not apply basic container hardening (`read_only`, `cap_drop`, `no-new-privileges`), and `DATABASE_URL` directly interpolates `${POSTGRES_PASSWORD}` without noting that URL-reserved characters (`@`, `#`, `/`, `?`, `%`) will break URL parsing.
- **Fix:** Add `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, and `security_opt: [no-new-privileges:true]` to `services.app`, and note in `compose.yaml`/`docs/deployment.md` that `POSTGRES_PASSWORD` must be URL-safe (e.g., hex).

---

## Verification

| Check / Command | Result |
| --- | --- |
| `git log --format="%h %an <%ae> %s" origin/main..HEAD` | Pass — 10 logical Conventional Commits matching `PROCESS.md` conventions. |
| Diff scan for secrets, internal hostnames/IPs, emails, non-English content | Pass — none found (only loopback/bind literals and `example.com` / `brinketask.test` placeholders). |
| `nix flake show --no-write-lock-file` | Pass — exposes `packages.{brinketask,image,default}`, `nixosModules.default`, `checks.{brinketask,quality,nixos}`, `devShells.default`, `formatter`. |
| `nix fmt -- --fail-on-change` | Pass — 6 Nix files checked, 0 changed. |
| `nix flake check -L --no-write-lock-file` | Pass — all flake outputs evaluate cleanly. |
| `nix build .#checks.x86_64-linux.quality --rebuild --no-link -L` | Pass (18 s, fresh sandbox rebuild) — `pnpm typecheck`, `pnpm lint` (ESLint + Prettier), `pnpm test` (`core` 2/2, `server` 18/18 incl. 3 Postgres integration tests, `web` 2/2), and `pnpm build` all passed. |
| `nix build .#checks.x86_64-linux.nixos --rebuild --no-link -L` | Pass (22 s, fresh VM run) — all subtests passed (`/livez`, `/healthz`, `/api/v1/meta`, `/` and SPA fallback over HTTPS via nginx, baseline migration, hardening checks, `127.0.0.1:8080` bind, 503 health check + recovery, graceful restart). |
| Built `brinketask` binary against throwaway local PostgreSQL in `nix develop` | Pass — `/livez` 200, `/healthz` 200, `/api/v1/meta` 200, `/` 200 (SPA `<title>BrinkeTask</title>`), path traversal (`--path-as-is /../drizzle/0000_baseline.sql`) safely blocked, `SIGTERM` exited 0 with `shutdown complete`. |
| OCI image inspection (`nix build .#image --no-link` tarball + config JSON + layers + `nix why-depends`) | Verified 68 MiB compressed, reproducible timestamps (`1970-01-01T00:00:01+00:00`), `User: 10001:10001`, `WorkingDir: /var/empty` (present), `/tmp` `1777`, `HOST=0.0.0.0`, `PORT=8080`, `ExposedPorts: 8080/tcp`, OCI labels, IANA timezone support via ICU; identified `bash` pulled in solely by `makeWrapper` (Finding #3). |
| `nix eval` on `nixosModules.default` (`environmentFile` + generated systemd unit) | Reproduced `environmentFile = ./compose.yaml` silently copying into `/nix/store` via `types.path`, and confirmed `lib.types.externalPath` is available and rejects path literals / store-context strings (Finding #1). |
| Container runtime (`podman` / `docker`) | Not executed live in this review sandbox (sandbox restricts rootless Podman runtime directory); OCI image config, layers, and `compose.yaml` were inspected directly instead. |

No Node.js segfaults (exit 139) occurred during verification.

VERDICT: CHANGES_REQUESTED
