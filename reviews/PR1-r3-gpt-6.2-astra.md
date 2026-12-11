# Review round 3 of PR #1 by GPT-6 Codex

The readiness fix resolves the remaining IMPORTANT finding. During a database stall, every probe shares one query and one deadline. After the deadline, callers immediately receive the cached timeout. The tests verify recovery after both late success and late failure. I found no new BLOCKING, IMPORTANT, or MINOR issues in `df3e5fb..b546292`.

## Round-two findings and fix brief

| Finding or brief item | Status | Evidence |
|---|---|---|
| IMPORTANT — retained promise reactions during a database stall; brief item 1 | Resolved | `apps/server/src/db/client.ts:55` creates one deadline-bound promise per query. Both settlement handlers clear the timer and cached state. `apps/server/src/db/client.test.ts:46` verifies that 1,000 post-timeout calls return the identical rejected promise, leave zero timers, and attach only one reaction to the stalled query. After settlement, three concurrent probes issue exactly one fresh query. A separate test covers late rejection. |
| MINOR — CI comment promises every main push completes | Open, outside the accepted fix brief | `.github/workflows/ci.yml:12` still groups main runs by ref. A newer push can replace a pending run. Give main runs a group keyed by `github.run_id` to fulfill the comment, or narrow the comment to the guarantee that a running main check can finish. |
| Brief item 2 — implementation report and verification evidence | Resolved | `tasks/P0-T1-scaffold.REPORT.md:218` maps the fix to its tests, explains the shared deadline, and distinguishes the local test run from the PostgreSQL-backed quality check. The implementation and report are separate Conventional Commits. |

The other round-two review approved with no additional findings.

## Round-one findings and fix brief

Overlapping findings from the two reviews share a row.

| Item | Status | Evidence |
|---|---|---|
| 1. Secret file copied into the Nix store | Resolved | `nix/module.nix:79` requires `types.externalPath`. The module evaluation checks that a runtime string reaches systemd unchanged and rejects a path literal, an interpolated store path, and a relative string. |
| 2. Public readiness errors disclose driver details | Resolved | `apps/server/src/app.ts:51` logs the exception and returns a stable error code. Route tests verify that distinctive driver details appear only in the log. |
| 3. Unbounded readiness work | Resolved | The probe now bounds both outstanding SQL and retained reactions. The round-two regression tests above cover both resources. |
| 4. Shell dependency and inaccurate image description | Resolved | `nix/package.nix:48` uses `makeBinaryWrapper`. The deployment guide describes the compiled launcher, and the implementation report records closure and image-layer inspection. |
| 5. Development database and API exposure | Resolved | `README.md:36` makes the socket directory owner-only. The quick start disables database TCP listening, directs clients to the private socket, and binds the API to loopback. |
| 6. Environment-file VM coverage and outage wording | Resolved | `nix/tests/nixos.nix:103` checks ownership, mode `0400`, and the marker in the service process environment. The deployment guide describes PostgreSQL refusing connections. |
| 7. Reserved settings and service identity | Resolved | `nix/module.nix:152` rejects overrides of the dedicated host, port, and public URL options. Module evaluation covers all three. The option description explains the service identity in both database modes. |
| 8. Unlock failure masking a migration error | Resolved | `apps/server/src/db/migrate.ts:32` catches and logs the unlock failure, preserving the original migration exception. |
| 9. CI cache, cancellation, formatting, fileset, and action pins | Resolved as requested | The cache key includes `flake.nix`, running main jobs are protected from cancellation, and actions use full commit pins. The flake checks Nix formatting. The quality fileset includes Compose and workflow files. The separate pending-run caveat remains open above. |
| 10. Compose hardening and password guidance | Resolved as briefed | `compose.yaml:44` configures a read-only root filesystem, a writable temporary mount, dropped capabilities, and `no-new-privileges`. Compose and the deployment guide document the URI-safe password requirement and give a hex generator. |
| Round-one report evidence | Resolved | `tasks/P0-T1-scaffold.REPORT.md` records the changes, verification commands, image inspection, and runtime limitations. |

## Verification

- Reviewed the commit log and full diff from the last round-two review commit through `b546292`. The changes are confined to the readiness probe, its tests, and the report. `git diff --check origin/main...HEAD` passed. The checkout remained clean.
- In a scratch copy under `nix develop`, `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm build` passed. The local suite passed 26 tests and skipped the three requiring PostgreSQL.
- `nix flake check --no-write-lock-file -L` passed, including module evaluation and the NixOS VM check. A forced rebuild of `checks.x86_64-linux.quality` also passed with PostgreSQL enabled, covering all 29 tests and the production build.
- `nix build --no-link .#brinketask .#image` passed. This round did not rerun hosted CI or load the image into Docker or Podman.

VERDICT: APPROVE