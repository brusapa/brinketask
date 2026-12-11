# Review of PR #1 by GPT-6 Codex

The scaffold builds, the native package serves the SPA against PostgreSQL, and the same image passes liveness checks under Docker and Podman. I’m requesting changes because the NixOS module can copy a secret file into the world-readable Nix store. The development quick start and public readiness endpoint also need security fixes.

## BLOCKING

- **`nix/module.nix:70` — `environmentFile` accepts a Nix path literal.** I evaluated the module with a harmless marker file supplied as a path literal. The generated systemd unit referenced a copy in the Nix store. An operator can therefore expose every credential in the file while using the option as typed, despite its explicit secrecy guarantee. Require an absolute runtime-path string with no Nix store context, reject path literals and store paths, and add an evaluation test covering both an accepted runtime string and a rejected literal.

## IMPORTANT

- **`README.md:33` — The quick start grants passwordless database superuser access to other local processes.** `initdb --auth=trust` enables trust for both TCP and Unix sockets, and the next command puts the socket in a shared temporary directory. Loopback still permits connections from other local accounts. Use a private, owner-only socket directory, disable TCP for the throwaway cluster, and point the development commands at that socket. At `README.md:38`, also set `HOST` to loopback for `pnpm dev` so the documented quick start respects the test-host exposure rule in `SPEC-MVP.md`.
- **`apps/server/src/app.ts:48` — The public readiness response returns the database driver’s raw error message.** An authentication or connection failure can disclose the configured database role or internal network details through the reverse proxy. Keep the exception in the server log and return a stable error code alongside the database status. Add a route test that injects a distinctive error message and verifies it stays out of the 503 body.
- **`apps/server/src/db/client.ts:31` — A readiness timeout leaves the database query running or queued.** `Promise.race` bounds the HTTP response time only. If the database stops responding on established connections, repeated probes can occupy the pool and accumulate pending queries after callers have received 503. Bound outstanding readiness work, for example by sharing one in-flight ping until the underlying query settles, and test repeated probes against a stalled query.

## MINOR

- **`compose.yaml:35` — The Compose example interpolates the raw database password into a URI.** The documented hex generator works, but an existing password containing a slash, fragment delimiter, or percent escape can prevent startup. Accept a separately encoded application connection URL, or document and enforce a URI-safe password alphabet for this example.
- **`docs/deployment.md:37` — The image description says it contains no shell.** The packaged entrypoint is a Bash wrapper, and its interpreter is in the image closure. Correct the deployment guide to describe the actual runtime contents.

## Verification

- `git diff origin/main...HEAD`, `git diff --check origin/main...HEAD`, and `git log --format=%s origin/main..HEAD` confirmed a clean diff check and Conventional Commit subjects. I reviewed the task brief, source-of-truth documents, and implementation report. The branch contains no separate verdict file. Inspection and a credential-pattern scan found no committed live credentials or private infrastructure identifiers.
- `nix flake check -L --no-write-lock-file` passed using cached derivations. The VM test covers trusted HTTPS, migration application, database outage and recovery, service hardening, and graceful restart. The VM did not boot afresh during this review.
- In a scratch checkout under `nix develop`, `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` all passed with a real PostgreSQL database configured for integration tests. No Node segfault occurred.
- `nix build --no-link .#brinketask .#image` succeeded. The native package returned HTTP 200 for `/livez`, `/healthz`, and `/` against a fresh database. The compressed image was about 68 MiB. Both `docker load` and `podman load` succeeded, and `/livez` returned 200 under both engines after startup. The image declares a numeric non-root user and uses locked build inputs. I did not perform an independent byte-for-byte rebuild.
- Compose publishes only the application port on loopback and leaves PostgreSQL unpublished. I verified the CI triggers, KVM setup, cache, flake check, and image build by inspection. I did not run hosted CI or the full Compose stack. The implementation report records a successful Podman Compose run and an unresolved host bridge restriction for Docker Compose.

VERDICT: CHANGES_REQUESTED