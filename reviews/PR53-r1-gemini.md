# Review of PR #53 by Gemini

## Summary

PR #53 makes strong progress toward bringing the workspace sidebar, view headers, Quick Add, and task rows in line with the approved `gemini-a-v2` prototype, and cleanly fixes all three screenshot bugs from the brief (duplicate menu buttons on selected rows, missing menu button and misaligned date column on Today subtasks, and centered sidebar Search/Settings controls).

However, inspecting the committed screenshots side-by-side with the prototype and auditing the code uncovered one **blocking** visual layout bug (the sidebar footer overflows 20 px into the main column in both light and dark desktop views) and four **important** issues covering screen-reader regression on non-smart list rows, keyboard focus loss on `Move to Today`, `Move to Today` leaving timed overdue tasks overdue, and fixture/test coverage gaps for sidebar counts and relative due dates.

## Findings

### BLOCKING

1. **Sidebar footer overflows past the sidebar border into the main task column (`apps/web/src/index.css:101-120`, `apps/web/src/Workspace.tsx:377-429`)**
   - `.sidebar` is fixed at `w-60 px-4` (`240px` outer width, `208px` inner width), while `.sidebar footer` uses `@apply mt-auto grid gap-3 border-t pt-4` with an implicit `minmax(auto, 1fr)` single column.
   - Inside `<footer>`, the user/settings flex row (`apps/web/src/Workspace.tsx:396`) lacks `min-w-0`, and the `<small>` time-zone/clock line (`apps/web/src/Workspace.tsx:411-413`) lacks `block truncate`. As a result, the grid track stretches to the untruncated `min-content` width of `"Signed in as your account"` plus avatar and gear button, pushing both the `System | Light | Dark` segmented control and the Settings gear button across the right border into the task-list pane.
   - Measured directly on the committed `1280×900` screenshots (`design/shots/impl/lists-after-light.png` and `design/shots/impl/lists-after-dark.png`): the sidebar right border is at `x = 239`, the theme switcher extends to `x = 260` (**20 px overflow**), and the Settings gear icon extends to `x = 249` (**9 px overflow**). Longer display names, emails, or IANA time zones (e.g., `America/Argentina/Buenos_Aires · 24-hour clock`) overflow even further.
   - **Fix:** Use `grid-cols-1` (or `flex flex-col`) on `.sidebar footer` (`apps/web/src/index.css:118`), add `min-w-0` on the theme switcher (`apps/web/src/Workspace.tsx:380`) and user/settings row (`apps/web/src/Workspace.tsx:396`), and add `block truncate` on the `<small>` line (`apps/web/src/Workspace.tsx:411`). Add a bounding-box assertion in `apps/web/scripts/accessibility.mjs` ensuring every footer control stays within `sidebar.getBoundingClientRect().right`, and regenerate the desktop screenshots.

### IMPORTANT

2. **Screen-reader regression in Inbox and custom list views: due date, recurrence, and reminder indicators are hidden (`apps/web/src/TaskList.tsx:907-995`)**
   - In non-smart list views (`!view`), `aria-label={view ? undefined : row.title}` (`apps/web/src/TaskList.tsx:923`) overrides the row button's accessible name to only the title. `aria-describedby` (`apps/web/src/TaskList.tsx:911-913`) only references `task-meta-${row.id}` (the left metadata line), completely omitting the trailing `<small>` (`apps/web/src/TaskList.tsx:971-994`) containing the recurrence icon, reminder bell, and due `<time>`. Furthermore, when a row is marked (`marked.includes(row.id)`), `aria-describedby` is cleared to `undefined`.
   - Before this PR, the button had no `aria-label`, so assistive technology announced the due date with the task title. Now screen-reader users in Inbox and project lists hear no due date, overdue date, recurrence, or reminder status on task rows.
   - **Fix:** Add an `id={'task-due-' + row.id}` to the trailing `<small>` (when it has content) and include both `task-meta-${row.id}` and `task-due-${row.id}` in `aria-describedby` whenever `!view` (without dropping it when a row is marked). Add a test in `apps/web/src/Workspace.test.tsx` asserting accessible description includes due date, recurrence, and reminders in Inbox.

3. **Keyboard focus drops to `document.body` after activating `Move to Today` (`apps/web/src/TaskList.tsx:851-863`)**
   - Activating `Move to Today` disables the button (`disabled={busy || refreshing}`), and once all overdue tasks are moved, `tasks.length > 0` becomes `false` and unmounts the button.
   - Unlike `TaskActions`'s `changed` handler (`apps/web/src/TaskList.tsx:1093-1100`), `Move to Today`'s `changed: () => setMarked([])` (`apps/web/src/TaskList.tsx:859`) never assigns `moveFocus.current`, so keyboard focus is lost to `document.body`.
   - **Fix:** Set `moveFocus.current = listFocusTarget` (or focus the Overdue section heading / first remaining Today task) when `Move to Today` runs, and assert focus restoration in the `Move to Today` test in `apps/web/src/Workspace.test.tsx:3786-3810`.

