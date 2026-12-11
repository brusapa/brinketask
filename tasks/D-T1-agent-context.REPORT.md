# Task D-T1 Report: Agent Context Docs (`AGENTS.md` + `docs/CONVENTIONS.md`)

Docs-only task on branch `docs/agent-context`. No application, schema, or Nix code was modified.

## Deliverables

- `AGENTS.md` (104 lines; limit <= 150 lines): project purpose, source-of-truth pointers, verified repository layout and subsystem map, commands for typecheck/lint/unit/DB-integration/Nix checks and test environment, git/PR/review workflow, and hard rules.
- `docs/CONVENTIONS.md` (104 lines; limit <= ~250 lines): 54 imperative rules grouped into 12 categories distilled from all 58 files under `reviews/`, plus an 8-item pre-finish self-review checklist.
- `tasks/D-T1-agent-context.REPORT.md`: this report.

## Documents and files read

- **Task brief & source of truth:** `tasks/D-T1-agent-context.md`, `DECISIONS.md`, `SPEC-MVP.md`, `DATA-MODEL.md`, `PROCESS.md`.
- **Repo config, docs & Nix definitions:** `README.md`, `package.json`, `flake.nix`, `.github/workflows/ci.yml`, `.prettierrc.json`, `.prettierignore`, `apps/server/package.json`, `apps/web/package.json`, `packages/core/package.json`, `nix/package.nix`, `nix/module.nix`, `nix/tests/quality.nix`, `nix/tests/format.nix`, `nix/tests/shellcheck.nix`, `dev/testenv/README.md`, `docs/api.md`, and `git ls-files`.
- **Code examples verified before citing:** `apps/server/src/app.ts`, `apps/server/src/auth/routes.ts`, `apps/server/src/auth/oidc.ts`, `apps/server/src/auth/redirect.ts`, `apps/server/src/auth/auth.integration.test.ts`, `apps/server/src/db/client.ts`, `apps/server/src/db/errors.ts`, `apps/server/src/http/origin.ts`, `apps/server/src/http/client-ip.ts`, `apps/server/src/push/action-tokens.ts`, `apps/server/src/push/outbound-policy.ts`, `apps/server/src/push/web-push-provider.ts`, `apps/server/src/scheduler/scheduler.ts`, `apps/server/src/tasks/clock.ts`, `apps/server/src/tasks/reminder-jobs.ts`, `apps/server/src/tasks/service.ts`, `packages/core/src/task-schemas.ts`, `packages/core/src/time-zone.ts`, `dev/testenv/lib.sh`, `dev/testenv/seed.sh`.
- **All 58 files under `reviews/` (3,542 lines total):**
  - Spec & MVP spec cross-reviews (4 files): `2026-12-10-spec-gemini-4-neon.md`, `2026-12-10-spec-gpt-6.2-astra.md`, `2026-12-10-spec-mvp-gemini-4-neon.md`, `2026-12-10-spec-mvp-gpt-6.2-astra.md`.
  - PR #1 scaffold (5 files): `PR1-r1..r2` (Gemini + GPT) and `PR1-r3-gpt-6.2-astra.md`.
  - PR #2 recurrence spike (10 files): `PR2-r1..r5` (Claude + GPT).
  - PR #3 Web Push spike (4 files): `PR3-r1..r2` (Claude + Gemini).
  - PR #4 Podman testenv (3 files): `PR4-r1..r3` (GPT).
  - PR #5 OIDC login (4 files): `PR5-r1..r2` (Gemini + GPT).
  - PR #7 NixOS Pocket ID VM test (4 files): `PR7-r1..r2` (Claude + GPT).
  - PR #9 core recurrence & time zones (8 files): `PR9-r1..r4` (Claude + GPT).
  - PR #11 task API & migration 0002 (10 files): `PR11-r1..r5` (Claude + GPT).
  - PR #13 scheduler, Web Push & snooze (6 files): `PR13-r1..r3` (Claude + GPT).

