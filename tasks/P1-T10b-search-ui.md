# P1-T10b: Search UI + `/` shortcut

Phase 1b, task 10b. Branch `p1/search-ui` from `main`. Implementer GPT-6.2 Astra (codex). Non-critical UI: one reviewer
is enough. The search backend (P1-T10a, `GET /api/v1/search`, `docs/api.md` section Search, schemas in
`packages/core/src/search-schemas.ts`) is merged. The server and `packages/core` are NOT modified unless a real bug
blocks the task (document it in the report and make the smallest fix with a test).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (self-review against it before finishing), `SPEC-MVP.md` §5.7 (search, keyboard
shortcuts), `docs/api.md` (Search), `packages/core/src/search-schemas.ts` (reuse schemas/types, never redefine), existing
`apps/web/src/*` (`Workspace.tsx`, `TaskList.tsx`, `Detail.tsx`, `Completed.tsx`, `api/*`, `Notices.tsx`, `view-format.ts`,
shadcn primitives in `components/ui`). Everything in English; no secrets, IPs, hostnames or absolute paths.

## Deliverables (keep the diff < ~700 changed lines excluding tests and screenshots)
1. **API client** (`apps/web/src/api/search.ts`): typed `searchTasks({q, cursor, limit}, signal)` parsed with
   `searchResponseSchema`; surfaces stable error codes (`empty_query`, `query_too_long`, `invalid_cursor`, ...).
2. **Search entry**: a search field/button in the app header or sidebar; the `/` key focuses/opens it from anywhere
   except while typing in an input/textarea/contenteditable or with modifier keys; `Esc` clears/closes and returns focus
   to where it was. Document the shortcut in the existing shortcuts help if there is one.
3. **Results view**: debounced (~250 ms) query, aborts in-flight requests on change (no stale results overwrite newer
   ones), trims input, ignores blank input, enforces the 200-char limit client-side. Each result row shows title, list
   name, due date/time (existing formatters), completed state, and a parent-title context for subtasks. "Load more"
   uses the cursor; `400 invalid_cursor` restarts from page 1 with a notice. Selecting a result opens the task detail
   panel in the same way as in other views (reuse `Detail`), complete/undo flows reuse the existing code where
   practical; mutations refresh the result list.
4. **States**: idle hint, loading, empty ("No tasks match"), error with retry, all in polite live regions.
5. **a11y/i18n**: all strings in `en.json` (ICU), labelled input (role search landmark), results as a list with
   headings in order, targets >= 24 px, light/dark, mobile layout via the existing drawer; keyboard-only operation
   (arrows or Tab through results, Enter opens).
6. **Tests**: fixed clocks/fake timers; cover debounce, abort/out-of-order responses, `/` shortcut guards, load more +
   invalid_cursor, empty/error states, focus return on Esc. Extend the a11y harness if it already covers other views.
7. Report `tasks/P1-T10b-search-ui.REPORT.md` (what, tests, self-review vs CONVENTIONS.md) and screenshots only if the
   repo already stores them for other views.

## Verify before finishing
`pnpm typecheck && pnpm lint && pnpm test && pnpm build`, `git diff --check`, grep for `10.80.`, `/home/`, `file://`.
Conventional Commits in small logical commits. Do not push.
