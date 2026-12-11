# P1-T4b: Recurrence editor, reminders editor, in-app snooze, complete-subtasks prompt

Phase 1, task 4b of the Phase 1a vertical slice (T4a = shell merged before this; T4c = service worker + push
subscription + notification actions, NOT part of this task). Branch `p1/web-recurrence-reminders` from `main`.
Web-only: the server and `packages/core` are NOT modified (document API gaps in the report instead). Implementer
GPT-6.2 Astra; reviewers Claude + Gemini (recurrence/reminder UX is user-facing, the logic stays server-side/core).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.2-5.5,
`DECISIONS.md`, `docs/api.md` (tasks PATCH/complete/skip, reminders, snooze), `docs/domain/recurrence.md`,
`packages/core/src/{rrule,recurrence,reminders,dates,task-schemas}.ts`, existing `apps/web/src/*` (Detail, TaskList,
Notices, api/tasks.ts, shadcn primitives). Write everything in English. No secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **Date editing in the detail panel**: date kind none / all-day / with time (date + time input); the time zone defaults
   to floating (omit `timeZone`) with an optional pinned zone chosen from the IANA region list that core exposes. Changing
   the kind to `none` warns that reminders will be removed; switching between all-day and with-time requires redefining
   the reminders in the same PATCH (API returns `400 incompatible_reminder_kind` otherwise: map it to a clear message).
2. **Recurrence editor** (task with a date; subtasks cannot recur, hide it for them): presets Daily, Weekdays, Weekly
   (day picker), Monthly (day N or Nth/last weekday), Yearly, Custom (interval + frequency + weekdays), end: never /
   until a civil date / after N occurrences, and `repeatFrom` due vs completion (completion only offered for plain
   intervals per DECISIONS.md). Build the RRULE string ONLY through `@brinketask/core` helpers (never hand-assemble RFC
   5545 in the web code); show a human-readable ICU summary and the next 3 occurrences using core's recurrence functions
   (Temporal, never `Date`). Editing the rule restarts the series: show that note before saving. Validation errors from
   `assertHasOccurrence` / 400 codes map to messages.
3. **Reminders editor** (max 5): for with-time tasks "at time" / N minutes|hours|days before; for all-day "on the day at
   HH:MM" / N days before at HH:MM (default 06:00). Add/remove/edit saved through the task PATCH `reminders` full
   replacement (client-generated UUIDv7 ids for new reminders) with `version`; handle `version_conflict` like T4a;
   `too_many_reminders` message; disable add at 5.
4. **Skip occurrence** action for recurring tasks (`POST /tasks/:id/skip`) with an Undo notice if the API supports it
   (check `docs/api.md`; otherwise no undo and say so in the report).
5. **Complete subtasks prompt**: completing a NON-recurring task with open subtasks asks "Complete subtasks too?"
   (Yes / No / Cancel) and sends `completeSubtasks` accordingly; recurring tasks never prompt and NEVER send
   `completeSubtasks` (server returns 400). Focus management: the prompt is a modal dialog (shadcn Dialog), focus returns
   to the checkbox on cancel.
6. **In-app snooze**: for a task whose reminder has fired, offer Snooze 10 min / 1 h / Tomorrow calling
   `POST /tasks/:id/reminders/:reminderId/snooze`; handle `already_handled`, `409 not_fired` and `409 stale_occurrence`
   with distinct, non-alarming messages. First check whether the API exposes what the UI needs to know a reminder has
   fired (job status/`jobId`); if there is no way, implement the control gated on the reminder's computed fire time
   (core `computeReminderFireAt`), and record the API gap in the report.
7. **Accessibility/i18n** (the recurring review findings from T4a): every control labelled, focus moves sensibly on
   dialogs/popovers, errors announced in the persistent alert region, targets >= 24 px, all strings in `en.json` with ICU
   plurals, no hard-coded strings, dates formatted through Intl/Temporal with the user locale.
8. **Tests** (vitest + Testing Library, mocked `fetch`, fixed clocks): exact request counts and bodies for: each preset
   produces the expected rrule (table), end conditions, repeatFrom, reminders add/remove/limit-5, kind-switch requires
   reminders, complete prompt Yes/No/Cancel bodies, recurring complete sends no `completeSubtasks`, skip, snooze
   presets and each error branch, `version_conflict` on every new mutation. Real build + typecheck + lint pass.
9. **Browser check** with a mocked API or the test env: screenshots of the recurrence editor and reminders editor
   (desktop light, mobile) under `design/shots/impl/` (synthetic data only).
10. **Report** `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md`: built, commands + results, API gaps, deviations, and a
    "self-review against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, lint, `pnpm --filter @brinketask/web test` and build pass; CI runs `nix flake check` (you may run
`nix build .#checks.x86_64-linux.quality`; Node exit 139 is hardware noise, retry once; if the lockfile changes update
`pnpmDeps` in `nix/package.nix`). Diff focused (< ~1500 changed lines excluding tests, lockfile, screenshots). Small
Conventional Commits. Do not push or merge.
