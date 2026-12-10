# P0-S1 — Spike: recurrence library

Phase 0, spike 1. Branch: `p0/spike-recurrence`. Read first: `SPEC-MVP.md` §5.3–5.5 and `DATA-MODEL.md` (tasks, task_completions).
Everything in English.

## Question to answer
Which library (and which approach) should `packages/core` use to compute TickTick-style recurrence with RFC 5545 RRULEs on top of the Temporal API? Candidates: `rrule-temporal`, `rrule` (jkbrzt), and a small hand-written engine on Temporal (with `temporal-polyfill` or `@js-temporal/polyfill` if Node 24 lacks native Temporal — check).

## Work
In `spikes/recurrence/` (standalone pnpm package, Vitest, TypeScript strict), implement a minimal `nextOccurrence(task, completion)` per SPEC §5.4 using the best candidate, and a table-driven test suite covering at least:
- Daily / weekly (specific weekdays) / monthly by day N and "Nth weekday" including "last" / yearly, with interval.
- Day 31 rule: 31 Jan → 28 Feb (29 in leap years) → 31 Mar, **no drift** (computed from the rule, not from the previous occurrence).
- `repeat_from=due` with overdue occurrences: jumps to the first strictly future occurrence (all-day: date > today; timed: instant > now); skipped positions consume COUNT.
- `repeat_from=completion`: next occurrence from the civil completion date, keeping the original wall-clock time.
- `COUNT` (positions consumed) and `UNTIL` (inclusive civil date, `YYYYMMDD` without `Z`); completing the last occurrence ends the series.
- Floating time (no zone, interpreted in the user's current zone) vs pinned zone (IANA).
- DST in `Europe/Madrid`: nonexistent 02:30 on the spring-forward day → 03:30 (`disambiguation: 'compatible'`); ambiguous time on the fall-back day → first instant. Also an `America/New_York` case.
- Reminder `fire_at` = resolved occurrence instant minus `offset_minutes`; "N days before at HH:MM" for all-day tasks.
Use a fixed clock in tests.

## Deliverable
`spikes/recurrence/VERDICT.md`: candidates evaluated (with versions, licenses, maintenance status, bundle size, Temporal support in Node 24 and in browsers), which cases each passed/failed, the recommendation, and the API shape proposed for `packages/core`. All tests in the spike must pass with the recommended option.

## Notes for the implementer
- You may use the network and install packages, only inside `spikes/recurrence/`.
- Work only on branch `p0/spike-recurrence` in your worktree. Commit (author preconfigured); do NOT push or merge.
- When finished, also write `tasks/P0-S1-recurrence-spike.REPORT.md` (what was done, commands and results).
