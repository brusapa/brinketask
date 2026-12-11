# Review of PR #16 by Gemini 4 Neon

## Summary

PR #16 (`p1/web-shell`, commits `bc77a8d..b8993d0`, 14 files changed) implements the P1-T4a web shell on top of the existing auth gate, i18n catalog, and theme setup, without modifying the server, schema, or frozen trees:

- **API client (`apps/web/src/api/tasks.ts`)**: Typed same-origin client for lists, list tasks, task CRUD, delete/restore, and complete/undo, validating responses with shared `@brinketask/core` Zod DTO schemas, relying on the browser `Origin` header (never setting it manually), mapping stable error codes, and generating lowercase RFC 9562 UUIDv7 IDs for idempotent creates.
- **Workspace & TaskList (`apps/web/src/Workspace.tsx`, `apps/web/src/TaskList.tsx`)**: Responsive desktop 3-column layout and mobile single-column navigation with sidebar lists (Inbox first, API order), quick-add on Enter with synchronous submission lock and retry-safe UUIDv7 reuse, optimistic complete/undo with rollback, delete + 60 s restore, `version_conflict` refetch, and 401 session-expiry redirect back to the sign-in screen.
- **Detail panel (`apps/web/src/Detail.tsx`)**: Editable title, description, priority, and due date (preserving `dueTime`/`timeZone` when moving a timed due date and clearing to `dateKind: 'none'` when emptied), Escape-to-close, and read-only display of hydrated subtasks, checklist items, recurrence, and reminders.
- **Theme, i18n, tests & screenshots**: System/Light/Dark selector persisted in `localStorage`, all visible strings in `apps/web/src/i18n/locales/en.json` with ICU plurals, exact-count mocked-`fetch` unit tests in `apps/web/src/Workspace.test.tsx`, and clean desktop-light, desktop-dark, and mobile captures in `design/shots/impl/` with synthetic data only.

The architecture is clean and compact, and all unit/typecheck/lint checks pass, but static review uncovered several **IMPORTANT** correctness, UX, and WCAG 2.2 AA accessibility defects that should be fixed before merge.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Unlabeled disabled checkboxes in read-only subtasks and checklist (WCAG 2.2 AA / axe-core critical)** — `apps/web/src/Detail.tsx:99-103`, `apps/web/src/Detail.tsx:109-113`
   - Both read-only sections render `<input type="checkbox" disabled checked={...} />` inside `<p>` with no `<label>`, `aria-label`, or `aria-labelledby`. In `axe-core`, form inputs without accessible names fail the `label` rule with **critical** impact even when `disabled`, violating `SPEC-MVP.md` §5.8 ("WCAG 2.2 AA; measurable: axe-core with no critical/serious failures on the main views").
   - **Fix**: Scope form-field label styles in `apps/web/src/index.css` to `.detail form label`, and either wrap each read-only checkbox + text in a `<label>` inside a `<ul>`/`<li>` or render non-input read-only status indicators with accessible text instead of disabled `<input type="checkbox">` elements.

2. **Completing a task unconditionally closes another task's open detail panel and discards unsaved edits** — `apps/web/src/TaskList.tsx:93-99`
   - `complete(task)` calls `select(undefined)` unconditionally. If the user has Task A open in `Detail` with unsaved edits and checks off Task B in the list, Task A's panel immediately closes and silently drops the user's edits. (For a recurring task whose `result.task.status` remains `'open'`, closing unconditionally also dismisses its own panel even though it stayed in the list.)
   - **Fix**: Only clear selection when the completed task is the selected one and is no longer open: `select((current) => (current === task.id && result.task.status !== 'open' ? undefined : current))`. Add a regression test in `apps/web/src/Workspace.test.tsx`.

3. **Detail panel remount breaks Escape focus restoration when switching tasks and yanks focus on save** — `apps/web/src/Detail.tsx:21-27`, `apps/web/src/TaskList.tsx:186-199`
   - `TaskList.tsx:188` keys `<Detail>` on `active.id + active.version`, and `Detail.tsx:21-27` captures `document.activeElement` on mount and restores focus to it on unmount:
     1. When Task A is open (`trigger = buttonA`) and the user clicks Task B (`buttonB`), React unmounts `Detail(A)` first and runs its cleanup (`buttonA.focus()`), overwriting `document.activeElement` back to `buttonA` before `Detail(B)`'s mount effect runs. Pressing `Escape` from Task B then moves focus back to **Task A** instead of Task B.
     2. Saving edits in `Detail` increments `version`, unmounting/remounting `Detail` and bouncing focus to the list row before snapping it back to `<h2>Task details</h2>`.
   - **Fix**: Keep the `<Detail>` landmark mounted across `version` updates (e.g., key only the inner `<form key={`${task.id}:${task.version}`}>` so form defaults reset on refresh/switch without unmounting the focus-management boundary), and restore focus to the originating task button only when the panel actually closes (not when switching between tasks).

