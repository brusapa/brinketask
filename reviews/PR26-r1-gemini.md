# Review of PR #26 by Gemini 4 Neon

## Summary

PR #26 (`p1/smart-lists-ui`) implements the six smart/project views (**Today**, **Tomorrow**, **Next 7 Days**, **Inbox**, **Completed**, and **Tag view**), typed smart-list API reads (`apps/web/src/api/views.ts`) reusing `@brinketask/core` response schemas, per-view `localStorage` sort persistence (hiding `manual` and defaulting to `date` in cross-list views), profile-based Temporal date/time formatting (`apps/web/src/view-format.ts`), the recurring completion toast (`Next: <date>` with `Undo` and `Dismiss`), and live refresh on `visibilitychange` and Service Worker `notification-action` messages. The diff stays within the production line budget (~591 changed lines excluding tests, screenshots, and report), keeps `apps/server`, `packages/core`, `research/`, and `spikes/` untouched, uses shadcn primitives (`Button`, `NativeSelect`, `Checkbox`, `Dialog`, `Sheet`, `Input`) with ≥ 24 px targets, and has no leakage or whitespace issues.

However, there are **4 IMPORTANT** issues in focus management, stale-view invalidation, and detail selection state in smart views that need to be fixed before approval.

### Brief Acceptance Criteria Check
- **API client (`apps/web/src/api/views.ts`, `apps/web/src/api/tasks.ts`)**: Pass. Calls all smart-list/tag endpoints with `?sort=` and Completed cursor encoding, parses with core schemas, and resets Completed to page 1 with a status notice on `400 invalid_cursor`.
- **Sidebar (`apps/web/src/OrganizationNav.tsx`, `apps/web/src/Workspace.tsx`)**: Pass (with sidebar-mutation invalidation issue below). Renders Today, Tomorrow, Next 7 Days, Inbox, Completed above folders/lists, replaces the tag placeholder with tag view navigation, and sets `aria-current="page"` cleanly.
- **Six views (`apps/web/src/TaskList.tsx`, `apps/web/src/Completed.tsx`)**: Mostly pass. Today separates Overdue (icon + text + destructive styling) and Today; Next 7 Days renders all 7 server dates with `Nothing planned` on empty days; Completed renders chronological entries with title, list name/color dot, profile-formatted completion time, `Recurring` marker, parent context, and cursor `Load more` (no sort control); rows show list color/name, due date/time, and subtask parent context. Focus/selection regressions noted below.
- **Sort control**: Pass. Persisted per view key in `localStorage`, `manual` omitted in cross-list views (documented in report), and omitted on Completed.
- **Recurring completion feedback**: Pass. Polite `role="status"` toast shows `Next: <profile-formatted date/time>` with keyboard-reachable `Undo` and `Dismiss` buttons; series end and non-recurring tasks keep `Task completed`.
- **Live refresh**: Partially pass. `visibilitychange` (visible only), SW `notification-action` message, and cross-view remount/invalidation are wired, but background refreshes unmount the task list (dropping focus) and sidebar list deletions do not invalidate active smart views/Completed.
- **Empty/loading/error & 404/409 handling**: Mostly pass, with minor gaps noted below.
- **a11y/i18n, CONVENTIONS, tests, browser check & report**: Clean diff and valid `en.json` keys; minor a11y and test coverage gaps noted below.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Background refresh unmounts the entire task list, dropping focus after completing tasks in smart views and on `visibilitychange` / SW refreshes**
   - **Locations:** `apps/web/src/TaskList.tsx:61-63`, `apps/web/src/TaskList.tsx:179`, `apps/web/src/TaskList.tsx:268-274`, `apps/web/src/TaskList.tsx:382-484`, `apps/web/src/Workspace.tsx:41-55`
   - **Problem:** `loaded` is defined as `loadedRevision === revision` (`TaskList.tsx:62`), and the task list body is gated on `{loaded && !loadFailed ? (...) : (<p role="status">{t('session.loading')}</p>)}` (`TaskList.tsx:382-484`). Previously `revision` only changed on tag deletion; now PR #26 increments `revision` on every smart-view mutation (`TaskList.tsx:179`), every `visibilitychange` to `visible`, and every SW `notification-action` message (`Workspace.tsx:41-55`). When a user completes a task in a smart view that has a neighbor task, `complete()` moves focus to `#complete-<neighborId>` (`TaskList.tsx:270-273`), then `invalidate()` immediately bumps `revision`, setting `loaded = false` and unmounting the entire task list (including the focused neighbor checkbox) in favor of `"Connecting to the server…"`. Focus drops to `document.body` and is never restored when the refetch completes. The same unmount and focus loss occur whenever `visibilitychange` or a SW `notification-action` fires in any list or smart view.
   - **Fix:** Gate the list body on `loadedRevision !== undefined && !loadFailed` so background refreshes (`refreshing === true`) keep the rendered list and focused controls mounted while `busy = writing || refreshing` disables mutations via `aria-disabled={busy}`. In smart views, also filter/remove completed or deleted items from `groups` optimistically (or keep `completing` active until `sections()` resolves) so the completed row does not flicker back between `api.complete` resolving and `sections()` completing. Add a Vitest case verifying that completing a task in a smart view with a neighbor preserves focus on the neighbor's checkbox after refetch, and that a `visibilitychange` refresh does not drop focus.

