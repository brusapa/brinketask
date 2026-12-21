# P1-T22a visual fidelity report

The sidebar now shows open-task totals from the existing counts endpoint. The earlier dependency report is superseded by [the sidebar counts implementation](P1-T22a0-sidebar-counts.REPORT.md). This pass changes the web client and its tests.

## Today view comparison

The before and after captures show the Today view on 2 January 2026. The revised fixture uses noon UTC and moves the subtask to 14:30 so it belongs in Today. “Review draft” is overdue and tagged Planning. Its subtask, a second task due today, and a task due tomorrow produce three Next 7 Days rows. Inbox has three top-level rows. Desktop captures show the selected parent and detail panel at 1280 × 900. Mobile captures show the list at 390 × 900. The approved prototype has its own sample tasks.

| View | Approved prototype | Before | After |
| --- | --- | --- | --- |
| Light | ![Prototype in light mode](../design/shots/gemini-a-v2-light.png) | ![Previous light Today view](../design/shots/impl/lists-before-light.png) | ![Updated light Today view](../design/shots/impl/lists-after-light.png) |
| Dark | ![Prototype in dark mode](../design/shots/gemini-a-v2-dark.png) | ![Previous dark Today view](../design/shots/impl/lists-before-dark.png) | ![Updated dark Today view](../design/shots/impl/lists-after-dark.png) |
| Mobile | ![Prototype on mobile](../design/shots/gemini-a-v2-mobile.png) | ![Previous mobile Today view](../design/shots/impl/lists-before-mobile.png) | ![Updated mobile Today view](../design/shots/impl/lists-after-mobile.png) |

Compared with the prototype, the app retains its time-zone notice, manual reorder guidance and editable detail panel. In the mobile list, metadata wraps below the title and the task menu stays at the trailing edge.

## Review fixes and verification

The desktop audit measures the sidebar edge against the footer and every footer button in both themes. The screenshot command below runs a local Vite preview with a fixed clock and mocked API responses.

Move to Today compares each overdue task’s civil day in the profile zone. A prior-day timed task becomes all-day today. The API requires all-day reminders for that date type, so the move preserves each offset reminder’s local time and number of days before the due day. Undo restores the original date type, date, time, zone and offsets using the version returned by the move. When only elapsed times from today remain, the action disappears. Keyboard focus returns to the list heading.

The list and Completed headers share a profile-zone date. The display clock refreshes every minute while visible and when the page becomes visible again. Task descriptions retain their metadata, schedule and selection state. Sidebar counts have accessible descriptions and refresh after a successful mutation or a missing-task prune.

| Command for this revision | Result |
| --- | --- |
| `pnpm typecheck` | Core, server and web passed |
| `pnpm lint` and `pnpm exec prettier --check .` | `All matched files use Prettier code style!` |
| `pnpm --filter @brinketask/web test` | `16 passed (16)` test files, `365 passed (365)` tests |
| `pnpm build` | Core, server and web built. Vite reported the existing chunk-size warning. |
| `LISTS_SCREENSHOTS=1 pnpm --filter @brinketask/web audit:a11y` | `Accessibility, contrast and target checks passed in both themes and viewports.` Regenerated all three after captures. |
| `git diff --check` | Passed |

The counts-refresh and Move to Today tests each failed when their respective update and eligibility check were removed or relaxed, then passed with the fixes restored. The E2E suite and shared pod were outside this revision’s verification scope. The original implementation recorded 600 core tests passed, 359 web tests passed, 257 server tests passed with 198 skipped without a database, a passing flake check, and 15 passing E2E tests. E2E references below describe that earlier run.

## Coverage of the prototype and SPEC §§5.7–5.8

| Requirement | Implementation | Verification | Status |
| --- | --- | --- | --- |
| Today, Tomorrow, Next 7 Days and Inbox icons and open-task totals | OrganizationNav renders the counts loaded by Workspace | Workspace jsdom test checks each loaded badge and description, then checks a fresh counts response after Quick Add | Implemented |
| Completed icon and completion history grouped by completion date, including recurring occurrences | OrganizationNav and Completed | Workspace and smart-list E2E tests | Intentionally different for the badge. Completed shows history and has no open-task total in the counts contract. |
| Leading search input with slash hint and shortcut | Workspace opens Search and restores focus on close | Browser audit checks text alignment and keyboard focus | Implemented |
| Folder icons, colored list dots, tag icons, list and tag counts, tag filtering | OrganizationNav and TaskList | Workspace jsdom test checks list and tag totals and the absence of folder and Completed badges. Browser audit opens the project and tag views. | Implemented |
| System, Light and Dark segmented selector and system preference | Workspace footer and theme handling | Browser audit switches theme and restores System. Workspace test checks the active choice sends no PATCH and Settings has one Appearance control. | Implemented |
| Initials, name, zone, clock-format hint, Settings gear and Account sign out | Workspace sidebar footer and Settings account section | Desktop browser audit measures footer and button bounds in both themes. App tests display the account name and sign out. | Implemented |
| Header title, current local date, compact sort by manual order, date or priority | TaskList and Completed | Workspace preference and order tests, task-order E2E | Implemented. Manual ordering applies to individual lists. |
| Quick Add input, inline syntax hints and dismissible parser chips for existing tags, priorities, lists and English dates | QuickAdd and core quick-add parser | Core parser, Workspace and E2E tests | Implemented |
| Shortcut legend, N/Q, slash, Escape, arrows, modified clicks and Alt-arrow reorder | QuickAdd, Workspace and TaskList | Workspace keyboard, range-selection and reorder tests | Implemented |
| Overdue and dated sections with counts and collapse, Today plus overdue, Next 7 Days grouped by day | TaskList smart-list groups | Workspace collapse regression, smart-list E2E and browser audit | Implemented |
| Move to Today for overdue rows with undo and partial-failure handling | TaskList uses shared per-task batch actions | Fixed-clock Workspace tests check profile-day eligibility, exact PATCH and Undo bodies for pinned and floating times, focus, and partial-batch handling | Implemented |
| Priority-colored checkbox, title and selected highlight | TaskList row and semantic theme styles | Selected parent captures, browser contrast and target checks | Implemented |
| List dot and name, subtask and checklist progress, tag chips and parent title | TaskList row metadata | Seeded Today comparison and Workspace parent navigation tests | Implemented |
| Recurrence, reminder, relative day, preferred time and red overdue date | TaskList and view-format | Fixed-clock relativeDue tests cover Yesterday through the short-date fallback, overdue flags and a zone boundary. Inbox tests check the description before and after marking a task. | Implemented |
| Exactly one menu on selected rows, subtask menu and aligned date and action columns | TaskActions and TaskList | Workspace menu tests and browser geometry assertions for Today | Implemented |
| Desktop sidebar, list and detail, with stacked navigation on mobile | Workspace responsive layout | Three side-by-side comparisons above and browser audit at both widths | Implemented |
| Search title, description and checklist, with list and date in results | Existing search service and Search dialog | Search unit tests, browser audit and E2E | Implemented |
| Blue primary, semantic colors, English ICU strings and preference-aware formatting | Theme tokens, English catalog and view-format | Catalog and preference tests, light and dark captures | Implemented |
| Keyboard navigation, named controls, focus restoration, targets of at least 24 px and zero serious or critical axe findings | Workspace, TaskList, TaskActions and Search | Accessibility audit in light and dark at desktop and mobile widths, keyboard tests | Implemented |
| Approved visual reference and original assets | Existing shadcn components, Lucide icons and app tokens | Prototype opened in Chromium and compared with the seeded captures | Implemented |
