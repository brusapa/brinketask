# P0-T4: NixOS VM login test against nixpkgs `services.pocket-id`, plus the PR #5 follow-ups

This is Phase 0, task 4. Work on branch `p0/nixos-pocket-id` (from `main`). The area is critical (NixOS + auth), so
two cross-family reviewers are required.

Read these first: `SPEC-MVP.md` §4 and §9, `DECISIONS.md` (the Pocket ID version policy and login decisions),
`PROCESS.md`, `docs/deployment.md`, `nix/module.nix`, `nix/tests/nixos.nix`, `flake.nix`, `dev/testenv/seed.sh`
(Pocket ID v2 API usage), `dev/testenv/e2e/login.spec.ts`, `tasks/P0-T3-oidc-login.md` and its REPORT, and GitHub issue #6
(its content is reproduced below).

Write everything in English. Never commit secrets, internal IPs, hostnames, usernames or absolute home paths.

## Goal
A NixOS VM test exercises real login against the exact Pocket ID package and module that production uses. That means
`services.pocket-id` from the flake's pinned nixpkgs (nixos-26.11; `pocket-id` 2.19.3, per DECISIONS.md), together with
`services.brinketask` from this flake. Bruno asked for this so the production IdP package is tested, not only the
container image.

## Deliverables
1. **New flake check** `checks.<system>.nixos-login`, in its own file `nix/tests/nixos-login.nix`, so the existing
   `nixos` check stays fast.
   - It runs a single VM, or two nodes if that is simpler, with PostgreSQL, `services.pocket-id`, and
     `services.brinketask`. BrinkeTask is configured only through the module's options, with secrets through files
     (`environmentFile` / `*_FILE`). Nothing may be put inline in `settings`; the module asserts this.
   - Pocket ID runs as HTTP on loopback or the test network. Use an issuer URL that the app's `isSecureOrLoopback`
     rule accepts. If that rule makes a two-node setup impossible without TLS, stay single-node on loopback and
     document why.
   - Seeding happens inside the test script through Pocket ID's v2 API, authenticated by a static API key from a test
     secret file. It creates group `brinketask`, user `alice` in that group, user `bob` in no group, and the OIDC client
     with the app's callback URL. Reuse the logic of `dev/testenv/seed.sh` where you can, but don't make the VM test
     depend on Podman.
   - **The login flow must use no browser.** Drive the OIDC authorization-code flow with curl (or a small Python
     script with a cookie jar) in this order:
     1. Get a Pocket ID session for the user. A one-time access token issued through the admin API and exchanged at
        Pocket ID's endpoint is acceptable.
     2. Call `GET /auth/login` on the app.
     3. Follow it to Pocket ID's authorize step, including whatever JSON or authorize API the v2 frontend calls.
     4. Return to `/auth/callback` with the same cookie jar.
     Verify Pocket ID's v2.19.3 endpoints in its source (the nixpkgs `src`) instead of guessing.
   - **Assertions:**
     - alice ends logged in. `GET /api/v1/me` returns 200 with her identity, and the session cookie has the `__Host-`
       name and the Secure, HttpOnly and SameSite=Lax attributes.
     - Exactly 1 row exists in `users` and 1 Inbox in `lists`.
     - bob gets 403 at the callback, and `users` still has exactly 1 row.
     - `POST /auth/logout` (with a correct Origin) deletes the session row, and `/api/v1/me` then returns 401.
     - The client secret and the API key never appear in either service's journal.
   - The check must pass in GitHub Actions CI (nested KVM may be missing there; follow what `nixos.nix` already does).
     Report its wall-clock time.
2. **Issue #6 follow-ups** (minor findings from the PR #5 round-2 reviews):
   - `apps/server/src/http/client-ip.ts`: strip an IPv6 zone only when the complete input validates as IPv6
     (`isIP(...) === 6` after stripping, and the part before `%` must be IPv6). Add tests for an IPv4 address followed by
     `%bad:port` and for an IPv6 address followed by a bare `%`. Both must be rejected.
   - Session race integration test: make it deterministic. Hold a row lock in a separate transaction, start both
     requests, wait until both updates are blocked (check `pg_locks` / `pg_stat_activity`), release the lock, and assert
     exactly one write. Do not use sleeps for ordering.
   - `tasks/P0-T3-oidc-login.REPORT.md`: replace the pre-rebase commit hashes in the "Fix round 1" section with commit
     subjects.
   - `dev/testenv/README.md`: remove "device code flow off", because that field does not exist in v2.19.3.
3. **Docs:** a short paragraph in `docs/deployment.md` (or the testing docs) saying that the IdP integration is tested
   against nixpkgs `services.pocket-id`, and how to run the check.
4. **`tasks/P0-T4-nixos-pocket-id-test.REPORT.md`:** what you built, the decisions you took, the commands run and the
   tails of their output, and the time the new check takes.

## Acceptance criteria (measurable)
- `nix flake check` passes locally. `nix build .#checks.x86_64-linux.nixos-login -L --rebuild` passes twice in a row.
- In that check's log, all of these assertions pass: alice gets 200 on `/api/v1/me`; the users count is 1 after bob's
  403; logout returns 401; there are 0 secret occurrences in the journals.
- `pnpm -r test` passes against a throwaway PostgreSQL, including the new client-ip tests and the deterministic race
  test. Run the race test 5 times in a row, and all 5 must pass.
- `git diff --check origin/main...HEAD` is clean, and the greps for secrets, IPs, home paths and auth bypasses are
  clean.
- Do not use the shared Podman test pod (`dev/testenv/up.sh`), because another job may be using it.

## Out of scope
TLS in the VM, a browser in the VM, and any change to app auth behavior beyond the issue #6 items.
