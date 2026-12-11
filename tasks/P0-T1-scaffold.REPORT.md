# P0-T1 — Scaffold: implementation report

Branch: `p0/scaffold` (not pushed, not merged). Implementer: Claude Opus 5.5 (Claude Code).

## What was done

### pnpm monorepo
- Root: pnpm workspace (`packages/*`, `apps/*`), TypeScript strict ESM (`tsconfig.base.json`, also
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`), ESLint flat
  config (typescript-eslint type-checked rules, React hooks rules, eslint-config-prettier) + Prettier.
  Scripts: `pnpm dev | typecheck | lint | test | build | format`.
- Workspace packages are consumed from source in dev/typecheck/tests through a custom export
  condition (`@brinketask/source`) and from `dist/` otherwise, so `pnpm typecheck` / `pnpm test`
  do not need a prior build.
- `packages/core`: `version` constant + placeholder Zod schema `metaSchema` (shape of
  `/api/v1/meta`), Vitest test.
- `apps/server` (Hono 5 on `@hono/node-server`):
  - `GET /livez` → `200 {"status":"ok"}`; `GET /healthz` → `SELECT 1` with a 2 s timeout, `200` or
    `503 {"status":"error","checks":{"database":{"status":"error","error":"..."}}}`;
    `GET /api/v1/meta` → `{name, version}`; unknown `/api/*` → JSON 404 (never the SPA).
  - SPA served from `BRINKETASK_STATIC_DIR` with fallback to `index.html`.
  - Config only via env vars, validated with Zod at startup; every problem is listed and the
    process exits 1 (`brinketask: Invalid configuration: - DATABASE_URL: is required ...`).
    `DATABASE_URL_FILE` supported (setting both is an error). Variables: `HOST`, `PORT`,
    `DATABASE_URL(_FILE)`, `BRINKETASK_PUBLIC_URL`, `BRINKETASK_MIGRATE`, `BRINKETASK_STATIC_DIR`,
    `BRINKETASK_LOG_LEVEL`. The `_FILE` mechanism is a list (`SECRET_VARIABLES`) ready for the
    OIDC/VAPID secrets.
  - pino JSON logs to stdout (one line per request); graceful shutdown on SIGTERM/SIGINT (closes
    the HTTP server and the DB pool, 10 s hard timeout).
  - Drizzle ORM + `postgres` driver; `drizzle/0000_baseline.sql` (baseline, no tables);
    migrations run at startup on a single connection holding `pg_advisory_lock`
    (`BRINKETASK_MIGRATE=false` disables them).
  - Production build: bundled into one ESM file with rolldown (`dist/main.js`), so the runtime
    needs no `node_modules`.
  - Tests: config parsing (defaults, `_FILE`, errors), routes (livez, healthz 200/503, meta, API
    404, static files, SPA fallback), DB integration (concurrent migrations under the lock, ping,
    unreachable DB). The integration tests run when `BRINKETASK_TEST_DATABASE_URL` is set (the Nix
    quality check provides a throwaway Postgres) and are skipped otherwise.
- `apps/web`: React 19 + Vite 8 + Tailwind v4 + shadcn/ui (`components.json`, `cn` util, theme
  tokens with a blue primary, `Card` component). Placeholder page "BrinkeTask" that calls
  `/api/v1/meta` and shows the version. Light/dark follows `prefers-color-scheme` via a `.dark`
  class (ready for a manual override). i18n with i18next + `i18next-icu` (ICU MessageFormat), `en`
  catalog, typed keys; no hard-coded UI strings. Vite dev server proxies `/api` to `:8080`.
  Tests (jsdom): version shown from the API, error state.

### Nix flake (`flake.nix`, `nix/`)
- `nixpkgs` = `github:NixOS/nixpkgs/nixos-26.11`; systems list = `[ "x86_64-linux" ]`
  (add `aarch64-linux` there).
- `devShells.default`: Node.js 24.22.3, pnpm 12.9.0, PostgreSQL 18.7 (client + server), nixfmt.
- `packages.brinketask` (`nix/package.nix`): `fetchPnpmDeps` (fetcherVersion 5, pinned hash) +
  `pnpmConfigHook`, `pnpm build`, installs `lib/brinketask/{dist,drizzle,public}` and the wrapper
  `bin/brinketask` (runs on `nodejs-slim_24`, sets `NODE_ENV=production` and
  `BRINKETASK_STATIC_DIR` defaults). Closure ≈ 193 MiB (mostly Node + ICU).
- `packages.image` (`nix/image.nix`): `dockerTools.buildLayeredImage`, tag `brinketask:dev`,
  user `10001:10001` (fake NSS entry `brinketask`), `HOST=0.0.0.0`, `PORT=8080`, exposes 8080,
  entrypoint = the wrapper, CA certificates, `/tmp`, OCI labels. ≈ 68 MB compressed.
- `nixosModules.default` (`nix/module.nix`) → `services.brinketask`: `enable`, `package`, `host`
  (default `127.0.0.1`), `port`, `publicUrl`, `environmentFile`, `settings` (attrset → env vars,
  bools → `true`/`false`), `database.createLocally` (+ `database.name`/`database.user`), and
  `openFirewall` (default false). systemd service with `DynamicUser`, `After`/`Requires`
  `postgresql.target` when local (that target includes the ensureUsers/ensureDatabases setup),
  peer auth over `/run/postgresql`, and hardening: `ProtectSystem=strict`, `ProtectHome`,
  `PrivateTmp/Devices/Users`, `NoNewPrivileges`, empty capability set, `RestrictAddressFamilies`,
  `SystemCallFilter=@system-service ~@privileged ~@resources`, `ProtectKernel*`, `ProtectProc`,
  `UMask=0077`, etc. (`MemoryDenyWriteExecute` stays off because V8 needs it.) Assertions prevent
  `settings.DATABASE_URL` (it would leak into the store).
- `checks`:
  - `brinketask` (the package build);
  - `quality` (`nix/tests/quality.nix`): reuses the package's source and pnpm deps, starts a
    throwaway Postgres in the sandbox and runs `pnpm typecheck`, `pnpm lint`, `pnpm test`
    (including the DB integration tests) and `pnpm build`;
  - `nixos` (`nix/tests/nixos.nix`, `pkgs.testers.runNixOSTest`): module with
    `database.createLocally = true` behind nginx with a self-signed certificate generated at build
    time (trusted in the VM). Subtests: `/livez`, `/healthz`, `/api/v1/meta`, `/` and a client
    route over HTTPS through the proxy; baseline migration recorded; DynamicUser/NoNewPrivileges/
    ProtectSystem=strict in effect and port 8080 bound to 127.0.0.1 only; `/healthz` → 503 when
    the database refuses connections (while `/livez` stays 200) and back to 200; graceful restart
    (log shows "shutdown complete").
- `formatter`: `nixfmt-tree` (nixfmt RFC style); all Nix files formatted.

### Other deliverables
- `compose.yaml`: Postgres 18 + `brinketask:dev` (`pull_policy: never`), healthcheck-gated
  start, app published on `127.0.0.1:8080` only. `POSTGRES_PASSWORD` is required
  (`${POSTGRES_PASSWORD:?...}`), so no default password is committed.
- `.github/workflows/ci.yml`: on PRs and pushes to `main`: checkout, enable KVM (udev rule),
  `cachix/install-nix-action@v31` with `system-features = nixos-test benchmark big-parallel kvm`,
  `nix-community/cache-nix-action@v6` (Nix store cache keyed on `flake.lock`, `pnpm-lock.yaml`,
  `nix/**`), `nix flake check -L`, plus `nix build .#image`.
- `README.md`: layout, dev quick start (`nix develop`, `pnpm i`, local Postgres, `pnpm dev`),
  quality gates, build (`nix build .#brinketask`, `.#image`), configuration table, minimal NixOS
  example. `docs/deployment.md`: Docker/Podman (load, run, `_FILE` secrets, compose) and NixOS
  (full example with nginx, options table, external database, tests).

## Commands run and results (all on this host)

| Command | Result |
| --- | --- |
| `nix develop -c pnpm typecheck` | pass |
| `nix develop -c pnpm lint` | pass (ESLint clean, Prettier clean) |
| `nix develop -c pnpm test` | pass: core 2, server 15 (+3 DB tests skipped without a DB), web 2 |
| same with `BRINKETASK_TEST_DATABASE_URL` set to a local Postgres 18 | pass: server 18/18 |
| `nix develop -c pnpm build` | pass |
| `nix develop -c pnpm dev` | API answers through the Vite proxy on :5173; SPA served |
| `nix flake check -L` (final committed tree) | **all checks passed** (12 checks incl. quality and the nixosTest; VM script ≈ 18 s). See the host instability note below |
| `nix build .#brinketask` + `DATABASE_URL=… ./result/bin/brinketask` | `/livez` 200, `/healthz` 200, `/` 200 (SPA), `/api/v1/meta` 200; SIGTERM → exit 0 |
| `nix build .#image`; `podman load` + `podman run` | `/livez`, `/healthz`, `/` 200 (host network, local Postgres); `/livez` 200 via `-p 127.0.0.1:…:8080`; runs as UID 10001 |
| `sudo docker load` + `sudo docker run` | `/livez` 200 via published port; `/livez`, `/healthz`, `/` 200 with host network; `docker stop` is immediate (SIGTERM handled as PID 1) |
| `podman compose up -d` (podman-compose 1.3.0) | db healthy, app `/livez`, `/healthz`, `/` 200 on `127.0.0.1:8080` only |
| `docker-compose config` (Compose v5.8.1 from nixpkgs) | valid; `127.0.0.1:8080` binding |
| `docker-compose up -d` | containers start but the app cannot reach `db` (see limitations) |
| `git grep` for IPs / credentials | nothing committed besides placeholders (`example.com`, `brinketask.test`) |

## Known limitations / notes for the reviewer

1. **Host instability: Node.js segfaults on this machine.** Late in the session `tsc`, `eslint`
   and even a plain Node GC stress script with no project code (`node gc.js`) started to crash
   intermittently with SIGSEGV in a `V8Worker` thread (2/15 for the plain script, up to ~50% for
   `tsc`). It happens with Node 24.22.3 (nixpkgs) and the official Node 26.12.1 build, with
   `--jitless`, `--single-threaded-gc` and `--no-concurrent-marking`, and on any CPU pinned with
   `taskset`. Earlier in the session the same commands passed many times in a row (the quality
   check passed 4/4 with `--rebuild`). A non-Node integrity check (hashing 1.5 GB repeatedly) was
   deterministic. I did not change any host setting (e.g. transparent hugepages is `always` on this
   host). Effect: `nix flake check` failed once in the `quality` check with `tsc` exit 139, then
   passed on the next attempt with no changes. This needs a look at the host. It does not look like
   a repo problem, and CI on GitHub runners will show whether it reproduces elsewhere.
2. **Docker Compose on this host:** the `docker compose` plugin is not installed; I used
   `docker-compose` from nixpkgs. Containers on a Docker bridge network cannot reach each other
   here because the host's nftables `inet filter forward` chain has `policy drop`. A sibling
   container's `pg_isready -h db` also fails, so the compose file is not the cause. The compose
   file validates with `docker-compose config` and runs end to end with `podman compose`. The
   Docker image itself was verified directly (point above).
3. **podman-compose 1.3 quirk:** a service variable that references a host variable with the
   *same name* (`BRINKETASK_PUBLIC_URL: ${BRINKETASK_PUBLIC_URL:-}`) is not substituted when the
   host variable is unset. The compose file therefore reads the public URL from `PUBLIC_URL`
   (documented).
4. **Version choices:** pnpm **12.9.0** (`pnpm_12`, the nixpkgs 26.11 default; the brief asks for
   10+). There is no `packageManager` field, so pnpm does not try to self-download in the sandbox.
   TypeScript is pinned to **6.0.x** because typescript-eslint 8.75 does not support TS 7 yet.
   `@types/node` is pinned to 24 to match the runtime. The esbuild postinstall scripts (pulled in
   by drizzle-kit/tsx) are denied in `pnpm-workspace.yaml` (`allowBuilds`); the platform binaries
   come from optional dependencies, so nothing needs them.
5. **`/healthz` detail is public:** the 503 body includes the database error message (as the
   brief asks). Through a public reverse proxy this could reveal details such as a database
   hostname from a DNS error. Consider redacting it, or logging-only, once the endpoint is
   exposed publicly.
6. **CI not executed:** the workflow is written but was not run (nothing pushed).
   `DeterminateSystems/magic-nix-cache` is deprecated, so I used `nix-community/cache-nix-action`
   instead. The first run will be uncached and slower.
7. **pnpm deps hash:** any change to `pnpm-lock.yaml` requires updating `hash` in
   `nix/package.nix`. The procedure is in a comment there and in the README.
8. `BRINKETASK_PUBLIC_URL` is optional for now (nothing uses it yet). It should become required
   when OIDC lands. `BRINKETASK_TRUST_PROXY`, `BRINKETASK_SCHEDULER`, OIDC and VAPID variables
   are not parsed yet (out of scope).
9. The `aarch64-linux` system is not enabled or tested. The structure only needs it added to
   `systems` in `flake.nix` (the pnpm deps hash may differ per platform because of optional
   native packages).

## Fix round 1

Addresses the round-1 cross-reviews (`reviews/PR1-r1-*.md`), as arbitrated by Hermes. All items
are implemented; every command below was run on this host on the final tree.

### Item → change → evidence

| # | Item | Change (commit) | Test / command |
| --- | --- | --- | --- |
| 1 | `environmentFile` must never land in the Nix store | `types.nullOr types.externalPath` (present in the pinned nixos-26.11 lib; rejects path literals, store paths and relative paths). New `checks.module-eval` evaluates the module (`fix(nix): keep environmentFile out of the Nix store …`) | `checks.module-eval` passes: runtime string `"/run/secrets/x.env"` accepted and passed to systemd unchanged; path literal, store-path string and relative string rejected. With `types.path` temporarily restored, the check fails on the path-literal and store-path cases. |
| 2 | `/healthz` must not leak DB errors | Full error logged (`health check failed`); 503 body is `{"status":"error","checks":{"database":{"status":"error","error":"database_unreachable"\|"timeout"}}}` (`fix(server): return a stable error code …`) | Route test injects `password authentication failed for user "s3cret-role" at db.internal.test`: absent from the body, present in the log; timeout maps to `timeout`. VM test asserts the stable code and the journal entry. Docker run against an unreachable DB returns `database_unreachable` only. |
| 3 | Bounded readiness work | `createProbe` shares one in-flight query until it settles; timeouts raise `DatabaseTimeoutError`; `main.ts` uses `createDatabasePing(sql)` (`fix(server): keep at most one readiness query outstanding`) | `client.test.ts`: 5 sequential + 3 concurrent probes against a stalled query all time out while the query runs once; after it settles the next probe sends a fresh query; concurrent callers share one query; errors propagate and the next call retries. |
| 4 | No shell in the runtime closure | `makeBinaryWrapper` (`build(nix): use a compiled wrapper …`); `docs/deployment.md` lists the real image contents | `nix why-depends` and image layer listing below. |
| 5 | README dev quick start | Private `PGHOST` dir (0700), `listen_addresses=''`, commands via `PGDATA`/`PGHOST`, `HOST=127.0.0.1 pnpm dev`; `.pgsocket/` ignored (`docs(readme): …`) | Ran the exact sequence in a scratch dir: socket dir mode `700`, `SHOW listen_addresses` empty, no TCP listener; `pnpm dev` → API bound to `127.0.0.1:8080`, `/healthz` 200, `/api/v1/meta` 200 through Vite on :5173. |
| 6 | nixosTest `environmentFile`; doc wording | tmpfiles creates `/run/secrets/brinketask.env` (root:root 0400) with a marker variable; subtest checks owner/mode and that the variable is in `/proc/<MainPID>/environ`. Doc now says "when PostgreSQL refuses connections" (`test(nix): cover environmentFile …`, `docs(deployment): …`) | VM subtest "environmentFile is loaded into the service environment" passes. |
| 7 | Module guards / `database.user` description | Assertion rejects `HOST`, `PORT`, `BRINKETASK_PUBLIC_URL` in `settings`; `database.user` described as always the service user and, with `createLocally`, also the role | `checks.module-eval`: each of the three settings triggers the assertion; `settings.DATABASE_URL` still does. |
| 8 | `migrate.ts` unlock masking errors | Unlock in `finally` wrapped in try/catch, logs `failed to release the migration lock` (`fix(server): never let a failed migration unlock …`) | Integration tests (concurrent migrations) pass in the quality check. No dedicated test for a dropped connection during migration. |
| 9 | CI / checks | Cache key includes `flake.nix`; `cancel-in-progress` only for non-main refs; actions pinned to SHAs (`actions/checkout` v5.1.0, `cachix/install-nix-action` v31.11.5, `nix-community/cache-nix-action` v6.1.3, resolved with `git ls-remote`); new `checks.format` (`nixfmt --check` over all `.nix` files); quality check source now includes `compose.yaml` and `.github` (`test(nix): …`, `ci: …`) | `checks.format` passes; with a deliberately misformatted `nix/image.nix` it fails (`./nix/image.nix: not formatted`). Quality check Prettier output lists `compose.yaml` and `.github/workflows/ci.yml`. CI itself not run (nothing pushed). |
| 10 | `compose.yaml` hardening, URL-safe password | App: `read_only`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`; URL-safe (hex) password note in `compose.yaml` and `docs/deployment.md` (`feat(deploy): …`) | `podman compose up`: `/livez`, `/healthz`, `/` 200; `podman inspect` shows `ReadonlyRootfs=true`, all default caps dropped, `no-new-privileges`, tmpfs `/tmp`. |

### Item 4: shell removed from the closure

```
$ nix why-depends <brinketask before (157aa3b)> <bash-5.3p20>
/nix/store/…-brinketask-0.0.0
└───/nix/store/…-bash-5.3p20

$ nix why-depends <brinketask after> <bash-5.3p20>
'/nix/store/…-brinketask-0.0.0' does not depend on '/nix/store/…-bash-5.3p20'

$ nix path-info -r <brinketask after> | grep -- '-bash-'     # (no output)
$ head -c 4 result/bin/brinketask | od -c                    # 177 E L F (native launcher)
```

Image (`nix build .#image`): the store paths in its layers are `brinketask`, `nodejs-slim-24.22.3`,
its shared libraries (glibc, gcc-lib/libgcc, openssl, icu4c, zlib, zstd, brotli, libuv, c-ares,
nghttp2, llhttp, ada, simdjson, simdutf, sqlite, uvwasi, libidn2, libunistring, nbytes, merve,
hdrhistogram_c, gtest), `nss-cacert` and the fake NSS files (`passwd`, `group`,
`nsswitch.conf`). No `bash`/`sh` entry in any layer, and `podman exec <app> sh` fails with
"executable file `sh` not found". Package closure 201.8 MB → 199.9 MB.

### Verification on the final tree

| Command | Result |
| --- | --- |
| `nix flake check -L` | pass: `brinketask`, `format`, `module-eval`, `nixos` (all subtests incl. the new environmentFile one and the stable 503 code), `quality` (server 23/23 incl. 3 DB integration tests) |
| `nix develop -c pnpm typecheck && pnpm lint && pnpm test && pnpm build` | pass (core 2, server 20 + 3 DB tests skipped without a DB, web 2) |
| `nix build .#brinketask .#image` | pass |
| `podman load` + `podman compose up -d` (hardened compose) | `/livez`, `/healthz`, `/` 200 on `127.0.0.1:8080` |
| `sudo docker load` + `docker run -p 127.0.0.1:…:8080` | `/livez` 200 |
| `sudo docker run --network host` (unreachable DB, migrations off) | `/livez` 200; `/healthz` 503 `{"…","error":"database_unreachable"}` |

No Node/Nix segfaults occurred in this round. Docker Compose was not re-tested (host firewall,
see the earlier limitations; Podman Compose covers the compose file).

### Remaining notes
- The `/healthz` limitation in "Known limitations" item 5 above is resolved by item 2.
- `docker load` of the new image renamed a previously loaded `brinketask:dev` to an untagged
  image in the local Docker store; it was left in place.

## Fix round 2

Addresses the round-2 reviews (`reviews/PR1-r2-*.md`): Gemini approved with no findings; the
IMPORTANT finding from the GPT review was accepted by Hermes. Its MINOR CI concurrency note was
not part of the fix brief and is left unchanged.

### Item → change → evidence

| # | Item | Change (commit) | Test / command |
| --- | --- | --- | --- |
| 1 | Readiness probe retains one promise reaction per request during a DB stall | `createProbe` now creates the deadline-bound outcome once per query (one timer, one `then` on the query) and returns that same promise to every caller until the query settles; after the deadline callers get the cached `DatabaseTimeoutError` immediately. The cache is cleared on success and on failure, so the next probe sends one fresh query (`fix(server): cache the readiness probe's timeout outcome …`) | `client.test.ts`, new "after the deadline" tests with fake timers: after the timeout, 1000 further probes return the identical rejected promise with the same error, no timer is pending, and exactly one reaction is attached to the stalled query; after it settles, three concurrent probes share exactly one fresh query (one reaction on it). A second test shows the cache is also cleared when the stalled query fails. Both tests fail against the previous implementation. The existing sequential/concurrent stall test still passes. |
| 2 | Report | This section (`docs(tasks): P0-T1 fix round 2 report`) | — |

Note: a caller that arrives shortly before the shared deadline now times out at that deadline
rather than a full `timeoutMs` after its own arrival; the readiness answer is the same.

### Verification on the final tree

| Command | Result |
| --- | --- |
| `nix develop -c pnpm typecheck && pnpm lint && pnpm test` | pass (core 2, server 22 + 3 DB tests skipped without a DB, web 2) |
| `nix build .#checks.x86_64-linux.quality -L` | pass (core 2, server 25/25 incl. 3 DB integration tests, web 2) |

No Node/Nix segfaults occurred in this round.