## Rule count in `docs/CONVENTIONS.md`

Total: **54 imperative rules** across 12 sections + **8 self-review checklist items**.

| Section | Rules |
| --- | ---: |
| 1. Concurrency and lock ordering | 7 |
| 2. Retries and idempotency | 5 |
| 3. Transactions and state consistency | 5 |
| 4. Authorization and authentication | 5 |
| 5. Input validation and API contracts | 5 |
| 6. Time zones, DST, and clock handling | 5 |
| 7. Secrets, logging, and error hygiene | 5 |
| 8. Outbound HTTP and SSRF policy | 3 |
| 9. Shell scripts error handling | 4 |
| 10. Nix and NixOS modules | 3 |
| 11. Tests | 4 |
| 12. Docs and report hygiene | 3 |
| **Total rules** | **54** |
| Pre-finish self-review checklist items | 8 |

## Verification

| Check / command | Result |
| --- | --- |
| Line counts (`wc -l AGENTS.md docs/CONVENTIONS.md`) | `AGENTS.md`: 104 lines (<= 150); `docs/CONVENTIONS.md`: 104 lines (<= ~250). |
| Path existence check against filesystem & `git ls-files` | All 45 paths + 44 subsystem files in `AGENTS.md` and all 79 paths in `docs/CONVENTIONS.md` exist (`missing=[]`). |
| `nix develop -c bash -c 'pnpm typecheck && pnpm lint && pnpm build'` | Passed (exit 0; ESLint + Prettier clean, core/server/web built). |
| `nix develop -c pnpm test` | Passed (exit 0; core 422/422, web 6/6, server 239 passed / 104 DB integration skipped without DB URL). |
| Throwaway private-socket PostgreSQL + `BRINKETASK_TEST_DATABASE_URL` + `pnpm --filter @brinketask/server test` | Passed (exit 0; 20/20 files, 343/343 server tests including all 104 PostgreSQL integration tests). |
| `nix develop -c pnpm --filter @brinketask/server exec drizzle-kit check` | Passed (exit 0; `Everything's fine`). |
| `nix develop -c pnpm --filter @brinketask/server db:generate` | Passed (exit 0; clean no-op: `No schema changes, nothing to migrate`). |
| `nix build --no-link .#checks.x86_64-linux.quality -L` | Passed (exit 0). |
| `nix build --no-link .#checks.x86_64-linux.format .#checks.x86_64-linux.shellcheck .#checks.x86_64-linux.module-eval -L` | Passed (exit 0). |
| `nix build --no-link .#checks.x86_64-linux.shellcheck` | Passed (exit 0). |
| `nix fmt -- --fail-on-change` | Passed (exit 0; 10 files checked, 0 changed). |
| `nix flake check --no-write-lock-file -L` | Passed (exit 0; all seven `x86_64-linux` flake check attributes: `brinketask`, `quality`, `nixos`, `nixos-login`, `format`, `shellcheck`, `module-eval`). |
| Hygiene grep (task brief's regex for internal IPs, absolute home paths, and `file:` URLs) + `git diff --check` | Clean: zero new matches across `AGENTS.md`, `docs/CONVENTIONS.md`, and this report; no trailing whitespace, usernames, personal emails, or hostnames. |

## What could not be verified

- **Rootless Podman test environment scripts (`dev/testenv/up.sh`, `seed.sh`, `status.sh`, `e2e.sh`, `down.sh`, `reset.sh --yes`, `smoke.sh`):** not executed in this docs-only task to avoid creating or mutating a shared Podman pod and volumes; explicitly marked as unverified in `AGENTS.md`. Their flags and behavior were cross-checked statically against `dev/testenv/README.md` and `dev/testenv/*.sh`.
- **`pnpm --filter @brinketask/server db:generate` on a modified schema:** verified as a clean no-op against the current schema; migration file emission on an edited schema was not exercised in this docs-only task.
