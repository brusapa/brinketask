# P1-T22b: Visual fidelity pass — task detail panel

Branch `p1/visual-detail` from `main` (after T22a). Implementer GPT-6.2 Astra. Reviewers: Gemini (code) + Claude (visual
comparison with the prototype). Same context as T22a.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md`, `PROCESS.md` (spec coverage table), `SPEC-MVP.md` §5.7 and §5.8, `DECISIONS.md` (visual style very similar to TickTick), `design/ui-decisions.md`, the APPROVED prototype `design/proposals/gemini-a-v2/` (open its HTML in a browser and compare side by side; reference screenshots `design/shots/gemini-a-v2-{light,dark,mobile}.png`), `apps/web/src/{Detail,Schedule,Snooze,CalendarField,useSchedule}.tsx|ts`.

## Deliverables (match the prototype)
1. **Header bar**: completion checkbox (priority colored), date chip button opening the existing date picker, priority
   select styled as in the prototype (`!!! High`...), skip-occurrence and delete icon buttons (with existing confirmations
   and Undo).
2. **Body**: title as a large inline-editable heading and description as an auto-growing plain textarea (no boxed form
   fields); sections with small uppercase headings: SCHEDULE & REMINDERS (rows: Due date chip, Time zone, Repeat summary
   chip "Weekly on Thu · from due", Reminders (n/5) with Edit…, reminder chips with ×, inline Snooze buttons +10 min /
   +1 h / Tomorrow when a reminder has fired), SUBTASKS (n/m, rows with their own date chip/priority/reminder count and a
   chevron to open; "+ Add subtask (full task)…"), CHECKLIST (n/m with a progress bar; items with checkbox, inline edit,
   drag handle).
3. **Footer**: "Move to: <list>" button and tag chips (toggle on click) instead of the current checkbox fieldset.
4. Keep every existing control reachable by keyboard and labelled; the date/time/zone/recurrence editors stay the
   existing components (restyled), opened from the chips.
5. Mobile: the detail opens as the existing sheet with the same structure.

## Process
Take before/after screenshots of the same views with the same seeded data (light, dark, mobile width) next to the
prototype screenshots and include them in the report. Keep every existing behaviour, keyboard path and a11y property
(axe 0 serious/critical, 24 px targets, focus order, screen-reader names); this is a visual/information-density pass, not
a rewrite. Reuse shadcn/ui components and the design tokens; no new runtime dependencies (icons: use the icon set
already in the repo, or inline SVG). i18n: every new string in the catalog; dates and times via the existing
preference-aware formatters.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, `pnpm --filter @brinketask/web audit:a11y` and
`nix flake check` pass; existing E2E specs still pass (update selectors only when the visible text intentionally
changed). The report ends with a coverage table of every prototype element listed below: implemented / intentionally
different (why) / deferred (needs Bruno). English only. Small Conventional Commits; do not push or merge.
