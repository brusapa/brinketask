# P1-T15: First release, published OCI image and deployment guide

Phase 1b, task 15 — the FINAL Phase 1b task, after T14b. Branch `p1/release-deployment` from `main`. Implementer Gemini
4 Neon (infra/Nix). **Critical** (NixOS module, secrets, CI permissions) -> two reviewers: GPT and Claude.
Goal: Bruno can deploy BrinkeTask on his own NixOS 26.11 server (native module) or with Docker/Podman behind his reverse
proxy (TLS terminated there) with Pocket ID, and start the two-week daily-use period that closes Phase 1b.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it), `SPEC-MVP.md` §4, §6 and §9, `DECISIONS.md`,
`docs/deployment.md` (extend it, do not duplicate), `nix/{package,module,image}.nix`, `flake.nix`, `nix/tests/`,
`.github/workflows/`, `dev/testenv/` (the test pod is a reference for the container setup).

## Deliverables
1. **Published OCI image** on `ghcr.io/brusapa/brinketask` from GitHub Actions, built with Nix (`nix/image.nix`), on
   version tags `v*` (tags `vX.Y.Z` and `latest`) and optionally `main` (`edge`). Least-privilege workflow permissions
   (`packages: write` only in that job), pinned actions by commit SHA, OCI labels (source, revision, version, licenses
   if decided — otherwise omit the license label), multi-arch only if trivial (amd64 is required). Document how to
   verify the image digest. Do NOT push anything from the dev host; the workflow does it.
2. **Versioning and release notes**: version `0.1.0` for the end of Phase 1b; `CHANGELOG.md` (Keep a Changelog) with the
   Phase 0/1a/1b features; the app reports its version in `/livez` or `/api/v1/meta` (reuse `packages/core/src/version.ts`).
   The tag itself is created by Hermes after Bruno's go-ahead, not by this PR.
3. **`docs/deployment.md`** — a complete, tested guide:
   - **NixOS (native)**: adding the flake input, `services.brinketask` example with `database.createLocally`, secrets via
     `*_FILE` / systemd `LoadCredential` (compatible with sops-nix/agenix, show one example without real values),
     `BRINKETASK_TRUST_PROXY`, firewall (listen on localhost or a private interface), upgrading and rolling back.
   - **Docker / Podman**: `compose.yaml` (app + Postgres 18, healthchecks, named volumes, secrets as files, no secrets in
     the compose file), `podman` quadlet or `podman kube` example; upgrades with migrations.
   - **Reverse proxy**: required headers (`X-Forwarded-Proto/Host/For`), WebSocket not needed (state it if true),
     `BRINKETASK_PUBLIC_URL` must be the HTTPS URL; examples for Caddy and nginx (minimal).
   - **Pocket ID**: create the OIDC client (redirect URI, PKCE), the allowed group, required claims/scopes.
   - **Web Push**: generating VAPID keys (`npx web-push` is NOT allowed as a dependency; provide a tiny Node/OpenSSL
     command), the `mailto:` subject, why HTTPS is mandatory for push on a real domain.
   - **Operations**: backups (`pg_dump` example and what must be backed up: database + VAPID keys + secrets; losing the
     VAPID keys invalidates every push subscription), health endpoints for monitoring, logs, the notification report as
     the Phase 1b exit metric.
   - A **first-run checklist** that Bruno can follow top to bottom.
4. **Verification**: a `nixosTest` (extend the existing one if possible) that deploys with the module exactly as the
   guide shows (createLocally, secrets via files) and answers `/healthz`; a CI job or local script that starts the
   published-image recipe from `compose.yaml` with Docker AND Podman and checks `/healthz` (reuse the Phase 0 smoke
   approach). Paste the results in the report.
5. **`tasks/P1-T15-release-and-deployment.REPORT.md`**.

## Acceptance
`nix flake check` passes (including the new/extended nixosTest), `pnpm typecheck/lint/test/build` pass, the workflow passes
`actionlint` (or equivalent) and runs successfully on the PR in a dry-run mode that builds but does not push. English only;
no secrets, IPs, hostnames, usernames, real domains (use `tasks.example.com`) or absolute paths. Do not push or merge.
