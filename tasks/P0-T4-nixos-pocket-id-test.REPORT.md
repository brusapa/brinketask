# P0-T4 — NixOS VM login test against nixpkgs `services.pocket-id` and PR #5 follow-ups: report

Branch `p0/nixos-pocket-id` (not pushed).

## What was built

| Deliverable | Where |
| --- | --- |
| 1. `checks.<system>.nixos-login` VM test against nixpkgs `services.pocket-id` (v2.19.3) + `services.brinketask` | `nix/tests/nixos-login.nix`, `flake.nix` |
| 2a. IPv6 zone stripping only after full `isIP(...) === 6` validation + malformed tests | `apps/server/src/http/client-ip.ts`, `apps/server/src/http/client-ip.test.ts` |
| 2b. Deterministic row-lock session activity bump race test | `apps/server/src/auth/auth.integration.test.ts` |
| 2c. Replace pre-rebase commit hashes with commit subjects in P0-T3 report | `tasks/P0-T3-oidc-login.REPORT.md` |
| 2d. Remove obsolete "device code flow off" from testenv README | `dev/testenv/README.md` |
| 3. Document the `nixos-login` check against nixpkgs `services.pocket-id` | `docs/deployment.md` |
| 4. Report | `tasks/P0-T4-nixos-pocket-id-test.REPORT.md` |

## Decisions taken

### `checks.<system>.nixos-login` (`nix/tests/nixos-login.nix`)

- **Single-node VM on loopback (`http://localhost:1411` and `http://localhost:8080`):**
  `apps/server/src/http/secure-url.ts` (`isSecureOrLoopback`) requires `https://` for any
  non-loopback host, enforced on both `BRINKETASK_OIDC_ISSUER` and every endpoint advertised in
  OIDC discovery (`authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, `jwks_uri`).
  Because TLS in the VM is out of scope for this task, a two-node setup over plain HTTP would be
  rejected by `isSecureOrLoopback`. Running PostgreSQL, `services.pocket-id` (`HOST = "127.0.0.1"`,
  `PORT = 1411`, `APP_URL = "http://localhost:1411"`) and `services.brinketask`
  (`publicUrl = "http://localhost:8080"`) in a single VM on loopback satisfies both
  `isSecureOrLoopback` and Pocket ID's fosite loopback callback rule
  (`ALLOW_INSECURE_CALLBACK_URLS = false`).
- **Module-only configuration and file-based secrets:**
  `services.brinketask` is configured exclusively through its NixOS module options
  (`publicUrl`, `database.createLocally = true`, non-secret `settings`, and
  `environmentFile = "/run/secrets/brinketask.env"`). `services.pocket-id` receives
  `ENCRYPTION_KEY` and `STATIC_API_KEY` through `services.pocket-id.credentials` pointing at
  root-owned `0400` files in `/run/secrets/` provisioned via `systemd.tmpfiles.settings`. Nothing
  secret is placed inline in either service's `settings`, and the in-VM helper script reads secrets
  directly from `/run/secrets/` rather than receiving them as process arguments.
- **Browserless OIDC flow verified against nixpkgs `pocket-id` v2.19.3 source:**
  The endpoints and cookies were verified directly in the nixpkgs `pocket-id` 2.19.3 source
  (`backend/internal/onetimeaccess/`, `backend/internal/oidc/module.go`,
  `authorization_handler.go`, `authorization_service.go`, `interaction_session_dto.go`,
  `backend/internal/utils/cookie/`):
  1. **Seeding** via Pocket ID's v2 API (`X-API-Key` header): `POST /api/user-groups`,
     `POST /api/users` (creating `alice` in `brinketask` and `bob` in no group),
     `POST /api/oidc/clients` (confidential client with PKCE, `isGroupRestricted: false`,
     `skipConsent: false`), `POST /api/oidc/clients/{id}/secrets` with our secret, and `DELETE` of
     any auto-generated secret whose prefix does not match (matching `dev/testenv/seed.sh`).
  2. **Pocket ID session** without passkeys: `POST /api/users/{id}/one-time-access-token`
     (`{"ttl": "16m"}`) -> `POST /api/one-time-access-token/{token}` (sets `access_token` cookie
     with `Secure; HttpOnly; SameSite=Lax; Path=/`).
  3. **Authorize + consent interaction**: `GET /auth/login` on BrinkeTask -> `302` to
     `http://localhost:1411/authorize?...` (asserts `code_challenge_method=S256`, `client_id`, and
     `__Host-brinketask-login` cookie attributes) -> `GET /authorize?...` returns `302` to
     `/interaction?interaction=<id>` -> `GET /api/oidc/interactions/<id>` (asserts
     `currentStep == "consent"`) -> `POST /api/oidc/interactions/<id>/complete`
     (`{"step": "consent"}`, `Origin: http://localhost:1411`) returns
     `{"redirectUrl": "/authorize?interaction=<id>"}` -> `GET /authorize?interaction=<id>` returns
     `303` to `http://localhost:8080/auth/callback?code=...&state=...`.
  4. **Callback**: `GET /auth/callback?...` with the same cookie jar (treating `http://localhost`
     as a secure context for `Secure` cookies, matching browsers).