2. **Moving a task from a smart view arms `moveFocus` even though the task remains in the smart view, hijacking focus when closing `Detail`**
   - **Locations:** `apps/web/src/TaskList.tsx:100-113`, `apps/web/src/TaskList.tsx:160-168`, `apps/web/src/TaskList.tsx:528-543`
   - **Problem:** In `Detail`'s `move` handler (`TaskList.tsx:532-536`), `if (moved.listId !== list.id)` sets `moveFocus.current = next ? 'task-' + next.id : 'list-heading'`. In a smart view (`view` is set), `list` is only the background fallback list (e.g., Inbox), and `replace(moved)` keeps `visible = true` (`TaskList.tsx:161`), so the task stays open in `Detail` and `moveFocus.current` is not consumed. When the user later closes `Detail` (`Esc` or Close button), `useLayoutEffect` (`TaskList.tsx:101-103`) consumes the stale `moveFocus.current` and jumps focus to a different task or `list-heading` instead of returning focus to `#task-<active.id>`.
   - **Fix:** Guard `TaskList.tsx:532` with `if (!view && moved.listId !== list.id)`. Add a Vitest regression test moving a task to another list while in a smart view and verifying that closing `Detail` returns focus to the moved task's row.

3. **Deleting a list in the sidebar leaves active smart views and `Completed` stale; deleting the active tag fires a guaranteed `404` before org reloads**
   - **Locations:** `apps/web/src/OrganizationNav.tsx:115-118`, `apps/web/src/OrganizationNav.tsx:137-141`, `apps/web/src/Workspace.tsx:32-33`, `apps/web/src/Workspace.tsx:178-183`
   - **Problem:**
     1. `DELETE /api/v1/lists/:id` soft-deletes all tasks in that list (`docs/api.md`), and `GET /api/v1/views/completed` excludes soft-deleted lists. However, `OrganizationNav.tsx:140` only calls `tagDeleted()` (`setTaskRevision((r) => r + 1)`) when `kind === 'tags'`. Deleting a list while viewing Today, Tomorrow, Next 7 Days, a Tag, or Completed leaves the deleted list's tasks rendered in the active view (with an empty list name in `TaskList` since `org.lists` no longer contains the list, and stale entries in `Completed`). Similarly, renaming or recoloring a list leaves `Completed` displaying stale `listName`/`listColor`.
     2. When deleting the currently viewed tag (`chosenView === 'tag/' + row.id`), `OrganizationNav.tsx:140` calls `tagDeleted()` inside `action()` *before* `await reload(...)` updates `org` (`OrganizationNav.tsx:116-117`). Because `org.tags` still contains the deleted tag during `reload()`, `Workspace.tsx:32-33` keeps `view = 'tag/<deletedId>'` and `TaskList` immediately issues `GET /api/v1/tags/<deletedId>/tasks?sort=...`, producing a spurious `404 not_found`.
   - **Fix:** Invoke the task-invalidation callback *after* `await reload(...)` updates `org` in `OrganizationNav.tsx` for tag deletions, list deletions, and list edits (renaming the prop accordingly, e.g., `tasksChanged`). Add tests confirming that deleting a list from a smart view/Completed refreshes the view and that deleting the active tag switches away without issuing a `404` request to `/api/v1/tags/:id/tasks`.

