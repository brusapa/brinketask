# Review of PR #53 by Claude Opus 5.5

## Summary

This PR moves the app much closer to the approved `gemini-a-v2` prototype. The sidebar now has icons, counts from `/api/v1/counts`, a search input with a `/` hint, folder and tag icons, and a footer with the theme switch, the user and a Settings gear. The view header shows the date and a compact sort select. Quick Add has the syntax placeholder and the shortcut legend. Sections collapse and show counts, and Overdue gets a "Move to Today" button that reuses the T19b batch and undo logic (moved into `task-batch.ts`). Task rows show a priority-colored checkbox, list, progress, tag and parent metadata, recurrence and reminder icons, relative dates, and exactly one `…` menu. All four screenshot bugs from the brief are fixed, and the `<details>` order menu now lives in the shared task menu. The REPORT has before/after/prototype captures for light, dark and mobile, plus a coverage table.

Most of it works. Two regressions block approval:

1. **The sidebar footer overflows the sidebar in the committed screenshots.**
2. **Task rows in list views no longer announce the due date (and recurrence and reminder icons) to screen readers.**

The brief explicitly says to "keep every … a11y property (… screen-reader names)".

## Findings

### BLOCKING

None.

### IMPORTANT

**1. The sidebar footer is wider than the sidebar, so the Settings gear sits outside it.**
- **Where:** `apps/web/src/Workspace.tsx:405` and `apps/web/src/index.css:118`.
- **Evidence:** In `design/shots/impl/lists-after-light.png` and `lists-after-dark.png` the sidebar is 240 px wide (its right border is at x≈239). The System/Light/Dark control runs from x≈17 to x≈261, and the gear is at x≈243, inside the main pane. The prototype keeps both inside the sidebar.
- **Cause:** `.sidebar footer` is a `grid` with an implicit `auto` column. The user row is a flex item, and its `<p className="truncate">` is `white-space: nowrap`. That makes the row's min-content width (avatar + "Signed in as your account" + gear ≈ 244 px) the minimum width of the grid column. The column grows past the sidebar, and the theme buttons stretch with it.
- **Impact:** It gets worse with longer real names. The gear is now the only way into Settings and Sign out.
- **Fix:**
  - Give the footer a shrinkable track: `@apply mt-auto grid grid-cols-[minmax(0,1fr)] gap-3 border-t pt-4;`, or add `min-w-0` to both footer children.
  - Show just the name, as the prototype does, instead of "Signed in as {name}".
  - The audit's "gear placement" check (`apps/web/scripts/accessibility.mjs`, around line 260) only checks that an `svg` and a `small` exist. Add a geometry assertion: the right edge of `footer` and of the Settings button must be ≤ the right edge of `.sidebar`, at 1280 px in both themes.
- Then regenerate the after screenshots.

**2. Task rows in list views lost the due date (and recurrence and reminder labels) from their accessible name.**
- **Where:** `apps/web/src/TaskList.tsx:951` and `apps/web/src/TaskList.tsx:932`.
- **Before:** The row button's name came from its content, `title + due label`.
- **Now:** In list views (`!view`), `aria-label={row.title}` replaces the content entirely. `aria-describedby` points only at `task-meta-<id>` (list, progress, tags, parent).
- **What is lost:** The `<time>` label and the `Repeat2`/`Bell` `role="img"` labels are no longer in the name or the description. When a row is marked, `aria-describedby` is dropped altogether.
- **Smart views still include them:** there the name is computed from content.
- **Test changes hid this:** two Workspace tests switched from `el.textContent` to `el.getAttribute('aria-label')` (`apps/web/src/Workspace.test.tsx` around lines 2983 and 3182). So the name change was intentional, but nothing replaced the lost information.
- **Fix:** Give the right-hand `<small>` (date, recurrence and reminder) an id. Then use `aria-describedby={'task-meta-' + id + ' task-due-' + id}` in all views, and keep it when the row is marked: `aria-description` and `aria-describedby` can coexist, or append "Selected" to the description text. Add a unit test that asserts `toHaveAccessibleDescription(/Today/)` for a dated row in a list view.

### MINOR

**3. "Move to Today" does nothing useful for tasks that are overdue only because their time has passed today.**
- **Where:** `apps/web/src/TaskList.tsx:864`.
- Per `docs/api.md`, `overdue` also contains "timed tasks earlier today". For those, `setDueDay(today)` sends a PATCH with an unchanged `dueDate`. The task stays in Overdue, but the user still gets "Task updated." and an Undo.
- **Fix:** Pass only `tasks.filter((t) => t.dueDate && t.dueDate < today.toString())`. Or hide or disable the button when that list is empty.

**4. Sidebar counts in the screenshots contradict the rows shown.**
- **Where:** `apps/web/src/audit-fixture.test-data.ts:117-122` and the committed captures.
- The captures show Next 7 Days = 1, although two tasks are due today (`smart.next7` includes today, per `docs/api.md`). They show Planning = 0, although "Review draft" is tagged `# Planning`. They show Inbox = 2, with three top-level Inbox tasks across the views.
- The captures also show Today = 3, while the committed fixture returns `today: 2`. So the captures do not seem to come from the committed fixture.
- **Fix:** Make the fixture counts match the fixture rows, add a code comment, and regenerate the captures with the committed script, so the visual evidence can be reproduced and shows correct counts.

