# P1-T4a: Web app shell, Inbox, create/complete/undo

Phase 1, task 4a of the Phase 1a vertical slice (plan in `tasks/P1-T1-core-recurrence.md`; P1-T4 is split into small
PRs: **T4a** shell + task list + create/complete/undo (this task), **T4b** recurrence + reminders editor + in-app snooze,
**T4c** service worker + push subscription + notification actions). Work on branch `p1/web-shell` from `main`. Not a
critical area (no auth/permission/recurrence/scheduling logic changes; the server is not modified): one GPT-family
implementer, two reviewers from other families (Claude + Gemini) because it is the first user-facing code.

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5 (UI parts) and
Phase 1a, `DECISIONS.md` (binding), `PROCESS.md`, `docs/api.md` (every endpoint you call), `design/ui-decisions.md` and
the approved wireframe `design/proposals/gemini-a-v2/index.html` (a REFERENCE for layout and behavior, not code to port),
`apps/web/src/*` (existing shell: api.ts, i18n, theme, shadcn `components/ui`), `packages/core/src/{schemas,task-schemas}.ts`.

Write everything in English (code, comments, i18n source strings, commits, report). Never commit secrets, IPs, hostnames,
usernames or absolute paths. The server is NOT modified in this task; if you find an API gap, document it in the report
instead of changing the server.

## Goal
After OIDC login, the user lands in the app, sees the Inbox and other lists, can add a task with a quick-add input,
open it in a detail panel and edit title/description/priority/due date, complete it (with undo), and delete it (with
undo within 60 s). Light/dark follows the OS with a manual switch. UI strings go through i18n (English only for now).

## Deliverables
1. **Auth gate**: on load call `GET /api/v1/me`; 401 -> signed-out screen with a single "Sign in" button that navigates to
   `loginUrl(currentPath)`; signed-in -> app. A visible "Sign out" action (existing `logout`). A 403 from the login callback
   shows the existing server-rendered denial; do not duplicate it. No local passwords, no dev bypass.
2. **API client** (`apps/web/src/api/`): typed functions for lists, list tasks, create/get/patch/delete/restore task,
   complete/undo, using the shared Zod schemas from `@brinketask/core` to parse responses. Mutating requests rely on the
   browser's `Origin` header (same-origin); never set it manually. Map the stable error codes (`version_conflict`,
   `unauthenticated`, `not_found`, validation errors) to typed errors; on `version_conflict` refetch the task and show a
   non-blocking message; on 401 return to the signed-out screen.
3. **Data layer**: small hand-written store or hooks (no new heavy dependency unless justified in the report; TanStack
   Query is acceptable if you justify and pin it). Optimistic update for complete/uncomplete with rollback on error.
   Client-generated UUIDv7 ids for new tasks (retry-safe: resending the same id must not duplicate; see docs/api.md).
4. **Layout** (responsive; desktop sidebar + list + detail panel, mobile single column with navigation): sidebar with the
   lists (Inbox first, API order), main list of open tasks (API order), quick-add input at the top (Enter creates the task
   in the current list), detail panel/sheet with editable title, description, priority (none/low/medium/high per the schema),
   due date (use a simple accessible date input; the full calendar popover comes later), subtasks and checklist shown
   read-only (editing is out of scope), reminders/recurrence shown read-only as text (editing is T4b).
5. **Complete / undo / delete / restore**: the checkbox completes via `POST /tasks/:id/complete` and shows a toast with
   "Undo" (`POST /tasks/:id/undo` with the returned completion id) for ~6 s; delete shows an "Undo" toast that calls restore
   within the 60 s window and handles `409 cannot_restore`-style errors gracefully. Keyboard accessible (checkbox, Enter in
   quick-add, Escape closes the panel).
6. **Theme + i18n**: system light/dark default, manual switch persisted in `localStorage`; all visible strings in
   `apps/web/src/i18n/locales/en.json` (ICU plurals where counts appear); no hard-coded strings in components.
7. **Tests** (vitest + Testing Library, `fetch` mocked, fixed clocks): auth gate (401 vs signed-in), quick-add creates exactly
   one POST with a UUIDv7 id and the task appears, double submit does not create two tasks, complete shows the Undo toast and
   undo calls the endpoint once, optimistic rollback on a failed complete, `version_conflict` handling, theme switch
   persistence, i18n key coverage (no missing keys). Assert exact request counts and bodies. Also run the real build
   (`pnpm --filter @brinketask/web build`) and `pnpm typecheck`/lint at the root.
8. **Browser check**: with the test environment (`docs/` / README of the test env; Podman pod bound to 127.0.0.1) or a mocked
   API served by Vite, load the app in headless Chromium (Playwright is already in the repo for e2e) and capture
   desktop-light, desktop-dark and mobile screenshots under `design/shots/impl/` (small PNGs). Use no real personal data.
9. **Report** `tasks/P1-T4a-web-shell.REPORT.md`: what was built, commands run with results, deviations from the wireframe,
   API gaps found, and a short "self-review against docs/CONVENTIONS.md" section.

## Acceptance
`pnpm typecheck`, lint, `pnpm --filter @brinketask/web test` and the web build pass; `nix flake check` is run by CI (you
may run `nix build .#checks.x86_64-linux.quality` locally if the host cooperates; Node segfaults with exit 139 are hardware
noise, retry once). Keep the diff focused (< ~1200 changed lines excluding tests, lockfile and screenshots). Conventional
Commits, small commits. Do not push or merge.
