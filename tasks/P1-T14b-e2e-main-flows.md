# P1-T14b: Playwright E2E of the main flows (fixed clock) and section 8 gap audit

Phase 1b, task 14b, the last Phase 1b task. Branch `p1/e2e-main-flows` from `main` (after every other Phase 1b task).
Implementer Gemini 4 Neon. Non-critical test-only work -> single reviewer GPT; any product fix it uncovers goes in a
separate small PR with the normal review rules.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5 (all), §8, §9 (Phase 1b exit), `dev/testenv/README.md` (`e2e.sh`, Playwright browsers from
nixpkgs, test Pocket ID users), the existing E2E specs.

## Deliverables
1. **E2E specs with a fixed clock** (Playwright clock API; server clock injected via the existing test hook, document it)
   against the test environment with real OIDC login: organization (folder/list/tag CRUD, move, drag), task detail
   (subtasks, checklist, priorities, dates, recurrence editor, reminders), smart lists across midnight, search, quick add
   with chips, trash + restore + undo, preferences + zone notice, notification settings + test notification, Completed
   view, keyboard shortcuts (`N`/`Q`, `/`, `Esc`, arrows), user without the group -> 403.
2. **Section 8 gap audit**: a table in the report mapping every SPEC §5 and §8 criterion to the test(s) that cover it;
   add the missing tests; list anything not testable automatically (for Bruno's manual check).
3. Runtime: the suite runs via `dev/testenv/e2e.sh` in < 10 minutes, no flakiness over 3 consecutive runs (paste the
   three results).
4. **`tasks/P1-T14b-e2e-main-flows.REPORT.md`**.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
