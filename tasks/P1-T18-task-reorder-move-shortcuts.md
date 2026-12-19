# P1-T18: Task reorder, drag to a sidebar list, and N/Q shortcuts

Branch `p1/task-reorder-move` from `main` (after T17 is merged, both touch the task list). Implementer GPT-6.2 Astra.
Non-critical UI -> single reviewer. Target < ~800 changed lines excluding tests.

Context: v0.1.0 release blockers decided by Bruno on 2026-12-19 after the T14b gap audit (issue #41): the web UI must
cover everything in SPEC-MVP.md §5 plus the approved prototype's context menu and multi-select
(`design/proposals/gemini-a-v2/NOTES.md` items 4-6, `design/ui-decisions.md`). The prototype is a reference for behaviour
and look, not code to port; build with the existing React + shadcn/ui components and design tokens.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), `SPEC-MVP.md` §5.1 (manual order, fractional keys, WCAG 2.5.7), §5.2 (move by dragging to the sidebar or from
the menu), §5.7 (`N`/`Q` shortcuts), `docs/api.md` (`PATCH /tasks/:id` with `sortKey` and `listId`, sort modes),
`packages/core/src/sort-key.ts`, `apps/web/src/{TaskList,OrganizationNav,Workspace,QuickAdd}.tsx`, prototype item 5.

## Deliverables
1. **Reorder tasks** in a list (manual sort only; disabled with an explanation in smart lists and in date/priority sort):
   drag with a blue insertion line, and `Alt+↑`/`Alt+↓` plus Move up/down in the row menu. Fractional keys from core;
   optimistic with rollback and 409 handling. Subtasks reorder among their siblings only.
2. **Drag one or more tasks onto a sidebar list** (incl. Inbox): highlight the drop target, move (subtasks follow their
   parent per the API), toast "Moved to <list>" with Undo (moves back to the original list and position). Invalid targets
   (same list, subtask alone) show no drop affordance. Keyboard alternative stays the existing Move to menu.
3. **Shortcuts** `N` and `Q`: focus Quick Add in the current view (ignored while typing in an input/textarea/contenteditable
   or when a dialog is open); listed in the shortcuts help if one exists.
4. **Tests**: jsdom (sort key computation at edges, keyboard reorder, drop target rules, Undo, shortcut guards) and E2E
   (pointer drag reorder, drag to sidebar list, N/Q).
5. `tasks/P1-T18-task-reorder-move-shortcuts.REPORT.md`.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, `pnpm --filter @brinketask/web audit:a11y` (UI tasks) and
`nix flake check` pass; extend the Playwright E2E specs in `dev/testenv/e2e/` for the new flows (fixed clock). i18n: every
new string in the catalog. English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional
Commits; do not push or merge. The report ends with the spec coverage table required by `PROCESS.md`
(one row per requirement of the referenced SPEC sections and prototype items). Report with light and dark screenshots for UI work.
