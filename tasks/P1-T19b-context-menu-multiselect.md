# P1-T19b: Task context menu, multi-select and bulk actions

Branch `p1/context-menu-multiselect` from `main` (after T18 and T19a). Implementer GPT-6.2 Astra. Non-critical UI ->
single reviewer. Split into two PRs if it grows past ~800 changed lines (menu first, multi-select second).

Context: v0.1.0 release blockers decided by Bruno on 2026-12-19 after the T14b gap audit (issue #41): the web UI must
cover everything in SPEC-MVP.md §5 plus the approved prototype's context menu and multi-select
(`design/proposals/gemini-a-v2/NOTES.md` items 4-6, `design/ui-decisions.md`). The prototype is a reference for behaviour
and look, not code to port; build with the existing React + shadcn/ui components and design tokens.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing and note it in the report), prototype `design/proposals/gemini-a-v2/NOTES.md` items 4-6 (open the prototype HTML for behaviour), `SPEC-MVP.md`
§5.2/§5.7/§5.8, `docs/api.md` (incl. `reopen` and `duplicate` from T19a), `apps/web/src/{TaskList,Detail,OrganizationNav,
CalendarField,Snooze}.tsx`.

## Deliverables
1. **Task context menu** via right click, a per-row `…` button (visible on hover and focus) and `Shift+F10` / the
   ContextMenu key: quick dates (Today, Tomorrow, Next week, No date, Pick… opening the existing calendar), priority (4
   options), Move to… (submenu of lists), Tags… (submenu with checkboxes), Add subtask, Duplicate, Copy link (add a
   deep-link route that opens the task in the detail panel if none exists), Complete / Reopen, Delete (red, with Undo).
   WAI-ARIA menu pattern: arrows, Home/End, Enter, Esc, type-ahead optional, focus return, viewport clamping for menus and
   submenus, works in smart lists, search results and the tag view.
2. **List and folder context menu**: right click opens the existing list/folder actions menu in the sidebar (same actions,
   same keyboard support).
3. **Multi-select**: Ctrl/Cmd+click toggles, Shift+click selects a range, `Esc` clears, Ctrl/Cmd+A in the list selects
   all visible tasks; a selection bar shows the count and bulk actions: Complete, Date (quick dates + Pick…), Priority,
   Move to, Tags (add/remove), Delete. Bulk actions run the per-task endpoints with bounded concurrency, show one summary
   toast with Undo for the whole batch, and report partial failures (e.g. 409) without losing the rest. Dragging a
   multi-selection onto a sidebar list moves all of them (reuse T18).
4. **Tests**: jsdom for menu keyboard pattern, each action, selection rules, bulk partial failure and batch Undo; a11y
   audit clean with a menu open; E2E for right-click menu, multi-select + bulk move/complete/delete with Undo.
5. `tasks/P1-T19b-context-menu-multiselect.REPORT.md`.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, `pnpm --filter @brinketask/web audit:a11y` (UI tasks) and
`nix flake check` pass; extend the Playwright E2E specs in `dev/testenv/e2e/` for the new flows (fixed clock). i18n: every
new string in the catalog. English only; no secrets, IPs, hostnames, usernames or absolute paths. Small Conventional
Commits; do not push or merge. The report ends with the spec coverage table required by `PROCESS.md`
(one row per requirement of the referenced SPEC sections and prototype items). Report with light and dark screenshots for UI work.