4. **Stale `selected` task ID is not cleared when a task leaves a smart view, allowing `Detail` to reopen on an out-of-view task (including after `409 cannot_undo`)**
   - **Locations:** `apps/web/src/TaskList.tsx:83-85`, `apps/web/src/TaskList.tsx:138-142`, `apps/web/src/TaskList.tsx:248-258`
   - **Problem:** When a task is selected in a smart view (opening `Detail`) and then leaves the view (e.g., completing a recurring task that advances to next week, rescheduling its due date out of Today, or untagging it in a Tag view), the subsequent refetch calls `setRows(tasks)` (`TaskList.tsx:139`) without clearing `selected`. `Detail` closes only because `rows.find((row) => row.id === selected)` is `undefined`, while `selected` still holds the old task ID. If the user then clicks `Undo` and `POST /tasks/:id/undo` fails with `409 cannot_undo`, the catch handler (`TaskList.tsx:255`) calls `replace(result.task)`, re-inserting next week's `result.task` into `rows` without calling `invalidate()`—causing `Detail` to pop open and remain open on a task that does not belong to the active view. Even without undo failure, if the task later re-enters the view on a refresh, `Detail` pops open unexpectedly.
   - **Fix:** When `setRows(tasks)` runs in `TaskList.tsx:138-142`, clear `selected` if it is no longer present in `tasks` (unless it matches the active `linkedTask`). In `undo`'s catch block (`TaskList.tsx:254-257`), when `view` is set, avoid re-inserting `result.task` blindly into `rows` (or call `invalidate()` to resynchronize with the server's view membership).

### MINOR

1. **Multiple simultaneous `role="status"` live regions on empty sections in Next 7 Days and Today**
   - **Location:** `apps/web/src/TaskList.tsx:464-466`
   - **Problem:** Rendering `<p role="status">{t('views.nothing')}</p>` inside each empty `<section>` creates up to 7 live regions simultaneously in Next 7 Days (and 2 in Today), which can cause screen readers to announce `"Nothing planned"` repeatedly on every load/refresh.
   - **Fix:** Render per-section `"Nothing planned"` text as a plain `<p className="text-muted-foreground">` and keep a single persistent `<p role="status">` at the view level (matching `apps/web/src/Completed.tsx:74-82`) for loading and overall-empty status announcements.

2. **`<time dateTime={row.dueDate}>` omits wall-clock time and uses the unshifted civil date for pinned datetime tasks**
   - **Location:** `apps/web/src/TaskList.tsx:454-458`
   - **Problem:** For timed tasks, `dueLabel(row, profile)` displays both date and time (converted to `profile.timeZone` for pinned tasks with `dueAt`), but `<time dateTime={row.dueDate}>` always emits only the unshifted `YYYY-MM-DD` string. When a pinned task crosses midnight in `profile.timeZone`, `dateTime` does not even match the displayed date.
   - **Fix:** Set `dateTime={row.dueAt ?? (row.dueTime ? `${row.dueDate}T${row.dueTime}` : row.dueDate)}`.

3. **Changing `Sort by` after a load failure does not clear `loadFailed`**
   - **Location:** `apps/web/src/TaskList.tsx:341-346`
   - **Problem:** `onChange` calls `setSort(value); setLoadedRevision(undefined);` without calling `setLoadFailed(false)`, so while the new fetch is in flight the view continues displaying the `Try again` button instead of a loading state.
   - **Fix:** Add `setLoadFailed(false)` in the sort `onChange` handler.

