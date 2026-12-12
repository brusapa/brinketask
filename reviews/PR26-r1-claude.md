# Review of PR #26 by Claude Opus 5.5

## Summary

PR #26 adds the smart-list UI. The sidebar gets Today, Tomorrow, Next 7 Days, Inbox and Completed, and clicking a tag opens a tag view. There is a typed views API client, a per-device sort control, a "Next: <date>" toast with Undo after completing a recurring task, and a service-worker `postMessage` plus a `visibilitychange` refetch for live refresh. The client code is compact, uses the core schemas and shadcn primitives (`Button`, `NativeSelect`, `Checkbox`), and keeps every string in `en.json`. The overdue section is marked with an icon and text, not just color. Most acceptance criteria are met.

The refresh design has a real problem, though. Every live refresh and every write in a smart view bumps the global `taskRevision`. That makes `TaskList` swap the whole list for a loading placeholder, which throws keyboard focus back to `<body>`, and it remounts `Completed` from scratch. I confirmed the focus loss with a small throwaway test (see "What I verified"). Because the brief asks for focus/a11y after actions and live refresh on every tab activation, I'm requesting changes.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Focus is lost after every action in a smart view and after every tab re-activation.**
   - **Where:** `apps/web/src/TaskList.tsx:62-63`, `:179`, `:338-484`, and `apps/web/src/Workspace.tsx:664-678`.
   - **Cause:** `run()` calls `invalidate()` after every mutation when `view` is set. `Workspace` also bumps `taskRevision` on every `visibilitychange` to visible and on every SW `notification-action` message. That makes `loaded` false, so the render falls through to `<p role="status">Loading…</p>` and unmounts the whole `<ul>`.
   - **Effect:** `complete()` moves focus to the neighbouring checkbox, then that checkbox is removed. Focus ends up on `document.body`. The same thing happens in normal list views each time the user switches back to the tab. The list also flashes, the user loses their reading position, and a "Loading" status is announced on every tab switch.
   - **Proof:** I added two throwaway tests to a copy of `Workspace.test.tsx`. One completes a task in Today (expecting focus on `Complete Other task`); the other fires `visibilitychange` with a list checkbox focused. Both failed with `activeElement` having no `aria-label`, i.e. `<body>`.
   - **Fix:** Treat a revision change as a background refresh. Keep rendering the current rows/groups while refreshing (render the list when `loadedRevision !== undefined`, not only when `loaded`). Expose the in-flight state through `aria-busy` on the list instead of replacing it. Add tests asserting that focus stays on the neighbour checkbox after completing in Today, and on the focused element after `visibilitychange`.

2. **The Completed view resets to page 1 on every refresh.**
   - **Where:** `apps/web/src/Workspace.tsx:708-711` (`<Completed key={taskRevision} …>`).
   - **Effect:** Any tab switch, SW message or tag deletion remounts `Completed`. That throws away the "Load more" pages the user already loaded, plus scroll position and focus. Someone browsing history who glances at another tab comes back to page 1.
   - **Fix:** Don't key `Completed` on `taskRevision`. Pass `revision` as a prop and refetch page 1 in the background only when the user hasn't paged yet. Otherwise skip auto-refresh, or offer a polite "History updated · Reload" action. Cover it with a test: load more, fire `visibilitychange`, assert the older entry is still shown.

### MINOR

1. **Tag-view 404 is not handled like elsewhere.**
   - **Where:** `apps/web/src/TaskList.tsx:144-154`.
   - **Effect:** If the tag was deleted in another tab, `GET /tags/:id/tasks` returns 404. The view shows "Not found" and a Retry button that can never succeed, because the organization is never reloaded.
   - **Fix:** On `not_found` in a tag view, call `reloadOrganization()`. Then `Workspace` drops the missing tag and falls back to a list, as it already does at `Workspace.tsx:655-656`. Add a test.

2. **Detail "move" inside a smart view compares against the fallback list.**
   - **Where:** `apps/web/src/TaskList.tsx:532-536`.
   - **Effect:** `list` is the Inbox fallback when a view is active. So moving a task out of Inbox from Today sets `moveFocus` to the next row, even though the task stays visible in the view.
   - **Fix:** Skip the "left this list" branch when `view` is set.

3. **Completed: Load more and entry-open errors handle focus and recovery poorly.**
   - **Where:** `apps/web/src/Completed.tsx:112-142`.
   - **Effect:**
     - "Load more" becomes `disabled` while loading, so the focused button drops focus. On the last page the button disappears.
     - A failure while opening an entry (for example, the task was deleted, 404) replaces "Load more" with a Retry that wipes all loaded pages.
   - **Fix:**
     - Use `aria-disabled` instead of `disabled`, and move focus to the first newly appended entry, or to the heading when no more pages remain.
     - Report entry-open failures through a separate notice that doesn't reset pagination.

