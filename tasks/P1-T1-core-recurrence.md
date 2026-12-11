# P1-T1: Recurrence, date and reminder engine in `packages/core`

This is Phase 1, task 1. Work on branch `p1/core-recurrence` (from `main`). The area is critical (recurrence +
reminders), so two cross-family reviewers are required.

## Phase 1a plan (context: how the vertical slice is split)
The Phase 1a vertical slice (SPEC-MVP.md §9) is delivered as small PRs, in this order:
1. **P1-T1 (this task):** pure domain engine in `packages/core` — RRULE parsing/expansion, next occurrence,
   effective zone / DST resolution, reminder `fire_at`, all-day/date-time classification helpers. No DB, no HTTP.
2. P1-T2: domain schema migration (folders, lists, tags, tasks, checklist, task_completions, reminders,
   reminder_jobs) + task/reminder REST API (create, edit with `version`, complete, skip, undo, delete) with
   reminder jobs created/cancelled in the same transaction, using this engine.
3. P1-T3: durable scheduler (claim with `FOR UPDATE SKIP LOCKED`, restart safety, expiry > 1 h), push
   subscriptions, Web Push delivery + retries, action tokens, snooze from the notification.
4. P1-T4: web UI slice (Inbox, task detail with recurrence + reminders, push permission) — implemented separately.
Do not start P1-T2..T4 work here.

## Read first
`SPEC-MVP.md` §3, §5.2–5.5 and §8; `DATA-MODEL.md` (`tasks`, `task_completions`, `reminders`, `reminder_jobs`);
`DECISIONS.md` (all of "Recurrence engine (P0-S1 review)" — these decisions are approved by Bruno and binding);
`PROCESS.md`; `spikes/recurrence/VERDICT.md`, `spikes/recurrence/src/*.ts` and `spikes/recurrence/test/*.ts`;
`packages/core/src/*` (existing `normalizeRegionTimeZone`); `flake.nix` and `nix/package.nix` (the production package
runs **Node 24**, so the Temporal polyfill fallback is required on the server).

Write everything in English. Never commit secrets, internal IPs, hostnames, usernames or absolute home paths.

## Goal
Promote the hand-written Temporal-based recurrence engine from the frozen spike into production code in
`packages/core`, with the binding semantics from DECISIONS.md, so P1-T2/T3 can compute occurrences and reminder
instants without inventing behavior. The spike directory stays untouched (frozen, reference only).

## Deliverables
1. **Modules in `packages/core/src/`** (split as you see fit, e.g. `temporal.ts`, `rrule.ts`, `recurrence.ts`,
   `reminders.ts`, `dates.ts`), exported from `packages/core/src/index.ts`. Port, do not reinvent: start from the spike's
   `rrule.ts` and `recurrence.ts` and keep their tested semantics. Clean up anything spike-only (evaluation harness,
   candidate comparisons, `rrule`/`rrule-temporal` dependencies). Required behavior:
   - RRULE subset per SPEC §5.4: DAILY/WEEKLY(BYDAY)/MONTHLY(BYMONTHDAY, BYDAY with ordinals incl. `-1`)/YEARLY,
     `INTERVAL`, `COUNT` (counts scheduled positions from `series_start`; completed, skipped and omitted overdue
     occurrences all consume), inclusive civil `UNTIL=YYYYMMDD` (reject `Z`/time forms), RFC 7529
     `RSCALE=GREGORIAN;SKIP=BACKWARD|OMIT` exactly as decided, strict vs stored parse modes, horizon bounds,
     `assertHasOccurrence`, `formatRRule`, editor presets (`buildEditorRRule`: Daily, Weekdays, Weekly, Monthly,
     Yearly, Custom; monthly/yearly presets always store `RSCALE=GREGORIAN;SKIP=BACKWARD`).
   - `nextOccurrence` for `repeat_from=due` (jump to the first strictly future occurrence: all-day → date > today
     in the profile zone; timed → instant > now; consumed positions counted) and `repeat_from=completion`
     (plain-interval allowlist; civil day of completion in the **profile** zone; original wall-clock time kept;
     Temporal `constrain` arithmetic). Ending the series returns an `ended` result with `reason`; completing/skipping
     a stored rule never throws because of strict-only limits.
   - Effective zone (floating → profile zone, pinned → task zone) and wall-clock resolution with
     `disambiguation: 'compatible'` (gap → shifted forward, ambiguous → first instant), and `due_at` computation for
     pinned tasks.
   - `computeReminderFireAt` for the four MVP reminder types, with the approved "N days before" civil-day rule
     for timed tasks and the user's default all-day time (06:00) when `at_time` is null. Reject reminder definitions
     incompatible with the task's `date_kind` with a typed error (the API will map it to 400).
   - Pure helpers needed by P1-T2/T3 and the smart lists: `isOverdue(task, now, profileZone)`, the civil day of a
     task in the profile zone (pinned tasks converted first), and "tomorrow at the same wall-clock time" for snooze
     (all-day tasks → the user's default reminder time), all with an explicit `now`/clock argument (no hidden
     `Temporal.Now` inside the domain functions).
   - **Time zones:** implement the DECISIONS.md follow-up in `normalizeRegionTimeZone` (or the shared validator):
     resolve IANA links to their primary id where the runtime allows it, map UTC aliases (`Etc/UTC`, `GMT`, `UCT`,
     `Universal`, `Etc/GMT0`, `Zulu`) to `UTC`, keep rejecting fixed offsets and `Etc/GMT±N`. Have ONE validator used by
     both recurrence and the existing `/api/v1/me` code; update DECISIONS.md "Regional IANA time zones" in place to
     describe the final behavior (keep "Approved by Bruno" for the parts he approved; mark the link resolution as
     "implemented in P1-T1").
   - Zod schemas for the inputs that the API will accept (date kind + civil date/time + optional zone, rrule string +
     repeat_from, reminder definition) living in core, with error messages as stable codes (no English UI strings).
