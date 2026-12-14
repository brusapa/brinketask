# P1-T9a: Profile and preferences backend (time zone change recomputes reminders)

Phase 1b, task 9a (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/preferences-backend` from `main`. Implementer Gemini 4 Neon.
**Critical** (reminders, time zones) -> two reviewers: GPT and Claude. Web UI is NOT part of this task (T9b).
Target < ~800 changed lines excluding tests.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.3 (zones, preferences, DST rule), §5.5 (reminders, all-day default time), `DATA-MODEL.md`
(`users` preference columns — they already exist in `apps/server/src/db/schema.ts`; `reminder_jobs`: pending jobs of
floating tasks are recomputed when `users.time_zone` changes, partial index `(user_id) WHERE status='pending'`),
`docs/api.md`, `docs/domain/recurrence.md`, `apps/server/src/tasks/{service,reminder-jobs}.ts`,
`apps/server/src/scheduler/scheduler.ts`, `packages/core/src/{me,time-zone,time-zone-schema,reminders}.ts`.

## Deliverables
1. **`GET /api/v1/me`** returns the profile with preferences: `timeZone`, `weekStart` (1..7, ISO), `dateFormat` (only the
   values the web supports; define a closed enum in core, default `dd/MM/yyyy`), `timeFormat24h`,
   `defaultAlldayReminderTime` (`HH:MM`), `theme` (system|light|dark), `locale` (only `en` accepted in the MVP).
   **`PATCH /api/v1/me`**: partial update with strict Zod (core schemas shared with the web), optimistic concurrency
   (`version` or `updated_at` precondition -> 409 `version_conflict`; add the column via migration if needed), stable
   error codes, 400 on unknown fields / invalid IANA zone (reuse `time-zone-schema.ts`, canonicalise links).
2. **Time zone change** (same transaction as the profile update, row lock on the user): recompute `fire_at` of every
   PENDING job of the user's **floating** tasks (date+time without pinned zone) and of **all-day** tasks (their reminders
   are wall-clock times in the profile zone); pinned tasks are untouched. Rules: DST via `disambiguation: 'compatible'`;
   jobs that would land in the past after the change follow the existing late-delivery rule (< 1 h late -> send, older ->
   `expired` and logged), never silently dropped; `dispatching` jobs are not touched (document the race and how it is
   resolved, e.g. lease check); snooze chains keep their relative offset (document). Bounded work: one set-based update or
   batched updates, no per-row round trips for thousands of jobs; test with >= 2,000 pending jobs.
3. **Default all-day reminder time change**: only affects reminders created afterwards (document); existing reminders keep
   their stored time. Week start / date format / 24h are display-only on the server except where views already depend on
   them (Next 7 Days is "today..today+6", not week-based — keep it).
4. **Tests** (integration, real Postgres, fixed clock): zone change Madrid -> New York and back recomputes floating and
   all-day pending jobs exactly, leaves pinned and non-pending jobs untouched; DST gap/overlap on the new zone; job
   becoming late (< 1 h -> due, > 1 h -> expired); concurrent PATCH (409) and concurrent scheduler claim (no duplicate send,
   no lost job); two-user isolation (user A's change never touches B's jobs); validation errors; 401 unauthenticated.
5. **`docs/api.md`** entries and **`tasks/P1-T9a-preferences-backend.REPORT.md`** (decisions, verification, results).

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update the
pnpm deps hash if the lockfile changes) all pass. English only; no secrets, IPs, hostnames, usernames or absolute paths.
Small Conventional Commits; do not push or merge.