- **CI resilience:**
  Uses `virtualisation.memorySize = 1536`, 60-second HTTP timeouts, and
  `machine.wait_until_succeeds(..., timeout=60)` for Pocket ID discovery and BrinkeTask `/healthz`,
  matching the CI pattern of `nix/tests/nixos.nix` (runs automatically under `nix flake check -L`
  in `.github/workflows/ci.yml`).
- **Separate check derivation:**
  Kept in `nix/tests/nixos-login.nix` and exposed as `checks.<system>.nixos-login` so
  `checks.<system>.nixos` remains fast and focused on the HTTPS reverse-proxy module contract.

### Issue #6 follow-ups

- **`apps/server/src/http/client-ip.ts`:**
  `normalizeAddress` now validates the complete input with `isIP(address)` before stripping a zone
  id (`%...`), strips only when `isIP(address) === 6`, and verifies `isIP(unzoned) === 6` after
  stripping. Both `192.0.2.1%bad:port` and `fe80::1%` now return `null` as remote addresses and
  terminate `X-Forwarded-For` traversal when encountered as forwarded hops.
- **Deterministic session race test (`apps/server/src/auth/auth.integration.test.ts`):**
  Replaced the `pg_sleep(0.3)` trigger and 100 ms `setTimeout` ordering with a separate transaction
  holding `SELECT ... FROM sessions WHERE id = $1 FOR UPDATE`. The test starts the first
  `resolveSession` call, waits via a recursive `pg_blocking_pids` query joined with
  `pg_stat_activity` and `pg_locks` (`NOT granted`) until 1 UPDATE is blocked, starts the second
  call, waits until 2 UPDATEs are blocked, releases the lock, and asserts exactly 1 write with the
  first request's timestamp.
- **Docs:**
  Replaced pre-rebase short hashes in the "Fix round 1" section of `tasks/P0-T3-oidc-login.REPORT.md`
  with commit subjects; removed the non-existent `device code flow off` setting from
  `dev/testenv/README.md`; added a paragraph describing `checks.<system>.nixos-login` and how to
  run it in `docs/deployment.md`.

## Commands run and results

### 1. Throwaway PostgreSQL: typecheck, `pnpm -r test`, 5x race test, lint & format

Ran against a fresh throwaway PostgreSQL (`initdb`, Unix socket only, from `nix develop`; did not
touch the shared Podman test pod):