4. **`Move to Today` leaves timed overdue tasks in Overdue and sends a no-op PATCH for tasks due earlier today (`apps/web/src/task-batch.ts:78-82`, `apps/web/src/TaskList.tsx:856-862`)**
   - `setDueDay(today.toString())` sends `{ dueDate: today, dateKind: task.dateKind === 'none' ? 'allday' : task.dateKind }`, preserving `dateKind: 'datetime'` and `dueTime`.
   - Per `classifyTaskForSmartList` (`packages/core/src/smart-lists.ts:183-185`), a timed task is classified as `'overdue'` whenever `dueInstant < now`, even when `civilDay === today`. Consequently:
     - A timed task from a previous day whose `dueTime` is earlier than `now` (e.g., yesterday `09:30` when `now` is `12:00`) is patched to today `09:30`, reports `"Task updated."`, and remains in Overdue.
     - A timed task already due earlier today (`today` `09:30` at `12:00`) receives a no-op PATCH that bumps `version`, reports `"Task updated."`, and stays in Overdue.
     - A pinned-zone datetime task whose local date in `task.timeZone` differs from `today` in `profile.timeZone` can even land on Tomorrow when its `dueDate` is set to the profile's `today`.
   - **Fix:** When rescheduling overdue tasks via `Move to Today`, check whether keeping the task's time would still classify as `'overdue'` (or land off `today` in `profile.timeZone`) and either convert such tasks to all-day today (`{ dateKind: 'allday', dueDate: today, dueTime: null, timeZone: null }`, restoring all four fields on Undo) or handle timed overdue rows explicitly. Add a fixed-clock regression test covering timed overdue tasks (both prior day and earlier today).

5. **Committed screenshots violate counts/overdue invariants, and sidebar counts & `relativeDue` lack frontend test coverage (`design/shots/impl/lists-after-{light,dark,mobile}.png`, `tasks/P1-T22a-visual-fidelity-lists.REPORT.md:10-25`, `apps/web/src/Workspace.test.tsx`, `apps/web/src/view-format.ts:47-71`)**
   - In `design/shots/impl/lists-after-{light,dark}.png`:
     - The sidebar displays `Planning 0` even though `Review draft` (open, in Overdue) visibly shows `# Planning` and has `Planning` checked in the Task details panel.
     - `Review outline` shows `Today, 09:30` in red (overdue) inside the `Today · 02/01/2026` section rather than `Overdue`, because the screenshot fixture placed a past-due timed task in `today[]` instead of `overdue[]`.
   - There are no web tests verifying that `OrganizationNav` renders loaded smart/list/tag counts (and omits counts on `Completed` and folders) or that `Workspace` refreshes `/api/v1/counts` after task mutations (`apps/web/src/Workspace.test.tsx:109-114` only mocks zero counts). Likewise, `relativeDue` (`apps/web/src/view-format.ts:47-71`) has no tests covering `Yesterday`, weekday names (`days > 1 && days < 7`), short-date fallback (`days < -1` / `days >= 7`), or the `overdue` boolean. The coverage table in `tasks/P1-T22a-visual-fidelity-lists.REPORT.md:33` overstates verification by citing "workspace navigation and browser audit" for counts.
   - **Fix:** Align the screenshot capture fixture with real server invariants (`Planning: 1`, and either move `Review outline` to a future time on 2 Jan such as `14:30` or place it in `overdue[]`), regenerate `lists-after-{light,dark,mobile}.png`, and add unit tests for sidebar counts rendering/refresh in `apps/web/src/Workspace.test.tsx` and for all `relativeDue` branches.

### MINOR

6. **Clicking the already-selected theme button sends a redundant `PATCH /api/v1/me` (`apps/web/src/Workspace.tsx:388`)**
   - `onClick={() => void save({ theme })}` fires a network `PATCH` even when `profile.theme === theme`, unnecessarily bumping `version`.
   - **Fix:** Guard with `if (profile.theme !== theme) void save({ theme });`.

