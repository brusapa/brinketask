# P1-T15 Report: First release, published OCI image and deployment guide

Branch: `p1/release-deployment` (from `main`)
Version: `0.1.0` (tag not created by this PR; created by Hermes after review and go-ahead)

## Summary of deliverables

1. **Published OCI image workflow (`.github/workflows/image.yml`) & image metadata (`nix/image.nix`, `flake.nix`):**
   - Builds the `linux/amd64` OCI image with Nix (`nix build .#image`), keeping the runtime closure
     shell-less (`nodejs-slim_24`, compiled binary wrapper, CA certs, minimal `fakeNss`, `/tmp`).
   - Added `/bin/brinketask --healthcheck` (`apps/server/src/healthcheck.ts`, wired in
     `apps/server/src/main.ts` before config/DB startup) and configured the OCI image's built-in
     shell-less `Healthcheck` (`["CMD", "/bin/brinketask", "--healthcheck"]`), so both Docker and
     Podman run native healthchecks directly without `/bin/sh`.
   - Set OCI labels (`org.opencontainers.image.title`, `description`, `source`, `version`, and
     `revision` from `self.rev` on clean git commits); omitted `org.opencontainers.image.licenses`
     because the license is undecided (`DECISIONS.md`).
   - `.github/workflows/image.yml` uses least-privilege permissions (`contents: read` at workflow
     level; `packages: write` granted **only** in the `publish` job) and pins every third-party
     action to its full commit SHA.
   - Pull requests run `build-and-verify` in dry-run mode (build `.#image`, validate OCI labels and
     revision, run `dev/compose-smoke.sh --engine docker`, do not log in or push).
   - Pushes to `main` publish `ghcr.io/brusapa/brinketask:edge`; pushes to `v*` tags verify the tag
     matches `v<version>` from `package.json`, publish `ghcr.io/brusapa/brinketask:vX.Y.Z` (plus
     `latest` for stable `vX.Y.Z` tags without a prerelease suffix), verify the loaded image ID
     matches the verified build, and print the pushed immutable digest in `$GITHUB_STEP_SUMMARY`.
   - Added `nix/tests/actionlint.nix` (with embedded `shellcheck`) to `flake.nix` checks and
     `devShells.default`, and updated `.github/workflows/ci.yml` to also run on `v*` tags.
   - Multi-arch (`aarch64-linux`) was intentionally deferred because `flake.nix` currently builds
     and tests `x86_64-linux` only.

2. **Versioning and release notes (`0.1.0`):**
   - Bumped `packages/core/src/version.ts`, root `package.json`, `packages/core/package.json`,
     `apps/server/package.json`, `apps/web/package.json`, and synced `nix/package.nix` directly to
     `package.json` via `lib.importJSON`.
   - Added `packages/core/src/version.test.ts` to assert all manifests stay in sync with
     `packages/core/src/version.ts`; `GET /api/v1/meta` reports `{ "name": "BrinkeTask", "version": "0.1.0" }`.
   - Added `CHANGELOG.md` (Keep a Changelog 1.1.0) covering Phase 0, Phase 1a, and Phase 1b, and
     updated `README.md` status and document links.

3. **Production deployment guide (`docs/deployment.md`) and `compose.yaml`:**
   - Extended `docs/deployment.md` into an end-to-end production guide covering:
     - Pocket ID 2.19.3 OIDC setup (confidential client, callback URL, PKCE S256, `brinketask`
       group, `openid profile email groups` scopes and `groups` claim).
     - Web Push VAPID key generation with built-in Node.js (`node:crypto`) and OpenSSL commands
       (removed `npx web-push`), `mailto:` subject, key-loss warning, and why HTTPS is mandatory.
     - Reverse proxy configuration (`BRINKETASK_PUBLIC_URL`, `X-Forwarded-Proto/Host/For`,
       `BRINKETASK_TRUST_PROXY`, `Origin` preservation, explicit statement that WebSockets are not
       needed) with minimal Caddy and nginx examples.
     - Native NixOS module example (`database.createLocally = true`, sops-nix/agenix `*_FILE`
       secrets loaded via systemd `LoadCredential`, loopback firewall posture, upgrades and
       rollbacks).
     - Published OCI image digest verification (`skopeo inspect`, `docker buildx imagetools inspect`,
       `docker`/`podman image inspect`, digest pinning), hardened `compose.yaml`, rootless Podman
       Quadlet systemd units, and container upgrades with migrations.
     - Operations: `pg_dump` / `pg_restore` backup examples and required backup inventory (database +
       VAPID keys + secrets), `/livez` + `/healthz` + `/api/v1/meta` monitoring, JSON logs, and the
       notification delivery/latency report as the Phase 1b 2-week exit metric.
     - Numbered top-to-bottom first-run checklist.
   - Updated `compose.yaml` to default to `ghcr.io/brusapa/brinketask:v0.1.0` (overridable via
     `BRINKETASK_IMAGE`), mount all secrets exclusively as read-only files from `./secrets/`
     (`POSTGRES_PASSWORD_FILE`, `DATABASE_URL_FILE`, `BRINKETASK_OIDC_CLIENT_SECRET_FILE`,
     `BRINKETASK_VAPID_PRIVATE_KEY_FILE`), avoid `podman-compose 1.3`'s self-referential
     `${VAR:-default}` expansion bug using short `.env` variable names, and inherit the image's
     built-in shell-less healthcheck. Added `/secrets/` to `.gitignore` and updated
     `apps/server/src/config.test.ts` to assert every secret in `SECRET_VARIABLES` uses `*_FILE` in
     `compose.yaml`.

