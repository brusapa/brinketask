# P0-T1 — Monorepo, Nix flake, OCI image, NixOS module, CI

Phase 0, task 1. Branch: `p0/scaffold`. Read first: `SPEC-MVP.md` (§3, §6, §8, §9 Phase 0), `DECISIONS.md`, `PROCESS.md`.
Everything in English. Never commit secrets, internal IPs or hostnames.

## Goal
A minimal but production-shaped skeleton that later tasks build on. No domain features yet.

## Deliverables
1. **pnpm monorepo** (pnpm 10+ workspace, Node 24 LTS from nixpkgs 26.11, TypeScript strict, ESM):
   - `packages/core`: empty domain package exporting a `version` constant and a placeholder Zod schema; Vitest set up with one test.
   - `apps/server`: Hono on Node (`@hono/node-server`). Routes: `GET /livez` (200 `{status:"ok"}`), `GET /healthz` (checks a Postgres connection with `SELECT 1`; 200 or 503 with JSON detail), `GET /api/v1/meta` (name + version). Serves the built SPA from a configurable static dir with SPA fallback to `index.html`. Config only via env vars (see SPEC §6) parsed and validated with Zod at startup (fail fast with a clear message); support `*_FILE` variants for secrets. Structured JSON logs to stdout (pino). Graceful shutdown on SIGTERM. Listens on `HOST`/`PORT` (defaults `0.0.0.0`/`8080`). Drizzle ORM + `postgres` driver wired, with a migrations folder and a first empty/baseline migration, run automatically at startup under a Postgres advisory lock (disable with `BRINKETASK_MIGRATE=false`).
   - `apps/web`: React + Vite + TypeScript + Tailwind v4 + shadcn/ui initialised; a single placeholder page "BrinkeTask" that calls `/api/v1/meta` and shows the version; light/dark following `prefers-color-scheme`. i18n scaffold (e.g. `i18next` or FormatJS with ICU messages) with an `en` catalog; no hard-coded UI strings.
   - Root scripts: `pnpm typecheck`, `pnpm lint` (ESLint flat config + Prettier check), `pnpm test`, `pnpm build`.
2. **Nix flake** (`flake.nix`, input `nixpkgs` = `github:NixOS/nixpkgs/nixos-26.11`, system `x86_64-linux`; structure so `aarch64-linux` can be added):
   - `devShells.default`: node, pnpm, postgresql (client + server for tests), docker-compose-free tooling.
   - `packages.brinketask`: builds the monorepo with `pnpm.fetchDeps`/`pnpmConfigHook` (pinned hash), outputs a runnable server with the built web assets; wrapper `bin/brinketask`.
   - `packages.image`: OCI image via `dockerTools.buildLayeredImage` (or `streamLayeredImage`), non-root user, `PORT=8080`, exposes 8080, entrypoint the server. Must run identically under Docker and Podman.
   - `nixosModules.default` → `services.brinketask`: options `enable`, `package`, `host`, `port`, `publicUrl`, `environmentFile` (secrets), `settings` (attrset → env vars), `database.createLocally` (provisions local Postgres DB + user via peer auth / unix socket), `openFirewall` (default false). systemd service with a dedicated `DynamicUser` or system user, hardening (`ProtectSystem=strict`, `NoNewPrivileges`, etc.), `After=postgresql.service` when local.
   - `checks`: `nixosTest` (`pkgs.testers.runNixOSTest`) with the module enabled + `database.createLocally`, plus an nginx reverse proxy with a self-signed TLS cert in front; asserts `/livez` and `/healthz` return 200 through the proxy over HTTPS. Also checks for typecheck/lint/test (can be a single derivation running the root scripts).
   - `formatter` (nixfmt-rfc-style).
3. **`compose.yaml`** example (works with `docker compose` and `podman compose`): Postgres + BrinkeTask image (loaded from the Nix-built image, tag `brinketask:dev`), app published on `127.0.0.1:8080` only.
4. **GitHub Actions** `.github/workflows/ci.yml`: on PR and push to main: install Nix (DeterminateSystems/nix-installer-action or cachix/install-nix-action), enable KVM on the runner, `nix flake check -L`. Use the magic-nix-cache or similar to speed up.
5. Docs: update `README.md` with dev quick start (`nix develop`, `pnpm i`, `pnpm dev`), build (`nix build .#brinketask`, `.#image`) and a minimal NixOS module example. Add `docs/deployment.md` with Docker/Podman and NixOS instructions.

## Acceptance criteria (Hermes will verify each)
- `nix flake check -L` passes locally (includes the nixosTest through HTTPS proxy).
- `nix build .#brinketask` then running it with `DATABASE_URL` pointing to a local Postgres serves `/livez`=200, `/healthz`=200, the SPA at `/`.
- `nix build .#image` → loads and runs with **both** `docker` and `podman`; `/livez` returns 200 in both.
- `pnpm typecheck && pnpm lint && pnpm test && pnpm build` pass in `nix develop`.
- No secrets, no internal hostnames/IPs, everything in English. Conventional Commits.

## Out of scope
OIDC, domain tables, Web Push, recurrence (separate tasks/spikes).

## Notes for the implementer
- You may run commands, install npm deps and use the network. Docker requires `sudo docker` on this host; Podman is rootless.
- Work only on branch `p0/scaffold` in the worktree you were started in. Commit in small logical commits (author is preconfigured). Do NOT push and do NOT merge; Hermes does that.
- When finished, write `tasks/P0-T1-scaffold.REPORT.md`: what was done, commands run with results, known limitations.