4. **Manual Light theme leaves browser `color-scheme` in dark mode when the OS prefers dark** — `apps/web/src/index.css:8-29,257-259`, `apps/web/index.html:6`
   - `apps/web/index.html:6` sets `<meta name="color-scheme" content="light dark" />` and `apps/web/src/index.css:257-259` sets `.dark { color-scheme: dark; }`, but `:root` does not set `color-scheme: light;`.
   - On a dark-mode OS, selecting **Light** removes `.dark` so CSS tokens turn light, yet the document's resolved `color-scheme` stays `dark`. Native form controls (`<input type="date">` calendar icon and picker popup, `<select>` menu, `<input type="checkbox">`, scrollbars) then render dark-theme chrome on top of light surfaces (making the light calendar icon nearly invisible against `--card`).
   - **Fix**: Add `color-scheme: light;` to `:root` (keeping `.dark { color-scheme: dark; }`).

5. **Error notices have no timeout and no dismiss control, permanently obscuring bottom viewport content** — `apps/web/src/TaskList.tsx:21-25,46-50,201-210`
   - `report()` sets `notify({ text: t(\`errors.${kind}\`) })` with `duration: undefined`, and `.notice` (`position: fixed; bottom: 1.4rem; z-index: 4`) has no dismiss button.
   - Any error (`version_conflict`, `validation`, `cannot_restore`, `cannot_undo`, `not_found`, `failed`) stays pinned at the bottom of the screen indefinitely (overlapping mobile `.detail` controls such as "Delete task") until another successful mutation or list switch occurs.
   - **Fix**: Render an accessible dismiss button (localized in `apps/web/src/i18n/locales/en.json`) inside `.notice` and/or auto-dismiss non-actionable error notices after a readable delay.

6. **`version_conflict` refresh returning `404 not_found` leaves the deleted task in the list** — `apps/web/src/TaskList.tsx:65-75`
   - When a mutation hits `409 version_conflict` and the follow-up `api.get(id)` returns `404 not_found` (e.g., the task was edited and then deleted elsewhere, or moved to an inaccessible list), the `catch (refreshError)` block reports the error and executes `return;` before line 73 (`if (e instanceof api.ApiError && e.kind === 'not_found' && id) setRows(...)`), leaving the stale deleted task in `rows` and open in `Detail`.
   - **Fix**: In `catch (refreshError)`, if `refreshError instanceof api.ApiError && refreshError.kind === 'not_found'`, remove `id` from `rows` before calling `report(refreshError)` and returning.

7. **Interactive checkboxes and Delete button are below the WCAG 2.2 AA 24×24 px touch target minimum** — `apps/web/src/TaskList.tsx:164-170`, `apps/web/src/Detail.tsx:135`, `apps/web/src/index.css:177-193,238-240`
   - `SPEC-MVP.md` §5.8 explicitly requires "touch targets ≥ 24 px" (WCAG 2.2 AA 2.5.8).
   - The completion `<input type="checkbox">` in `TaskList.tsx:164-170` has no sizing or hit-area rules in `index.css` and renders at the browser default ~13×13 px (visible in `design/shots/impl/desktop-light.png`, `desktop-dark.png`, and `mobile.png`). Similarly, `.delete` (`Detail.tsx:135`) has no padding and renders at a single line height (~21–22 px).
   - **Fix**: Ensure the checkbox (or an interactive hit-area wrapper) and `.delete` button provide at least a 24×24 px (ideally 32–44 px) touch target.

### MINOR

1. **Idempotent create retry stays wedged on `409 id_conflict`** — `apps/web/src/api/tasks.ts:38-47`, `apps/web/src/TaskList.tsx:85-90`
   - If a create request succeeds on the server after a client timeout and the task is deleted before the user retries, `POST /api/v1/tasks` returns `409 { "error": "id_conflict" }` (`docs/api.md:39`). `api/tasks.ts` maps this to `'failed'` and `TaskList.tsx` never clears `pendingCreate.current`, so pressing Enter again with the same title keeps resending the conflicting UUIDv7 indefinitely.
   - **Fix**: Map `'id_conflict'` in `api/tasks.ts` (or clear `pendingCreate.current` on definitive `409 id_conflict` / `400 validation` responses) so a subsequent submission generates a fresh UUIDv7.