4. **Verification extensions (`nix/tests/nixos.nix` and `dev/compose-smoke.sh`):**
   - Extended `nix/tests/nixos.nix` (already deploying `database.createLocally = true` with
     root-owned `0400` `*_FILE` secrets via `LoadCredential` behind nginx TLS) to verify
     `/api/v1/meta` reports `0.1.0`, `brinketask --healthcheck` exits `0` when healthy and fails
     during a PostgreSQL outage (`503`), and port `8080` binds loopback only.
   - Added `dev/compose-smoke.sh` to validate OCI labels/revision/healthcheck metadata and smoke-test
     `compose.yaml` with generated file-based secrets on an isolated loopback port.

## Verification results (initial implementation, historical — `a536ed1`)

All checks below were run against the initial committed tree (`a536ed1`), prior to PR #39 round-1
review fixes (see [PR #39 Fix Round 1](#pr-39-fix-round-1) below for updated checks).

### 1. `nix flake check --no-write-lock-file -L`

All 25 flake checks passed (`packages.brinketask`, `packages.image`, `checks.brinketask`,
`checks.quality`, `checks.nixos`, `checks.nixos-login`, `checks.format`, `checks.shellcheck`,
`checks.actionlint`, `checks.module-eval`, `devShells.default`, `formatter`):

```text
packages/core test:  Test Files  15 passed (15)
packages/core test:       Tests  596 passed (596)
apps/web test:       Test Files  14 passed (14)
apps/web test:            Tests  269 passed (269)
apps/server test:    Test Files  28 passed (28)
apps/server test:         Tests  417 passed (417)
all checks passed!
```

### 2. Local `pnpm` checks and `actionlint`

```text
pnpm typecheck                                        # pass (core, server, web)
pnpm lint                                             # pass (eslint . && prettier --check .)
pnpm test                                             # pass
pnpm build                                            # pass
pnpm --filter @brinketask/server exec drizzle-kit check # Everything's fine
actionlint -shellcheck="$(which shellcheck)" .github/workflows/*.yml  # 0 findings
```

### 3. `dev/compose-smoke.sh` (Podman and Docker, with `--expect-revision a536ed1...`)

Note on the dev host's Docker bridge: as recorded in `tasks/P0-T1-scaffold.REPORT.md`, this host's
nftables `inet filter forward` policy is `drop`, which blocks container-to-container traffic across a
Docker bridge network (verified with two official `postgres:18-alpine` containers). On this host,
`compose.yaml` was verified end-to-end with **Podman Compose** (`podman-compose 1.3.0`), validated
with **`docker-compose config`** (nixpkgs `docker-compose 5.7.1`), and the exact Nix-built OCI image
with file-based secrets and PostgreSQL 18 was verified end-to-end under **Docker** (`26.1.5`) via
`--engine docker-shared-net`. In GitHub Actions (`ubuntu-latest`), `.github/workflows/image.yml` runs
`dev/compose-smoke.sh --engine docker` (full Docker Compose bridge mode) on every PR and push.

Verbatim output (clean committed tree):

```text
==> === starting compose smoke test with podman ===
Loaded image: localhost/brinketask:dev
PASS  [podman] image OS is linux
PASS  [podman] image arch is amd64
PASS  [podman] image user is 10001:10001
PASS  [podman] label title
PASS  [podman] label source
PASS  [podman] label version
PASS  [podman] license label omitted
PASS  [podman] built-in shell-less healthcheck
PASS  [podman] label revision
==> [podman] starting compose stack (brinketask-smoke-podman-438797) on 127.0.0.1:18080
PASS  [podman] /healthz reports database=ok and scheduler=ok
       {"status":"ok","checks":{"database":{"status":"ok"},"scheduler":{"status":"ok","lastTickAt":"2026-12-19T10:54:28.511Z"}}}
PASS  [podman] /livez reports status=ok
PASS  [podman] /api/v1/meta name
PASS  [podman] /api/v1/meta version
PASS  [podman] / serves BrinkeTask SPA
PASS  [podman] /bin/brinketask --healthcheck exits 0 inside distroless container
PASS  [podman] native container health status
PASS  [podman] no secrets leaked to app container logs
==> tearing down compose project brinketask-smoke-podman-438797
PASS  [podman] clean teardown complete
==> all compose smoke checks passed (podman)
==> === starting Docker compose config + shared-netns smoke test ===
Loaded image: brinketask:dev
PASS  [docker] image OS is linux
PASS  [docker] image arch is amd64
PASS  [docker] image user is 10001:10001
PASS  [docker] label title
PASS  [docker] label source
PASS  [docker] label version
PASS  [docker] license label omitted
PASS  [docker] built-in shell-less healthcheck
PASS  [docker] label revision
PASS  [docker] compose.yaml passes compose config validation
PASS  [docker] PostgreSQL 18 ready with POSTGRES_PASSWORD_FILE
PASS  [docker] /healthz reports database=ok and scheduler=ok
       {"status":"ok","checks":{"database":{"status":"ok"},"scheduler":{"status":"ok","lastTickAt":"2026-12-19T10:54:38.02Z"}}}
PASS  [docker] /livez reports status=ok
PASS  [docker] /api/v1/meta name
PASS  [docker] /api/v1/meta version
PASS  [docker] / serves BrinkeTask SPA
PASS  [docker] /bin/brinketask --healthcheck exits 0 inside distroless container
PASS  [docker] native container health status
PASS  [docker] no secrets leaked to app container logs
==> removing temporary Docker containers (brinketask-smoke-docker-app-438546 brinketask-smoke-docker-db-438546)
PASS  [docker] clean teardown complete
==> all compose smoke checks passed (docker-shared-net)
```

### 4. VAPID key-generation snippet verification

Tested both documented commands (`node -e ...` and the pure `openssl` snippet across 50 generated
key pairs) against Node's `crypto.createECDH('prime256v1')` validation: 65-byte uncompressed P-256
public keys (`0x04` prefix), 32-byte private keys, matching public key derivation, unpadded
base64url encoding.

## PR #39 Fix Round 1

Addressed all accepted items from `reviews/PR39-r1-claude.md` and `reviews/PR39-r1-gpt.md`:

1. **Fresh-database restore & role ownership (`docs/deployment.md`):** Replaced `pg_restore --clean`
   with restoring into a freshly dropped/recreated database owned by `brinketask`, passing
   `--no-owner --no-acl --role=brinketask --exit-on-error` so all restored schemas, tables, and
   sequences belong to the application role (not `postgres`) and objects from later migrations
   cannot survive rollback. Added a mandatory pre-restart application verification query
   (`SET ROLE brinketask; SELECT count(*) ...`) for both NixOS and Compose rollbacks.
2. **Quadlet healthcheck (`docs/deployment.md`):** Removed the plain-string `HealthCmd=` (and
   `Health*` overrides) from `brinketask.container` so Podman inherits the OCI image's built-in
   shell-less exec-form `HEALTHCHECK` (`["CMD", "/bin/brinketask", "--healthcheck"]`).
3. **Quadlet first-start commands (`docs/deployment.md`):** Replaced
   `systemctl --user enable --now` (which fails on Quadlet-generated units) with
   `systemctl --user daemon-reload`, `systemctl --user start brinketask.service`, and
   `systemctl --user status brinketask-db.service brinketask.service` (`WantedBy=default.target`
   in `[Install]` handles boot enablement during `daemon-reload`).
4. **Compose upgrade path (`docs/deployment.md`):** Separated fresh install (new `db-data` volume)
   from upgrading an existing pre-v0.1.0 Compose installation: preserve the existing
   `POSTGRES_PASSWORD` (never regenerate against an initialized volume), move existing OIDC and
   VAPID secrets into `./secrets/*`, and rename `BRINKETASK_SCHEDULER` → `SCHEDULER` and
   `BRINKETASK_PURGE_INTERVAL_SECONDS` → `PURGE_INTERVAL_SECONDS` before recreating the stack.
5. **Release publish gating (`.github/workflows/image.yml`, `.github/workflows/ci.yml`):** Added
   an in-workflow `flake-check` job on pushes to `main` and `v*` tags, gated `publish` on
   `needs: [build-and-verify, flake-check]` for the exact same `github.sha`, verified tagged
   commits are reachable from `origin/main` (`git merge-base --is-ancestor` after unshallowing and
   fetching `origin/main`), kept `packages: write` restricted solely to `publish`, and removed the
   redundant `tags: ['v*']` trigger from `ci.yml`.
6. **Container `TRUST_PROXY` guidance (`docs/deployment.md`):** Replaced `127.0.0.1` in container
   recipes with instructions to identify and trust the real immediate proxy peer (Docker Compose
   `brinketask_default` gateway, Podman/Quadlet `systemd-brinketask` gateway or rootless forwarder
   peer, or shared-network proxy container IP/subnet).
7. **GHCR package visibility (`docs/deployment.md`):** Documented that GHCR creates new packages
   as private by default, how to set `ghcr.io/brusapa/brinketask` to public after the first publish
   and link it to the repository, and how to authenticate via `--password-stdin` while private.
8. **Compose no-Web-Push variable names (`docs/deployment.md`):** Updated the Compose note to name
   the `.env` inputs `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT`.
9. **NixOS healthcheck `HOST`/`PORT` note (`docs/deployment.md`):** Documented that
   `brinketask --healthcheck` does not inherit systemd's environment in an admin shell and showed
   `HOST=192.0.2.10 PORT=8081 brinketask --healthcheck` for non-default binds.
10. **Review file hygiene (`reviews/PR39-r1-claude.md`):** Replaced the literal file-URI prefix
    with "file URI" and confirmed zero hits across `git diff origin/main...HEAD`.

### Round-1 verification results

1. **Nix CI-parity checks (`nix build --no-link .#checks.x86_64-linux.{quality,actionlint,format,shellcheck,module-eval} -L`):**
   - `checks.quality`: passed (`packages/core`: 15 files / 596 tests; `apps/web`: 14 files / 269
     tests; `apps/server`: 28 files / 417 tests incl. PostgreSQL integration tests; `typecheck`,
     `lint`, `build`).
   - `checks.actionlint`: passed (0 findings with embedded `shellcheck`).
   - `checks.format`, `checks.shellcheck`, `checks.module-eval`: passed.
2. **Local `pnpm` & Drizzle checks:** `pnpm typecheck`, `pnpm lint`, and
   `pnpm --filter @brinketask/server exec drizzle-kit check` passed.
3. **Quadlet dry-run (`quadlet -user -dryrun`):** Extracted all 4 unit files from
   `docs/deployment.md` into a temp `QUADLET_UNIT_DIRS` directory; generated
   `brinketask-db-volume.service`, `brinketask-network.service` (`systemd-brinketask`),
   `brinketask-db.service`, and `brinketask.service` with exit `0`, confirmed zero `--health-cmd`
   flags on `brinketask.service`, and confirmed `WantedBy=default.target` and
   `Requires=brinketask-db.service`.
4. **PostgreSQL 18 restore test:** Ran real Drizzle migrations as non-superuser role `brinketask`,
   dumped with `pg_dump -U postgres -Fc --no-owner --no-acl`, created a simulated later-migration
   table, dropped and recreated `brinketask` owned by `brinketask`, restored with
   `pg_restore --no-owner --no-acl --role=brinketask --exit-on-error`, and verified:
   - `SET ROLE brinketask; SELECT count(*) ...` succeeded on `users`, `tasks`, and
     `drizzle.__drizzle_migrations` (`9` migrations);
   - `non_app_tables=0`, `non_app_seqs=0` across `public` and `drizzle`;
   - simulated later-migration table was absent;
   - re-running `runMigrations` as `brinketask` succeeded.
5. **Added-line hygiene scan:** the added-line file-URI scan across `git diff origin/main...HEAD`
   returned zero hits; `git diff --check origin/main...HEAD` clean; no home paths, private IPs, or
   frozen-tree changes in diff.

## PR #39 Fix Round 2

Addressed all items from `reviews/PR39-r2-gpt.md` and `reviews/PR39-r2-claude.md`:

1. **Restore ends with application stopped & safe rollback commands (`docs/deployment.md`):**
   Removed the trailing `systemctl start` and `docker compose start app` from the shared restore
   blocks so both NixOS and Compose procedures end with BrinkeTask **stopped**. Updated the NixOS
   rollback section, Compose rollback section, and post-restore guidance to switch releases **only
   after** the verification query succeeds: `sudo nixos-rebuild switch --rollback` on NixOS, or
   reverting `BRINKETASK_IMAGE` in `.env` and running `docker compose up -d --force-recreate app`
   (never `docker compose start app`, which reuses the existing container, and never restarting the
   release being rolled back before switching).
2. **Fail-fast restore with pre-drop archive validation (`docs/deployment.md`):** Wrapped both the
   NixOS and Compose restore procedures in fail-fast `bash` blocks (`set -euo pipefail`) that check
   `test -r "$DUMP"` and `pg_restore --list < "$DUMP" > /dev/null` **before** stopping the service
   or dropping the database, so missing/unreadable/corrupt archives abort before mutating state and
   any subsequent failure leaves BrinkeTask stopped.
3. **Single `nix flake check` per push to `main` and release tags (`.github/workflows/ci.yml`):**
   Consolidated `build-and-verify` and `publish` from `.github/workflows/image.yml` into
   `.github/workflows/ci.yml` (removing the duplicate workflow) so every push to `main` and every
   `v*` tag push runs `nix flake check -L` **once**, with zero cache-key save collisions.
   `publish` remains gated on `needs: [flake-check, build-and-verify]` for the exact same
   `github.sha`, preserves tag/version matching and `origin/main` ancestry verification, keeps PRs
   in dry-run mode, and confines `packages: write` exclusively to `publish`.
4. **Fresh-install-ready `TRUST_PROXY` defaults (`docs/deployment.md`):** Shipped `TRUST_PROXY=`
   empty in the Compose `.env` template and commented out `# Environment=BRINKETASK_TRUST_PROXY=...`
   in the Quadlet `brinketask.container` unit so fresh installs start cleanly before the operator
   inspects the container network peer.
5. **Accurate peer-IP discovery guidance (`docs/deployment.md`):** Replaced the inaccurate "debug
   logs" advice in Section 3 with starting with `BRINKETASK_TRUST_PROXY` empty, signing in once
   through the reverse proxy, and reading `SELECT ip FROM sessions ORDER BY created_at DESC LIMIT 1;`
   from PostgreSQL.

### Round-2 verification results

1. **Nix CI-parity checks (`nix build --no-link .#checks.x86_64-linux.{quality,actionlint,format,shellcheck,module-eval} -L`):**
   - `checks.quality`: passed (`packages/core`: 15 files / 596 tests; `apps/web`: 14 files / 269
     tests; `apps/server`: 28 files / 417 tests incl. PostgreSQL integration tests; `typecheck`,
     `lint`, `build`).
   - `checks.actionlint`: passed (0 findings with embedded `shellcheck` on consolidated `ci.yml`).
   - `checks.format`, `checks.shellcheck`, `checks.module-eval`: passed.
2. **Local `pnpm`, `actionlint`, and Drizzle checks:** `pnpm typecheck`, `pnpm lint`,
   `actionlint -shellcheck="$(command -v shellcheck)" .github/workflows/*.yml`, and
   `pnpm --filter @brinketask/server exec drizzle-kit check` passed.
3. **PostgreSQL 18 fail-fast restore & session query test:**
   - Negative control 1 (missing dump): failed on `test -r` before `DROP DATABASE`; simulated
     later-migration table remained intact.
   - Negative control 2 (corrupt dump): failed on `pg_restore --list` before `DROP DATABASE`;
     simulated later-migration table remained intact.
   - Happy path: `test -r`, `pg_restore --list`, `DROP`/`CREATE DATABASE ... OWNER brinketask`,
     `pg_restore --no-owner --no-acl --role=brinketask --exit-on-error`, and
     `SET ROLE brinketask; SELECT count(*) ...` passed (`users=0`, `tasks=0`, `migrations=9`),
     with `non_app=0` and `has_later=0`.
   - Verified `SET ROLE brinketask; SELECT ip FROM sessions ORDER BY created_at DESC LIMIT 1;`
     succeeds against the migrated schema.
4. **Quadlet dry-run & Compose `.env` template check:**
   - `quadlet -user -dryrun` on the 4 unit files extracted from `docs/deployment.md` exited `0`,
     omitted `BRINKETASK_TRUST_PROXY` from `brinketask.service`'s `ExecStart`, and emitted no
     `--health-cmd`.
   - `podman-compose config` with the extracted `.env` template resolved
     `BRINKETASK_TRUST_PROXY: ''`, and `parseTrustedProxies("")` returned `{"entries":[]}`.
5. **Diff & hygiene scan:** `git diff --check` clean; added-line scan across `git diff origin/main`
   confirmed zero literal file-URI prefixes, zero home paths, zero private IPs, and untouched
   `research/` / `spikes/`.

## PR #39 Fix Round 3

Addressed both findings from `reviews/PR39-r3-gpt.md` (docs-only):

1. **Stop application at the start of each fail-fast restore block (`docs/deployment.md`):** Moved
   `sudo systemctl stop brinketask.service` (NixOS) and `docker compose stop app` (Compose, plus
   matching `systemctl --user stop brinketask.service` guidance for Podman Quadlet) to the top of
   each `set -euo pipefail` restore block, before archive preflight checks and `DROP DATABASE`. Any
   missing, unreadable, or corrupt dump now leaves the release being rolled back stopped instead of
   continuing to accept writes. Updated the NixOS and Compose/Quadlet rollback cross-references to
   match.
2. **Full archive read before `DROP DATABASE` (`docs/deployment.md`):** Replaced
   `pg_restore --list < "$DUMP" > /dev/null` (which only reads the TOC) with
   `pg_restore --file=- < "$DUMP" > /dev/null` in both the NixOS and Compose/Quadlet restore blocks
   so truncated or corrupt table-data blocks abort before `DROP DATABASE`.

### Round-3 verification results

1. **PostgreSQL 18 truncated-dump negative control & restore test** (throwaway local PostgreSQL 18
   instance, `valid.dump` = 21,094 bytes, `truncated-data.dump` = 14,765 bytes cut inside the
   table-data section, with a live `simulated_later_migration` table):
   - **Baseline proof:** `pg_restore --list < truncated-data.dump > /dev/null` exited `0`,
     confirming `--list` misses data-block truncation.
   - **Negative control 1 (missing dump):** stopped service first (`stopped_first=yes`), exited `1`
     on `test -r` before `DROP DATABASE`; `simulated_later_migration` remained intact.
   - **Negative control 2 (truncated inside data block):** stopped service first
     (`stopped_first=yes`), exited `1` on `pg_restore --file=-`
     (`pg_restore: error: could not read from input file: end of file`) before `DROP DATABASE`;
     `simulated_later_migration` remained intact.
   - **Happy path (valid dump):** stopped service first (`stopped_first=yes`), full archive read
     passed, recreated `brinketask` owned by `brinketask`, restored with
     `--no-owner --no-acl --role=brinketask --exit-on-error`, removed `simulated_later_migration`
     (`has_later=f`), verified `non_app_owners=0`, and verified counts as `brinketask`
     (`users=50`, `tasks=200`, `migrations=1`).
2. **Formatting, lint, and diff hygiene:** `pnpm lint` (Prettier + ESLint) and `git diff --check`
   passed; added-line scan across `git diff origin/main` confirmed zero literal file-URI prefixes,
   zero home paths, zero private IPs, and untouched `research/` / `spikes/` (no workflow files were
   touched).

## Commits

- `chore: bump version to 0.1.0 and add version sync test`
- `feat: add CLI healthcheck probe, OCI labels, and extended NixOS test`
- `feat: switch compose.yaml to file secrets and add compose smoke script`
- `ci: publish OCI image to GHCR and add actionlint flake check`
- `docs: add CHANGELOG and complete v0.1.0 deployment guide`
- `docs: add P1-T15 release and deployment report`
- `docs: add PR39 r1 Claude review`
- `docs: add PR39 r1 GPT review`
- `ci: gate OCI image publish on full flake check and main ancestry`
- `docs: fix restore ownership, Quadlet, Compose upgrade, and proxy docs`
- `docs: replace literal file-URI prefix in PR39 Claude review`
- `docs: update P1-T15 report with PR39 round-1 fixes`
- `docs: add PR review round 2 reports`
- `docs: remove literal file-URI prefix from review`
- `docs: make restore fail-fast, end stopped, and fix container TRUST_PROXY docs`
- `ci: consolidate OCI image verification and publish into ci.yml`
- `docs: update P1-T15 report with PR39 round-2 fixes`
- `docs: add PR #39 review round 3 (GPT)`
- `docs: stop app before archive check and read full dump in restore`
- `docs: update P1-T15 report with PR39 round-3 fixes`
