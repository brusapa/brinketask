# P1-T13a: Notification report and delivery latency (backend)

Phase 1b, task 13a (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/notification-report-backend` from `main`. Implementer
Gemini 4 Neon. **Critical** (reminders) -> two reviewers: GPT and Claude. UI is T13b. Folds in issue #14.
Target < ~800 changed lines excluding tests.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.5, §5.6 and §9 (Phase 1b exit: report that separates scheduled / accepted by the provider /
discarded (expired) / clicked or actioned; 100% of due notifications delivered to the provider in < 60 s, OS/browser
failures counted separately), `DATA-MODEL.md` (`reminder_jobs`, `notification_deliveries`, action tokens),
`apps/server/src/scheduler/scheduler.ts`, `apps/server/src/push/*`, issue #14 (all items and comments).

## Deliverables
1. **Data needed for the report**, with a migration only if something is missing: per delivery the time it was due
   (job `fire_at`), first attempt and accepted timestamps, final status; per job whether it was clicked or actioned (which
   action) — record it where the action/click endpoint already runs (click = notification opened the app; add a
   lightweight authenticated `POST` from the SW/app if there is no signal yet, idempotent per job+device).
2. **`GET /api/v1/notifications/report?from=&to=`** (caller's data only; default last 14 days, max 90; civil days in the
   profile zone): counts of scheduled, accepted by provider, failed (provider 4xx/5xx after retries, separated from
   `gone`), expired/discarded (late > 1 h), cancelled, clicked, actioned (by action); latency due->accepted: p50, p95,
   max, and the share accepted within 60 s **excluding** OS/browser-side failures, as SPEC 9 requires; a small daily
   series. Strict Zod schema in core. Efficient queries (indexes, EXPLAIN in the report on >= 10,000 deliveries).
3. **Issue #14 items**: one action token per (job, subscription) instead of per attempt (keep sibling invalidation);
   job status `done` vs `expired` with a mixed delivery set follows the DATA-MODEL rule (decide, document, test); the
   listed extra test seams (cancel between candidate selection and processOneDelivery / preparation, stale non-sibling
   token after advance, lease reclaim mutation, lock-wait gate on `pg_blocking_pids` of the scheduler backend); document the
   snooze-chain tie-break in `docs/api.md`; NixOS module: systemd `LoadCredential` for the remaining `*_FILE` secrets
   (keep the nixosTest green).
4. **Tests**: report numbers on a seeded fixture with every status, the 60 s rule and the exclusion of OS/browser
   failures, two-user isolation, range validation, plus the issue #14 tests.
5. **`docs/api.md`** and **`tasks/P1-T13a-notification-report-backend.REPORT.md`**. Close the issue #14 items it covers
   (list them in the report; Hermes closes the issue).

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
