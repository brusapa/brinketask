# P0-T2 — Dev/test environment (Podman pod: Postgres + test Pocket ID + app)

Phase 0, task 2. Branch: `p0/test-env` (from `main` after P0-T1 is merged). Read first: `SPEC-MVP.md` §4, §6, §7, §9
(Phase 0 exit), `DECISIONS.md`, `PROCESS.md`, `docs/deployment.md`, `compose.yaml`, `nix/image.nix`.
Everything in English. Never commit secrets, internal IPs, hostnames, usernames or absolute home paths.

## Goal
A reproducible, one-command test environment on the dev/test host that Bruno reaches only through an SSH tunnel,
and that later tasks (OIDC login, e2e tests) use as their target. No OIDC code in the app in this task.

## Deliverables
1. **`dev/testenv/`** with scripts (POSIX bash, `set -euo pipefail`, shellcheck-clean):
   - `up.sh`: builds the app image via `nix build .#image` and `podman load`s it (or reuses `brinketask:dev`), then
     creates/starts a rootless **Podman pod** `brinketask-test` publishing ONLY `127.0.0.1:8080` (app) and
     `127.0.0.1:1411` (Pocket ID). Containers share the pod's localhost: Postgres (`postgres:18-alpine`, not published),
     Pocket ID (official image, pinned by version tag AND digest), BrinkeTask (`brinketask:dev`).
     Idempotent: running it twice must not fail or duplicate anything.
   - `down.sh` (stop + remove pod, keep volumes) and `reset.sh` (also delete volumes, with a confirmation flag `--yes`).
   - `status.sh`: pod/container state plus `curl` of `http://127.0.0.1:8080/livez`, `/healthz`, and Pocket ID's
     `/.well-known/openid-configuration`.
   - `seed.sh`: provisions in Pocket ID, idempotently and without manual UI clicks:
     - group `brinketask`;
     - user `alice` (member of `brinketask`) and user `bob` (NOT a member);
     - an OIDC client `brinketask-test` with redirect URI `http://localhost:8080/auth/callback`, PKCE enabled,
       and the `groups` claim available; writes the client id/secret to `dev/testenv/.state/` (git-ignored, mode 0600).
     - prints one-time login links for alice and bob so a human can register a passkey through the tunnel.
     Use Pocket ID's supported admin mechanism (admin REST API with an API key, or a documented env-provided key).
     Verify against the pinned version's real API (e.g. its OpenAPI/Swagger docs) and cite the endpoints used in the README.
   - Generated secrets (Postgres password, Pocket ID encryption key, API key, client secret) are created on first `up.sh`
     with `openssl rand` into `dev/testenv/.state/` (git-ignored). Nothing secret is committed.
2. **Configuration**: Pocket ID with `APP_URL=http://localhost:1411` (issuer `http://localhost:1411`), trust-proxy off,
   analytics/telemetry disabled if the version supports it. BrinkeTask with `BRINKETASK_PUBLIC_URL=http://localhost:8080`,
   `DATABASE_URL` to the pod-local Postgres, and the OIDC env vars from SPEC §6 populated from `.state/` (unused by the
   app yet, but present so P0-T3 only needs code).
3. **`dev/testenv/README.md`**: prerequisites, start/stop/reset, seed, the SSH tunnel command
   (`ssh -L 8080:127.0.0.1:8080 -L 1411:127.0.0.1:1411 <user>@<test-host>`, placeholders only), how to register a
   passkey for alice via the one-time link in Chrome/Firefox through the tunnel, and troubleshooting.
4. **Automated check** `dev/testenv/smoke.sh` (non-interactive): `reset.sh --yes && up.sh && seed.sh`, then asserts:
   app `/livez`=200 and `/healthz`=200; the OIDC discovery document's `issuer` == `http://localhost:1411`; the API lists
   exactly the users alice and bob, alice in group `brinketask`, bob not; the client exists with the expected redirect URI;
   `ss -ltn` shows the published ports bound to `127.0.0.1` only (no `0.0.0.0`/`[::]` listeners on 8080/1411);
   running `seed.sh` a second time changes nothing (same counts). Exit non-zero on any failure.

## Acceptance criteria (Hermes will verify each by running them)
- `dev/testenv/smoke.sh` passes twice in a row on the dev host (rootless Podman), log attached to the REPORT.
- No listener on a non-loopback address for 8080/1411; no nftables changes; no use of Docker.
- `git grep` finds no secrets, IPs, hostnames or absolute home paths; `.state/` is git-ignored.
- `nix flake check` still passes (CI green); shell scripts pass `shellcheck` (add shellcheck to the devShell).

## Out of scope
OIDC login code in the app (P0-T3), Playwright, Web Push, CI jobs for the test env (Pocket ID e2e will run locally).

## Notes for the implementer
- Host notes: rootless Podman works; Docker container-to-container networking is blocked by the host firewall, so
  do not use Docker here. The host has faulty RAM: if Node or a build segfaults (exit 139), retry once.
- Work only on branch `p0/test-env` in the worktree you were started in. Small Conventional Commits. Do NOT push or merge.
- When finished, write `tasks/P0-T2-test-env.REPORT.md`: what was done, commands run with their results (smoke log),
  Pocket ID version + API endpoints used, known limitations.
