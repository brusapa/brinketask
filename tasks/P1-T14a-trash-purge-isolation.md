# P1-T14a: Trash purge at 30 days, maintenance and two-user isolation audit

Phase 1b, task 14a (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/trash-purge-isolation` from `main`. Implementer Gemini 4 Neon.
**Critical** (data deletion, permissions) -> two reviewers: GPT and Claude. Folds in issues #8 and #12.
Target < ~800 changed lines excluding tests (split the isolation audit into its own PR if it grows).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.1/5.2 (trash 30 days), §8 (two-user isolation for every endpoint), `DATA-MODEL.md`
(soft delete, purge at 30 days, maintenance: expired sessions/OIDC states/action tokens, FK cascades and what must survive:
`task_completions` history, `notification_deliveries` FK history), `apps/server/src/auth/purge.ts` (existing maintenance
pattern), `apps/server/src/{tasks,org}/service.ts`, issues #8 and #12 (all items and comments).

## Deliverables
1. **Purge job**: hard-delete tasks, lists, folders and tags soft-deleted more than 30 days ago (civil-time independent:
   `deleted_at < now() - interval '30 days'` with the injected clock), with their dependent rows per the DATA-MODEL
   cascade rules; batched (bounded transaction size), idempotent, safe to run concurrently on two instances (advisory lock
   or `SKIP LOCKED`), logged with counts; runs from the existing maintenance loop at a fixed interval (configurable, sane
   default). Soft-deleted rows are retained for 30 days before purge (distinguished from task restoration via
   `POST /api/v1/tasks/:id/restore`, which intentionally keeps the existing 60-second undo window documented in
   `docs/api.md`: `200` within 60 s, `409 cannot_restore` after 60 s while still retained, and `404 not_found`
   after the 30-day purge).
2. **Two-user isolation audit**: a table-driven integration test that, for EVERY route registered in the app (enumerate
   them from the router so a new route without a case fails the test), checks user B cannot read, list, mutate, search,
   snooze, act on or infer user A's data (404 / empty, never 403-with-details, never counts). Fix any leak found.
3. **Issue #12**: optional `taskVersion` precondition on nested task mutations (checklist and reminder create/delete/
   reorder) -> 409 `version_conflict`; extract the shared `visibleTaskCondition(userId)` helper and use it in every copy
   (including `advanceOrCompleteTask`); a single `resolveExistingCreate`; fix the hanging-gate concurrency test.
4. **Issue #8**: redact credential-bearing assertion messages in `nix/tests/nixos-login.nix`; exclude the frozen
   `spikes/` from the root `pnpm lint`; correct the P0-T4 report label.
5. **Tests**: purge boundaries (29d23h vs 30d+), cascades and what survives, concurrency of two purgers, undo restore
   within 60 s vs retained `409 cannot_restore` before purge vs `404` after purge; the isolation table; issue #12 409 cases.
6. **`tasks/P1-T14a-purge-isolation.REPORT.md`**; list the issue #8/#12 items covered (Hermes closes the issues).

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
