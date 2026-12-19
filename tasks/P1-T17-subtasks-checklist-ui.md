# P1-T17: Edit subtasks and checklist items in the task detail panel

Branch `p1/subtasks-checklist-ui` from `main`. Implementer GPT-6.2 Astra. Non-critical UI -> single reviewer (Gemini;
Claude via CLI if Gemini has no quota). Target < ~800 changed lines excluding tests.

Context: v0.1.0 release blockers decided by Bruno on 2026-12-19 after the T14b gap audit (issue #41): the web UI must
cover everything in SPEC-MVP.md §5 plus the approved prototype's context menu and multi-select
(`design/proposals/gemini-a-v2/NOTES.md` items 4-6, `design/ui-decisions.md`). The prototype is a reference for behaviour
and look, not code to port; build with the existing React + shadcn/ui components and design tokens.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.2 (subtasks vs checklist, "Complete subtasks too?", 409 "This task changed elsewhere", Undo
toasts), `docs/api.md` (tasks with `parentId`, checklist endpoints incl. `reorder` and optional `taskVersion`),
`apps/web/src/{Detail,TaskList,Workspace}.tsx`, the prototype `design/proposals/gemini-a-v2/` (subtasks vs checklist).

## Deliverables
1. **Subtasks** in the detail panel: add (inline input, Enter adds and keeps focus for the next one), rename inline,
   complete/reopen with the checkbox (completing a non-recurring parent keeps the existing prompt), delete with the Undo
   toast, open a subtask in the detail panel to edit its own date, reminders, priority and tags (breadcrumb back to the
   parent). Subtasks of recurring parents behave per SPEC 5.4 (no own recurrence: hide the repeat control). Clear visual
   distinction from the checklist, as in the prototype.
2. **Checklist**: add, edit text inline, toggle, delete (Undo), reorder by drag (insertion line) AND by keyboard
   (`Alt+↑`/`Alt+↓` plus visible Move up/down in the item menu, WCAG 2.5.7) using the `reorder` endpoint. Send
   `taskVersion` and handle `409 version_conflict` with the "This task changed elsewhere" reload, never overwriting.
3. Optimistic updates with rollback and an accessible error; screen-reader announcements for add/delete/reorder.
4. **Tests**: jsdom tests for each action incl. 409 and rollback, keyboard reorder, focus management; E2E spec for the full
   subtask + checklist flow.
5. `tasks/P1-T17-subtasks-checklist-ui.REPORT.md`.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, `pnpm --filter @brinketask/web audit:a11y` (UI tasks) and
`nix flake check` pass; extend the Playwright E2E specs in `dev/testenv/e2e/` for the new flows (fixed clock). i18n: every
new string in the catalog. English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional
Commits; do not push or merge. The report ends with the spec coverage table required by `PROCESS.md`
(one row per requirement of the referenced SPEC sections and prototype items). Report with light and dark screenshots for UI work.