7. **Raw Unicode symbols and empty trailing `<small>` in task rows (`apps/web/src/TaskList.tsx:944-994`)**
   - `↳` (`apps/web/src/TaskList.tsx:946`) and `☑` (`apps/web/src/TaskList.tsx:954`) lack `aria-hidden="true"` (unlike the parent indicator at line 967), and `title` on `<span>` is not reliably read by screen readers.
   - The trailing `<small>` (`apps/web/src/TaskList.tsx:971-994`) renders even when a task has no `rrule`, no `reminders`, and no `dueDate`, creating an empty flex child (and extra vertical spacing under `max-sm:flex-col`).
   - **Fix:** Wrap `↳` and `☑` in `<span aria-hidden="true">` paired with `<span className="sr-only">` labels for `detail.subtasks`/`detail.checklist`, and conditionally render the trailing `<small>` only when `row.rrule || row.reminders.length > 0 || row.dueDate`.

8. **Sidebar counts hidden from screen readers (`apps/web/src/OrganizationNav.tsx:277-281,495-499`)**
   - Putting `aria-hidden="true"` on the count `<small>` hides open-task totals from assistive technology completely.
   - **Fix:** Keep accessible button names concise while exposing loaded counts via `aria-description` (or `aria-describedby`).

9. **Stale sidebar counts after external `404 not_found` prune in normal list views (`apps/web/src/TaskList.tsx:319-329`)**
   - When a mutation receives `404 not_found` in a normal list (`!view && !search`), `run` prunes the task from `rows` without calling `countsChanged?.()`, leaving the sidebar count stale by one until another mutation occurs.
   - **Fix:** Call `countsChanged?.()` in the `not_found` prune branch (`apps/web/src/TaskList.tsx:320`).

10. **Small visual and polish discrepancies against the approved prototype (`apps/web/src/TaskList.tsx:853,901`, `apps/web/src/Completed.tsx:98-103`, `apps/web/src/Workspace.tsx:401-406,505-508`, `apps/web/src/QuickAdd.tsx:139`)**
    - `Move to Today` (`apps/web/src/TaskList.tsx:853`) uses plain foreground `variant="ghost"` instead of `text-primary` as in the prototype.
    - `Completed.tsx:98-103` renders the date subtitle without the weekday (`02/01/2026`), whereas `TaskList.tsx:761` includes it (`Friday, 02/01/2026`).
    - `Settings > Account` (`apps/web/src/Workspace.tsx:505-508`) renders an unstyled `<section>` without the `grid gap-3 rounded-lg border p-5` card styling used by every other section in `apps/web/src/Settings.tsx` (and omits user identity next to Sign out).
    - `QuickAdd.tsx:139` displays desktop keyboard shortcuts (`Ctrl/Shift+Click`, `Alt+↑↓`) on 390 px mobile viewports (`max-sm:hidden` would match `gemini-a-v2-mobile.png`).
    - `Workspace.tsx:401-406` calls `name.split(/\s+/)` without `.trim()`, so leading whitespace yields one initial instead of two.
    - `TaskList.tsx:901` uses a raw Tailwind color (`border-orange-600`) for Medium priority instead of a semantic design token (with a dark-mode contrast adjustment).

## What I Verified

- Inspected full PR diff (`git diff origin/main...HEAD`) across all 29 changed files, `tasks/P1-T22a-visual-fidelity-lists.md`, `tasks/P1-T22a-visual-fidelity-lists.REPORT.md`, `SPEC-MVP.md` §§5.7–5.8, `docs/CONVENTIONS.md`, `design/ui-decisions.md`, `design/proposals/gemini-a-v2/{NOTES.md,index.html}`, and `.review-evidence.md` (which records `nix build .#checks.x86_64-linux.quality` PASS and clean checks).
- Visually compared all 9 screenshots side by side at high resolution: `design/shots/gemini-a-v2-{light,dark,mobile}.png` vs `design/shots/impl/lists-{before,after}-{light,dark,mobile}.png`.
- `git diff --check origin/main...HEAD` — clean (exit 0).
- Diff hygiene scan (`git diff origin/main...HEAD | grep -n -E "file://|/home/|/Users/|192\.168\.|10\.[0-9]+\.[0-9]+\.|172\.(1[6-9]|2[0-9]|3[01])\.|@[a-zA-Z0-9.-]+\.(com|org|net|io|dev)"`) — clean (no matches).
- Targeted PNG pixel measurement on `design/shots/impl/lists-after-light.png` and `design/shots/impl/lists-after-dark.png` (via `python3`) — confirmed sidebar divider at `x = 239`, theme switcher rightmost pixel at `x = 260` (+20 px overflow), and Settings gear rightmost pixel at `x = 249` (+9 px overflow) in both light and dark modes.
- Targeted `Temporal.PlainDate` check (via `node` v26 native Temporal) — confirmed `PlainDate.prototype.until(pd).days` and `toLocaleString('en', { weekday: 'short' })` values across `-2..+7` day offsets.
- `git status -s` — confirmed no tracked files were modified.

VERDICT: CHANGES_REQUESTED