```text
packages/core test:  Test Files  2 passed (2)
packages/core test:       Tests  16 passed (16)
apps/web test:  Test Files  2 passed (2)
apps/web test:       Tests  5 passed (5)
apps/server test:  Test Files  14 passed (14)
apps/server test:       Tests  199 passed (199)

=== race test run 1/5 ===
       ✓ writes activity once when two eligible requests race 152ms
 Test Files  1 passed (1)
      Tests  1 passed | 49 skipped (50)
=== race test run 2/5 ===
       ✓ writes activity once when two eligible requests race 87ms
 Test Files  1 passed (1)
      Tests  1 passed | 49 skipped (50)
=== race test run 3/5 ===
       ✓ writes activity once when two eligible requests race 99ms
 Test Files  1 passed (1)
      Tests  1 passed | 49 skipped (50)
=== race test run 4/5 ===
       ✓ writes activity once when two eligible requests race 173ms
 Test Files  1 passed (1)
      Tests  1 passed | 49 skipped (50)
=== race test run 5/5 ===
       ✓ writes activity once when two eligible requests race 87ms
 Test Files  1 passed (1)
      Tests  1 passed | 49 skipped (50)

All matched files use Prettier code style!
```

`pnpm typecheck`, ESLint on all modified TypeScript files, Prettier check, all 220 workspace tests,
and all 5 consecutive runs of the deterministic session race test passed.

### 2. Full `nix flake check -L`

```text
$ time nix flake check -L
...
brinketask-quality> packages/core test:  Test Files  2 passed (2)
brinketask-quality> packages/core test:       Tests  16 passed (16)
brinketask-quality> apps/web test:  Test Files  2 passed (2)
brinketask-quality> apps/web test:       Tests  5 passed (5)
brinketask-quality> apps/server test:  Test Files  14 passed (14)
brinketask-quality> apps/server test:       Tests  199 passed (199)
...
vm-test-run-brinketask> [20.40s] test script finished in 20.40s
all checks passed!

real    1m43.199s
```

All checks passed (`brinketask`, `quality`, `nixos`, `nixos-login`, `format`, `shellcheck`,
`module-eval`).

### 3. `nix build --no-link .#checks.x86_64-linux.nixos-login -L --rebuild` (twice in a row)