4. **Test coverage gaps for profile time-zone conversion, SW negative controls, Completed click-to-open/errors, and static i18n check**
   - **Locations:** `apps/web/src/Workspace.test.tsx:76-82`, `apps/web/src/Workspace.test.tsx:502-575`, `apps/web/src/Workspace.test.tsx:1442-1525`, `apps/web/src/sw/worker.test.ts:88-96`, `apps/web/src/sw/logic.test.ts:64-97`
   - **Problem:**
     - All `Workspace.test.tsx` tests run with `{ timeZone: 'UTC', locale: 'en' }`, and the recurring toast test uses a floating task (`dueAt: null`), so neither `dueLabel` (pinned `dueAt` converted to a non-UTC `profile.timeZone`) nor `instantLabel` in `Completed` is tested against a non-UTC profile zone or non-US locale (e.g., `Europe/Madrid` + `en-GB`).
     - `apps/web/src/sw/worker.test.ts:88-96` only asserts `postMessage('notification-action')` for `already_handled`, and `apps/web/src/sw/logic.test.ts:64-97` does not assert `deps.changed` calls for `handled`/`already_handled`/`stale` or negative controls (`needs_app`, `401`, network failure, body click).
     - Clicking an entry in `Completed` to open its task (and `404`/network error + `Try again` in `Completed`) is not covered in Vitest (and click-to-open is not exercised in `dev/testenv/check-smart-lists.mjs`), nor is the `seriesEnded: true` recurring completion fallback tested.
     - The static i18n key check in `apps/web/src/Workspace.test.tsx:502-575` excludes `Completed.tsx` and the `views.*` namespace.
   - **Fix:** Add targeted unit tests for `view-format.ts` with a non-UTC `profile.timeZone` and pinned `dueAt` (plus non-`en` locale), assert `deps.changed` positive and negative controls in `apps/web/src/sw/logic.test.ts`, add `Completed` click-to-open/error/retry and `seriesEnded: true` tests in `Workspace.test.tsx`, and include `Completed` and `views.*` in the i18n key check.

---

## What I Verified

- Reviewed `.review-evidence.md` (records `nix build .#checks.x86_64-linux.quality`: PASS with 459 core, 172 web, 363 server tests, plus headless Chromium run) and visually inspected all three screenshots in `design/shots/impl/` (`smart-lists-desktop-light.png`, `smart-lists-desktop-dark.png`, `smart-lists-mobile.png`).
- Read the full diff against `origin/main` and all changed/related source, test, spec, API, and report files (`apps/web/src/Completed.tsx`, `Workspace.tsx`, `TaskList.tsx`, `OrganizationNav.tsx`, `Notices.tsx`, `Detail.tsx`, `view-format.ts`, `api/views.ts`, `api/tasks.ts`, `sw/logic.ts`, `sw/worker.ts`, `i18n/locales/en.json`, `Workspace.test.tsx`, `api/views.test.ts`, `sw/worker.test.ts`, `sw/logic.test.ts`, `OrganizationNav.test.tsx`, `dev/testenv/check-smart-lists.mjs`, `tasks/P1-T8-smart-lists-ui.REPORT.md`).
- Ran targeted commands in the foreground:
  - `git status -sb && git log --oneline origin/main..HEAD && git diff --stat origin/main...HEAD` → 5 clean Conventional Commits, 20 files changed (`880 insertions(+), 95 deletions(-)`), detached `HEAD` clean.
  - `git diff --shortstat origin/main...HEAD -- ':!*.test.*' ':!*.png' ':!dev/testenv/*' ':!tasks/*'` → `11 files changed, 496 insertions(+), 95 deletions(-)` (within the ~800-line budget).
  - `git diff --check origin/main...HEAD` and leakage grep for `file://`, `/home/`, `/Users/`, RFC 1918/loopback IPs on non-PNG diff lines → exit 0, zero matches.
  - `TZ=America/Los_Angeles node -e "..."` verifying `Temporal.PlainDate`, `Temporal.PlainDateTime`, and `Temporal.Instant.toZonedDateTimeISO('Europe/Madrid').toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })` → confirmed deterministic profile-zone/locale formatting (`Jan 2, 2026`, `Jan 2, 2026, 9:00 AM`, `2 Jan 2026, 00:30`, `Friday, January 2, 2026`) independent of host `TZ`.

VERDICT: CHANGES_REQUESTED
