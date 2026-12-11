# D-T1: Agent context docs (AGENTS.md + docs/CONVENTIONS.md)

Docs-only task. No code changes. Implementer: Gemini. Reviewer: GPT (single, non-critical).

## Goal
Give every future implementer/reviewer agent a short architecture map and a rule list distilled from past review findings, so
the same defects stop recurring.

## Deliverables
1. `AGENTS.md` (repo root, <= 150 lines): purpose of the project; map of packages/apps (`packages/core`, `apps/server`,
   `apps/web`, `nix/`, `deploy/` or whatever actually exists: inspect the tree, do not invent paths); where migrations, schemas,
   scheduler, tasks service, auth live; how to run typecheck/lint/tests (including DB integration tests and the nix
   `quality` check), how to start the test environment; commit/PR conventions (Conventional Commits, English only, small PRs,
   one task per branch); hard rules (no secrets, no internal IPs/hostnames/absolute paths in the repo, no `file://` links, OIDC
   only auth); pointer to DECISIONS.md, SPEC-MVP.md, DATA-MODEL.md, PROCESS.md, docs/CONVENTIONS.md.
2. `docs/CONVENTIONS.md`: read every file under `reviews/` and turn RECURRING findings (same class in >= 2 reviews, or any
   BLOCKING/IMPORTANT finding) into short imperative rules, each with a one-line reason and, where useful, a file reference
   to a good example in the code. Group by: concurrency and lock ordering (job before delivery, SKIP LOCKED, snapshots),
   retries/idempotency (client-supplied IDs, fingerprints, replay semantics), transactions, authorization (404 for foreign
   resources), input validation, time zones/DST/clock handling (fixed clocks in tests), secrets (never in argv/logs), outbound
   HTTP policy, shell scripts error handling, Nix/NixOS modules (credentials via LoadCredential), tests (exact counts, negative
   controls, deterministic concurrency tests without sleeps), docs/report hygiene. No more than ~250 lines; merge duplicates.
3. Add a "Self-review against docs/CONVENTIONS.md before finishing" checklist section at the end of CONVENTIONS.md.
4. `tasks/D-T1-agent-context.REPORT.md`: what was read, rule count, anything you could not verify.

## Acceptance
- Every path mentioned exists (verify with `ls`/`git ls-files`).
- Every command mentioned was run successfully or is marked as unverified.
- `git grep -nE '10\.80\.|[/]home[/]|file:[/][/][/]'` returns nothing new; no usernames, emails or hostnames.
- Commit in small Conventional Commits (`docs: ...`).