2. **Temporal loading:** `packages/core` must not import a polyfill and must not touch `Temporal` at module top
   level. Add the guarded `temporal-polyfill/global` bootstrap (pinned exact version, MIT) for the server entry point
   (`apps/server/src/main.ts`, before anything uses Temporal) and for the core and server vitest setups. Typecheck must
   work with the TS `ESNext.Temporal` lib (or equivalent) without `@types` hacks.
3. **Tests in `packages/core`** (vitest, fixed clock, table-driven): port the spike's 206 tests (dropping only the
   ones about rejected candidates) and add at least:
   - weekly with 2 reminders: complete → next week, both reminders' `fire_at` for the next occurrence (the Phase 1a
     scenario);
   - Europe/Madrid spring-forward 02:30 → 03:30 and fall-back 02:30 ambiguous → first instant, for both occurrences
     and reminders; a floating task re-resolved after the profile zone changes;
   - day 31 with and without `SKIP=BACKWARD`; COUNT consumed by skipped/overdue positions; inclusive UNTIL;
   - time zone normalization cases (links, UTC aliases, fixed offsets rejected).
   Run the core test suite on Node 26 (native Temporal) and Node 24 (polyfill) and report both counts.
4. **Docs:** a short `docs/domain/recurrence.md` (or a section in an existing doc) describing the public API and
   the semantics, linking to DECISIONS.md instead of copying it.
5. **`tasks/P1-T1-core-recurrence.REPORT.md`:** what you built, deviations from the spike and why, decisions you took
   (flag them clearly for review), commands run with output tails, test counts on Node 24 and 26, and the core bundle
   size impact (minified + gzipped, measured the same way as the spike).

## Acceptance criteria (measurable)
- `pnpm -r typecheck`, `pnpm -r test` and `pnpm -r build` pass; `eslint` + `prettier --check` pass on the changed
  packages (root lint failing only on the frozen `spikes/` is a known issue, #8 — fix it if trivial by ignoring
  `spikes/` in the root lint config, otherwise leave it).
- Core tests pass on Node 26 and on Node 24 (`nix shell nixpkgs#nodejs_24 -c pnpm --filter @brinketask/core test`
  or equivalent), with identical counts.
- `nix build .#brinketask` and `nix flake check` pass (the production package runs Node 24 and must start: the
  existing `nixos` check answering HTTP proves the bootstrap works).
- No `Date` used for calendar logic in `packages/core` (`git grep -n "new Date\|Date\\.now" packages/core/src` only
  hits tests or comments, justified in the report).
- `git diff --check origin/main...HEAD` is clean; greps for secrets, IPs, home paths clean.
- Do not use the shared Podman test pod (`dev/testenv/up.sh`).

## Out of scope
Database schema, API endpoints, scheduler, push, UI, smart-list queries, quick-add parser.