**5. New relative-date branches have no tests.**
- **Where:** `apps/web/src/view-format.ts:47`.
- Nothing covers "Yesterday", the weekday branch (2–6 days ahead), the short-date fallback, or the `overdue` flag driving the red color. Only Today and Tomorrow are covered (`Workspace.test.tsx` around line 1976). The brief lists all of these behaviors.
- **Fix:** Add a unit test for `relativeDue` with an injected `Temporal.Instant`, for −1, 0, 1, 3 and 8 days, plus a pinned case crossing time zones.

**6. The render-time clock is not injectable, and labels go stale overnight.**
- **Where:** `apps/web/src/TaskList.tsx:90` (also `Completed.tsx:100`).
- `Temporal.Now.instant()` runs on every render. `TaskActions` already takes a `clock` prop, so this is inconsistent with the convention of fixed, injected clocks.
- "Today", "Yesterday" and the header date only update on the next re-render, so they are wrong after midnight until something changes.
- **Fix:** Thread a `clock` prop through, or reuse the existing one.

**7. Priority color for medium uses a raw palette class instead of a design token.**
- **Where:** `apps/web/src/TaskList.tsx:916`.
- `border-orange-600` is a raw palette class, while the other priorities use tokens (`border-primary`, `border-destructive`).
- The overdue state also turns the recurrence and bell icons red (line 1007). In the prototype those icons keep their color and only the date turns red.
- **Fix:** Add a `--warning` token and color only the `<time>` element red.

**8. The Quick Add shortcut legend is plain text, not `<kbd>` chips.**
- **Where:** `apps/web/src/QuickAdd.tsx:139`.
- The prototype renders `N`, `/`, `Ctrl/Shift+Click` and `Alt+↑↓` as `<kbd>` chips, and it also has a "Supports today, tomorrow, …" line.
- The legend is also shown at mobile width, where keyboard shortcuts rarely apply.
- **Fix:** Render the keys as `<kbd>` chips, and hide the legend under `max-sm`.

**9. Two controls labelled "Appearance" are shown together on the Settings page.**
- **Where:** `apps/web/src/Workspace.tsx:386`.
- The footer segmented control used to be hidden on Settings (`!settings && <ThemeSelect>`). It is now always shown, so a group and a combobox both named "Appearance" appear at once.
- This is harmless but redundant for screen-reader users.
- **Fix:** Hide the segmented control while Settings is open, or give the two controls different labels.

## Coverage check against the brief

| Brief item | Result |
| --- | --- |
| 1. Sidebar | Done, except the footer overflow (finding 1) |
| 2. Header | Done: title and date, compact sort, Quick Add hint and legend, collapsible sections with counts, Move to Today reusing the T19b logic |
| 3. Rows | Done |
| 4. Screenshot bugs | All fixed: one menu on the selected row, subtask rows have a menu, date column aligned (geometry assertion in the a11y audit), search and Settings no longer centered |
| 5. Mobile | Done: metadata stacks under the title, matching the prototype |
| Process: screenshots and coverage table | Present. One finding: the captures do not seem to come from the committed fixture (finding 4) |
| Keep a11y and screen-reader names | Not met (finding 2) |

## What I verified

- `git diff --stat origin/main...HEAD` and `git log origin/main..HEAD`: 5 commits, 29 files, Conventional Commits.
- `git diff --check origin/main...HEAD`: clean.
- Read every changed source file (`Workspace.tsx`, `OrganizationNav.tsx`, `TaskList.tsx`, `TaskActions.tsx`, `task-batch.ts`, `view-format.ts`, `QuickAdd.tsx`, `Completed.tsx`, `Search.tsx`, `index.css`, the i18n catalog, the a11y audit script, unit and E2E test changes), the brief and the REPORT.
- Checked the counts semantics against `docs/api.md` (`smart.today = overdue + today`, `next7` includes today, Completed intentionally has no badge).
- Confirmed every mutation path calls `countsChanged()` (via `run()`, Quick Add, completed-view Quick Add) or bumps `taskRevision`/`org`, which re-fetch the counts.
- Compared the prototype with the after captures (light, dark and mobile) and with the before captures. Measured the footer overflow from the pixel positions in the after screenshots (finding 1).
- Ran the targeted tests:
  ```
  nix develop -c pnpm exec vitest run src/Workspace.test.tsx -t "collapses the overdue|second Today section|keeps focus on row options|formats pinned"
  ```
  Result: 4 passed, 200 skipped.
- Per the verification policy, I did not re-run the full suite, the nix flake check, smoke or E2E. The evidence file reports the `quality` check and 15 E2E specs passing.

VERDICT: CHANGES_REQUESTED
