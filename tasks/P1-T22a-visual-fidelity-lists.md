# P1-T22a: Visual fidelity pass — sidebar, task rows and views

Branch `p1/visual-lists` from `main`. Implementer GPT-6.2 Astra. Reviewers: Gemini (code) + Claude (visual comparison
with the prototype). Context: screenshots of the real app taken on 2026-12-20 show it is functionally complete but far
plainer than the approved prototype (Bruno approved gemini-a-v2 as the MVP wireframe; SPEC asks for a TickTick-like look).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md`, `PROCESS.md` (spec coverage table), `SPEC-MVP.md` §5.7 and §5.8, `DECISIONS.md` (visual style very similar to TickTick), `design/ui-decisions.md`, the APPROVED prototype `design/proposals/gemini-a-v2/` (open its HTML in a browser and compare side by side; reference screenshots `design/shots/gemini-a-v2-{light,dark,mobile}.png`), `apps/web/src/{OrganizationNav,TaskList,Workspace,Search,QuickAdd,Completed,view-format}.tsx|ts`.

## Deliverables (match the prototype)
1. **Sidebar**: icons for Today/Tomorrow/Next 7 Days/Inbox/Completed; open-task counts per smart list, list and tag
   (cheap: from data already loaded or one counts endpoint if needed — if a backend change is required, stop and list it
   in the report instead); search as an input with the `/` hint at the top; list/folder rows with folder icons, colored
   dots and counts; tags with tag icons and counts; footer with the System/Light/Dark segmented control, the user
   (avatar initials, name, time zone and 24h hint) and a Settings gear button (replacing the current stacked
   Settings/Appearance/Sign out block; Sign out moves into Settings > Account if not already there).
2. **View header**: title + current date subtitle; compact sort select; Quick Add as a prominent input with the inline
   syntax hint and the shortcuts legend (`N` New, `/` Search, Ctrl/Shift+Click multi-select, Alt+↑↓ reorder) as in the
   prototype; collapsible section headers with counts (Overdue / Today · <date>), and an "Move to Today" action on
   Overdue if the API already supports bulk date change via the existing per-task PATCH (reuse T19b bulk logic).
3. **Task rows**: checkbox colored by priority (high red, medium orange, low blue, none gray); title; meta line with list
   dot + name, subtask progress (↳ icon n/m), checklist progress (☑ n/m), tag chips (`# tag`), parent reference for
   subtasks (`↳ Parent title`); right side: recurrence icon, reminder bell, **relative date** (Today, Tomorrow, Yesterday,
   weekday within the week, else short date; time appended; overdue in red), and the `…` button. Selected row
   highlighted as in the prototype.
4. **Bugs seen in the screenshots** (fix and add regression tests): the selected row shows TWO menu buttons (a gray `…`
   next to `•••`); a subtask row in Today has NO `…` menu button and its date column is misaligned with the other rows;
   the sidebar "Search tasks" and "Settings" entries are centered unlike every other item.
5. Mobile width: same information, stacked as in `gemini-a-v2-mobile.png`.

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