2. **Duplicate `<h1>` headings, unnamed sidebar/nav landmarks, and missing selected-row state** — `apps/web/src/Workspace.tsx:44-50`, `apps/web/src/TaskList.tsx:140,171`
   - Both the sidebar brand (`Workspace.tsx:45`) and the active list title (`TaskList.tsx:140`) use `<h1>`. In addition, `<aside className="sidebar">` (`Workspace.tsx:44`) lacks `aria-label` (unlike `<aside className="detail">`), `<nav>` (`Workspace.tsx:50`) lacks `aria-label`/`aria-labelledby`, and the selected task button (`TaskList.tsx:171`) has no `aria-current="true"` / `aria-pressed` state for screen readers.
   - **Fix**: Render the sidebar brand as a non-heading element (keeping one `<h1>` in `<main>`), label the sidebar `<aside>` and `<nav>` landmarks via i18n, and expose `aria-current={selected === row.id ? 'true' : undefined}` on the task row button.

3. **Detail panel and list UX polish** — `apps/web/src/Detail.tsx:53-54,127-131`, `apps/web/src/TaskList.tsx:55,180-183`, `apps/web/src/i18n/locales/en.json:44-45`, `apps/web/src/index.css:160-169`
   - `Detail.tsx:127-131` + `en.json:44-45`: `offsetMinutes === 0` displays `"0 minutes before"` and `daysBefore === 0` displays `"0 days before <time>"`; adding ICU `=0` cases (e.g., `=0 {At due time}`, `=0 {On the day}`) and omitting the space when `r.atTime` is null improves clarity.
   - `Detail.tsx:53-54`: submitting a whitespace-only title passes HTML `required` and silently no-ops with no validation feedback.
   - `TaskList.tsx:55`: `replace()` sorts by `sortKey` without the server's secondary `id` tie-breaker (`apps/server/src/tasks/service.ts:580`).
   - `TaskList.tsx:180-183`: clicking "Try again" after an initial task-list load failure does not clear `notice`, leaving the retry button active instead of showing the loading state while the retry is in flight.
   - `design/shots/impl/desktop-light.png` & `desktop-dark.png` (`index.css:163`): the native Priority `<select>` dropdown chevron sits flush/clipped against the right border.

4. **Test coverage gaps and stale mock in `App.test.tsx`** — `apps/web/src/Workspace.test.tsx`, `apps/web/src/App.test.tsx:43-78`
   - `Workspace.test.tsx` does not test editing description, priority, or due date (setting, changing, and clearing `dueDate` to verify `dateKind`/`dueTime`/`timeZone` patch bodies), closing `Detail` with `Escape`, switching lists, or asserting `credentials: 'same-origin'` and absence of a manual `Origin` header on mutating requests.
   - `App.test.tsx:43-78` now mounts `<Workspace>` when signed in, which fetches `/api/v1/lists`, but the mock returns the `alice` `Me` object for all non-logout paths; `listsResponseSchema.parse` throws and silently flips `Workspace` into its error state during those tests. Updating the mock to return `{ lists: [] }` for `/api/v1/lists` keeps those tests clean.

---

## What I Verified

- Reviewed `.review-evidence.md` (confirming `nix build .#checks.x86_64-linux.quality` passed across core/web/server and diff leakage scans passed).
- Read `tasks/P1-T4a-web-shell.md`, `tasks/P1-T4a-web-shell.REPORT.md`, `DECISIONS.md`, `SPEC-MVP.md`, `docs/api.md`, `docs/CONVENTIONS.md`, `design/ui-decisions.md`, `packages/core/src/task-schemas.ts`, `apps/server/src/tasks/{routes,service}.ts`, and every changed file in `apps/web/src/`.
- Visually inspected `design/shots/impl/desktop-light.png`, `design/shots/impl/desktop-dark.png`, and `design/shots/impl/mobile.png`.
- Checked `lucide-react` v1.89.0 `buildLucideIconNode.mjs` to confirm icons automatically set `aria-hidden="true"` when no a11y props are supplied.
- Ran targeted commands (all in foreground, exit 0 unless noted, no tracked files modified):
  - `git diff --check origin/main...HEAD` -> clean (exit 0); `git diff origin/main...HEAD -- packages/ apps/server/ nix/ dev/ research/ spikes/` -> empty (exit 0).
  - `git diff origin/main...HEAD | grep -nE 'file://|/home/|10\.80\.|192\.168\.|127\.0\.0\.1|localhost' || true` -> no matches (exit 0).
  - `nix develop --command pnpm --filter @brinketask/web test` -> `Test Files 3 passed (3)`, `Tests 15 passed (15)` (exit 0).
  - `nix develop --command pnpm --filter @brinketask/web typecheck && nix develop --command pnpm --filter @brinketask/web exec eslint src/` -> passed cleanly (exit 0).
  - Targeted Node check validating 10 generated `newTaskId()` values against `zod` `z.uuidv7()` -> `PASS 10 UUIDv7 IDs validated against z.uuidv7()` (exit 0).

VERDICT: CHANGES_REQUESTED