4. **Sort preferences are not scoped per user.**
   - **Where:** `apps/web/src/TaskList.tsx:54`.
   - **Effect:** `brinketask.sort.today` etc. is shared by all accounts on a device. `push.ts` already scopes its key by user.
   - **Fix:** Include `profile.id` in the key.

5. **A successful reload no longer clears an old error notice.**
   - **Where:** `apps/web/src/TaskList.tsx:138-142` (`notify(undefined)` removed).
   - **Effect:** After Retry succeeds, the previous "request failed" alert stays until it times out (10 s).
   - **Fix:** Clear the notice only if it is an error (`notify((n) => (n?.error ? undefined : n))`).

6. **Test gaps.**
   - The recurring-toast test runs only in a list view (`Workspace.test.tsx:1491-1525`).
   - Nothing tests completing or undoing inside a smart view: that the view is invalidated and refetched, and that the toast survives the refetch.
   - Nothing tests the tag-view 404, the focus target after actions in views, or the Completed retry path.
   - The SW test covers only `already_handled`, not `handled`/`stale` or the `open` outcome (which must not post a message).
   - Fix: add these cases, with exact request lists as the existing tests do.

7. **The browser-check script finds its origin oddly.**
   - **Where:** `dev/testenv/check-smart-lists.mjs:54-57`.
   - **Effect:** It picks "the first internal IPv4 interface" via `networkInterfaces()`, even though every request is intercepted by `page.route`. That's obscure and crashes if no internal IPv4 interface exists.
   - **Fix:** Use a fixed placeholder origin such as `https://app.example.com` (all routes are fulfilled locally anyway).

8. **Nits.**
   - Leftover blank line in `apps/web/src/OrganizationNav.tsx:239`.
   - New imports are placed above the React imports in `OrganizationNav.tsx:1`, `TaskList.tsx:1-4` and `Workspace.tsx:1-2`, inconsistent with the rest of the files.
   - The Today view renders two "Today" headings (h1 and the h2 section). That's acceptable, but a "Due today" section label would be clearer to screen-reader users.

## Acceptance criteria check

| # | Criterion | Status |
| --- | --- | --- |
| 1 | API client for views, tag tasks, sort and cursor; `invalid_cursor` resets to page 1 with a notice | Met (`api/views.ts`, `Completed.tsx:44-49`) |
| 2 | Sidebar with Today/Tomorrow/Next 7/Inbox/Completed, `aria-current`; tag opens tag view | Met |
| 3 | Overdue section with icon and text; Next 7 grouped by day with "Nothing planned"; Completed shows title, list, time, recurring marker and Load more; list dot and parent context on rows; detail panel reused | Met |
| 4 | Per-device sort; manual hidden in cross-list views (defaults to date) | Met (not user-scoped, MINOR 4) |
| 5 | Polite, dismissible "Next: <date>" toast with Undo on the existing undo path | Met (`role="status"`, Dismiss now shown for undo notices) |
| 6 | Refetch on visible and on SW message; invalidate other views after writes | Functionally met, but the refresh breaks focus and Completed pagination (IMPORTANT 1, 2) |
| 7 | Empty/loading/error states, retry, 404/409 | Mostly met; tag 404 has no recovery (MINOR 1) |
| 8 | a11y/i18n | Strings, labels and headings are fine. Focus after actions fails (IMPORTANT 1) |
| 9 | Tests | Present with exact URL lists; gaps listed in MINOR 6 |
| 10 | Browser check and screenshots | Present; script quirk (MINOR 7) |
| 11 | Report with self-review | Present |

Other checks: profile-zone formatting goes through Temporal (`view-format.ts`), with no `Date` for calendar logic. Server and core are untouched. No secrets, IPs, absolute paths or `file://` links in the diff.

## What I verified

- `git diff origin/main...HEAD` read in full for `apps/web/src`, the tests, the check script and the report. I cross-checked against the brief, `docs/api.md` (sort semantics, view shapes) and `packages/core/src/smart-lists.ts`.
- `nix develop -c pnpm install --frozen-lockfile --offline`: succeeded.
- `nix develop -c pnpm exec vitest run src/Workspace.test.tsx src/api/views.test.ts src/sw/worker.test.ts`: 3 files, 105 tests passed.
- Throwaway repro, in a temporary untracked copy of `Workspace.test.tsx` that I deleted afterwards:
  - Completing a task in Today with two rows, then waiting for the refetch: `document.activeElement` had no `aria-label`, expected `Complete Other task`. **Failed, which confirms IMPORTANT 1.**
  - Focusing a list checkbox, then firing `visibilitychange` (visible) and waiting for the refetch: focus was not restored, expected `Complete Review draft`. **Failed, which confirms IMPORTANT 1.**
- `git diff --check origin/main...HEAD`: clean. The working tree is unchanged apart from the pre-existing untracked evidence file.
- Following the verification policy, I did not rerun the full suite, `nix flake check`, smoke or e2e. `.review-evidence.md` reports quality check PASS (core 459, web 172, server 363).

VERDICT: CHANGES_REQUESTED