```text
=== nixos-login rebuild run 1/2 ===
vm-test-run-brinketask-nixos-login> [17.85s] subtest: Pocket ID discovery and BrinkeTask health are ready
vm-test-run-brinketask-nixos-login> [17.92s] (finished: subtest: Pocket ID discovery and BrinkeTask health are ready, in 0.07 seconds)
vm-test-run-brinketask-nixos-login> [17.92s] subtest: seed group, users and confidential OIDC client via Pocket ID v2 API
vm-test-run-brinketask-nixos-login> [18.22s] (finished: subtest: seed group, users and confidential OIDC client via Pocket ID v2 API, in 0.30 seconds)
vm-test-run-brinketask-nixos-login> [18.22s] subtest: alice logs in through Pocket ID and receives a valid __Host- session
vm-test-run-brinketask-nixos-login> alice login ok: /api/v1/me=200 {"id": "01a264c2-1ad0-726f-95a9-1750475b3460", "displayName": "Alice Test", "email": "alice@example.com", "timeZone": "Europe/Madrid", "locale": "en"}
vm-test-run-brinketask-nixos-login> [19.03s] (finished: subtest: alice logs in through Pocket ID and receives a valid __Host- session, in 0.82 seconds)
vm-test-run-brinketask-nixos-login> [19.03s] subtest: bob (not in brinketask group) gets 403 and creates no user
vm-test-run-brinketask-nixos-login> bob denied ok: callback=403 /api/v1/me=401
vm-test-run-brinketask-nixos-login> [19.68s] (finished: subtest: bob (not in brinketask group) gets 403 and creates no user, in 0.65 seconds)
vm-test-run-brinketask-nixos-login> [19.68s] subtest: alice logs out and her session row is deleted
vm-test-run-brinketask-nixos-login> alice logout ok: POST /auth/logout=204 /api/v1/me=401
vm-test-run-brinketask-nixos-login> [19.87s] (finished: subtest: alice logs out and her session row is deleted, in 0.19 seconds)
vm-test-run-brinketask-nixos-login> [19.87s] subtest: client secret and API key never appear in either service journal
vm-test-run-brinketask-nixos-login> journals ok: 0 secret occurrences in brinketask.service and pocket-id.service
vm-test-run-brinketask-nixos-login> [19.97s] (finished: subtest: client secret and API key never appear in either service journal, in 0.10 seconds)
vm-test-run-brinketask-nixos-login> [20.01s] test script finished in 20.00s
real    0m25.471s

=== nixos-login rebuild run 2/2 ===
vm-test-run-brinketask-nixos-login> [20.09s] subtest: Pocket ID discovery and BrinkeTask health are ready
vm-test-run-brinketask-nixos-login> [20.18s] (finished: subtest: Pocket ID discovery and BrinkeTask health are ready, in 0.09 seconds)
vm-test-run-brinketask-nixos-login> [20.18s] subtest: seed group, users and confidential OIDC client via Pocket ID v2 API
vm-test-run-brinketask-nixos-login> [20.64s] (finished: subtest: seed group, users and confidential OIDC client via Pocket ID v2 API, in 0.46 seconds)
vm-test-run-brinketask-nixos-login> [20.64s] subtest: alice logs in through Pocket ID and receives a valid __Host- session
vm-test-run-brinketask-nixos-login> alice login ok: /api/v1/me=200 {"id": "01a264c2-77bc-7219-8bce-1a902a524f5a", "displayName": "Alice Test", "email": "alice@example.com", "timeZone": "Europe/Madrid", "locale": "en"}
vm-test-run-brinketask-nixos-login> [21.42s] (finished: subtest: alice logs in through Pocket ID and receives a valid __Host- session, in 0.78 seconds)
vm-test-run-brinketask-nixos-login> [21.42s] subtest: bob (not in brinketask group) gets 403 and creates no user
vm-test-run-brinketask-nixos-login> bob denied ok: callback=403 /api/v1/me=401
vm-test-run-brinketask-nixos-login> [21.94s] (finished: subtest: bob (not in brinketask group) gets 403 and creates no user, in 0.53 seconds)
vm-test-run-brinketask-nixos-login> [21.94s] subtest: alice logs out and her session row is deleted
vm-test-run-brinketask-nixos-login> alice logout ok: POST /auth/logout=204 /api/v1/me=401
vm-test-run-brinketask-nixos-login> [22.11s] (finished: subtest: alice logs out and her session row is deleted, in 0.17 seconds)
vm-test-run-brinketask-nixos-login> [22.11s] subtest: client secret and API key never appear in either service journal
vm-test-run-brinketask-nixos-login> journals ok: 0 secret occurrences in brinketask.service and pocket-id.service
vm-test-run-brinketask-nixos-login> [22.23s] (finished: subtest: client secret and API key never appear in either service journal, in 0.12 seconds)
vm-test-run-brinketask-nixos-login> [22.30s] test script finished in 22.29s
real    0m23.524s
```

Wall-clock time of `checks.x86_64-linux.nixos-login`: **23.5 s – 25.5 s** (test script inside VM: **20.0 s – 22.3 s** with KVM).

### 4. Hygiene checks

- `git diff --check origin/main...HEAD`: clean.
- Home-path grep: none.
- Auth-bypass grep: none.
- IPv4 literals added on this branch: `127.0.0.1` (loopback) and RFC 5737 documentation addresses
  (`192.0.2.1`, `203.0.113.7`) in unit tests only.

## Commits

```text
fix(server): validate full IPv6 address before stripping zone ids
test(server): make the session activity bump race test deterministic with a row lock
docs: fix PR #5 report commit references and remove obsolete testenv client field
test(nix): add nixos-login VM check against nixpkgs services.pocket-id
docs(deployment): document the nixos-login VM check against services.pocket-id
docs(tasks): add the P0-T4 report
```
