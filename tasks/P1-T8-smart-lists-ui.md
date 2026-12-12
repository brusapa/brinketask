# P1-T8: Smart lists UI (Today, Tomorrow, Next 7 Days, Completed, tag view) + recurring-completion feedback

Phase 1b, task 8. Branch `p1/smart-lists-ui` from `main`. Implementer GPT-6.2 Astra (codex). Non-critical UI: one
reviewer is enough (Hermes decides; standard pair is Claude + Gemini if quota allows). The smart-list backend (P1-T7,
`docs/api.md` sections Views and Tag tasks, DTOs in `packages/core/src/smart-lists.ts`) and the organization UI (P1-T6)
are merged. The server and `packages/core` are NOT modified unless a real bug blocks the task (document it in the
report and make the smallest fix with a test).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.3, §5.7, §5.8,
`docs/api.md` (Views, Tag tasks, Tasks), `packages/core/src/smart-lists.ts` (reuse schemas and DTO types, never
redefine), existing `apps/web/src/*` (`Workspace.tsx`, `OrganizationNav.tsx`, `TaskList.tsx`, `Detail.tsx`,
`api/tasks.ts`, `api/org.ts`, `Notices.tsx`, `sw/`, shadcn primitives in `components/ui`). Everything in English; no
secrets, IPs, hostnames or absolute paths.

## Deliverables (keep the diff < ~800 changed lines excluding tests, lockfile and screenshots; split if larger)
1. **API client** (`apps/web/src/api/views.ts`): typed calls for `GET /views/today|tomorrow|next7|completed` and
   `GET /tags/:id/tasks`, with `?sort=manual|date|priority`, completed cursor pagination; responses parsed with the core
   schemas. `400 invalid_cursor` resets the Completed list to page 1 with a notice.
2. **Sidebar**: add Today, Tomorrow, Next 7 Days, Inbox, Completed above folders/lists (existing nav, `aria-current`);
   selecting a tag opens the tag view (replaces the T6 placeholder). Counts are optional; skip if they need new endpoints.
3. **Views**: Today = "Overdue" section (highlighted with an icon/text, never color only) + "Today" section; Tomorrow;
   Next 7 Days grouped by day with a heading per date (empty days shown with "Nothing planned" or collapsed, your
   choice, documented); Completed = chronological list with "Load more" (cursor), each entry shows title, list, completion
   time and a recurring marker; no sort control there. Rows show list name/color dot and due date/time; a subtask with
   its own date appears as its own row with its parent title as context. Reuse `TaskList` row/complete/undo/detail flow;
   the detail panel opens the same way as in list views.
4. **Sort control** (manual/date/priority) on every view that supports it, persisted per device in localStorage; the
   "manual" option is labelled so its cross-list meaning is not misleading (see `docs/api.md`: stable order, not
   user-arranged) or hidden in cross-list views (preferred: default to date there; document the choice).
5. **Recurring completion feedback (issue #21)**: after completing a recurring task show a polite live-region toast
   "Next: <date/time in the profile format> · Undo" (Undo uses the existing completion undo path); non-recurring keeps
   the existing Undo notice. The toast is dismissible and keyboard reachable.
6. **Live refresh (issue #21)**: refetch the active view on `visibilitychange` (becoming visible) and when the service
   worker reports a notification action (postMessage/BroadcastChannel from `apps/web/src/sw`; add the message in the SW
   and handle it in the app; keep it minimal and covered by tests). Completing/snoozing/editing in one view refetches the
   others lazily (invalidate by view key) so Today/Tomorrow/Next 7 never show a stale task after a mutation.
7. **Empty/loading/error states** per view (live regions, retry button), 404/409 handling as elsewhere.
8. **a11y/i18n**: every string in `en.json` (ICU), labelled controls, headings in order, targets >= 24 px, light/dark,
   mobile layout via the existing drawer.
9. **Tests** (vitest, fixed clocks, mocked `fetch`): exact request URLs/counts per view and sort, Overdue/Today
   sections, Next 7 Days grouping with empty days, Completed pagination and invalid cursor, recurring toast text and
   Undo, refetch on visibilitychange and on the SW message, sort persistence.
10. **Browser check**: build, and in headless Chromium (Playwright via `nix develop`) open each view against mocked API
    routes (including an overdue task, a recurring completion toast and Completed pagination). Screenshots (desktop
    light/dark, mobile) under `design/shots/impl/` (synthetic data only). Say plainly what was not exercised.
11. **Report** `tasks/P1-T8-smart-lists-ui.REPORT.md`: built, commands + results, deviations, and a "self-review against
    docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm --filter @brinketask/web test`, `pnpm build` and
`nix build .#checks.x86_64-linux.quality` pass; `git diff --check` clean; no `file://`, secrets, IPs or absolute paths.
Small Conventional Commits. Do not push or merge.
