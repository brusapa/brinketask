# P1-T22a visual fidelity report

The sidebar now shows open-task totals from the existing counts endpoint. The earlier dependency report is superseded by [the sidebar counts implementation](P1-T22a0-sidebar-counts.REPORT.md). This pass changes the web client and its tests.

## Today view comparison

Before and after use the same fixed-clock browser fixture on 2 January 2026. It includes an overdue recurring parent, its dated subtask and a second task due today. Desktop captures show the selected parent and detail panel at 1280 × 900. Mobile captures show the list at 390 × 900. The approved prototype has its own sample tasks.

| View | Approved prototype | Before | After |
| --- | --- | --- | --- |
| Light | ![Prototype in light mode](../design/shots/gemini-a-v2-light.png) | ![Previous light Today view](../design/shots/impl/lists-before-light.png) | ![Updated light Today view](../design/shots/impl/lists-after-light.png) |
| Dark | ![Prototype in dark mode](../design/shots/gemini-a-v2-dark.png) | ![Previous dark Today view](../design/shots/impl/lists-before-dark.png) | ![Updated dark Today view](../design/shots/impl/lists-after-dark.png) |
| Mobile | ![Prototype on mobile](../design/shots/gemini-a-v2-mobile.png) | ![Previous mobile Today view](../design/shots/impl/lists-before-mobile.png) | ![Updated mobile Today view](../design/shots/impl/lists-after-mobile.png) |

Compared with the prototype, the app retains its time-zone notice, manual reorder guidance and editable detail panel. In the mobile list, metadata wraps below the title and the task menu stays at the trailing edge.

## Verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Passed for core, server and web |
| `pnpm lint` | `All matched files use Prettier code style!` |
| `pnpm -r test` | Core 600 passed, web 359 passed, server 257 passed and 198 skipped without a database |
| `pnpm build` | Passed with a Vite chunk-size warning |
| `pnpm --filter @brinketask/web audit:a11y` | `Accessibility, contrast and target checks passed in both themes and viewports.` |
| `nix flake check` | `all checks passed!` Includes the PostgreSQL integration suite and NixOS VM checks |
| `dev/testenv/e2e.sh` | `15 passed (46.1s)` and `All end-to-end checks passed.` |
| `git diff --check` | Passed |

## Coverage of the prototype and SPEC §§5.7–5.8

| Requirement | Implementation | Verification | Status |
| --- | --- | --- | --- |
| Today, Tomorrow, Next 7 Days and Inbox icons and open-task totals | OrganizationNav renders the counts loaded by Workspace | Counts integration tests, workspace navigation and browser audit | Implemented |
| Completed icon and completion history grouped by completion date, including recurring occurrences | OrganizationNav and Completed | Workspace and smart-list E2E tests | Intentionally different for the badge. Completed shows history and has no open-task total in the counts contract. |
| Leading search input with slash hint and shortcut | Workspace opens Search and restores focus on close | Browser audit checks text alignment and keyboard focus | Implemented |
| Folder icons, colored list dots, tag icons, list and tag counts, tag filtering | OrganizationNav and TaskList | OrganizationNav tests, browser audit and organization E2E flows | Implemented |
| System, Light and Dark segmented selector and system preference | Workspace footer and theme handling | Browser audit switches theme and restores System | Implemented |
| Initials, name, zone, clock-format hint, Settings gear and Account sign out | Workspace sidebar footer and Settings account section | Browser audit checks gear placement, login E2E signs out | Implemented |
| Header title, current local date, compact sort by manual order, date or priority | TaskList and Completed | Workspace preference and order tests, task-order E2E | Implemented. Manual ordering applies to individual lists. |
| Quick Add input, inline syntax hints and dismissible parser chips for existing tags, priorities, lists and English dates | QuickAdd and core quick-add parser | Core parser, Workspace and E2E tests | Implemented |
| Shortcut legend, N/Q, slash, Escape, arrows, modified clicks and Alt-arrow reorder | QuickAdd, Workspace and TaskList | Workspace keyboard, range-selection and reorder tests | Implemented |
| Overdue and dated sections with counts and collapse, Today plus overdue, Next 7 Days grouped by day | TaskList smart-list groups | Workspace collapse regression, smart-list E2E and browser audit | Implemented |
| Move to Today for overdue rows with undo and partial-failure handling | TaskList uses shared per-task batch actions | Workspace bulk-date regression and batch conflict tests | Implemented |
| Priority-colored checkbox, title and selected highlight | TaskList row and semantic theme styles | Selected parent captures, browser contrast and target checks | Implemented |
| List dot and name, subtask and checklist progress, tag chips and parent title | TaskList row metadata | Seeded Today comparison and Workspace parent navigation tests | Implemented |
| Recurrence, reminder, relative day, preferred time and red overdue date | TaskList and view-format | Today captures, browser audit and profile format tests | Implemented |
| Exactly one menu on selected rows, subtask menu and aligned date and action columns | TaskActions and TaskList | Workspace menu tests and browser geometry assertions for Today | Implemented |
| Desktop sidebar, list and detail, with stacked navigation on mobile | Workspace responsive layout | Three side-by-side comparisons above and browser audit at both widths | Implemented |
| Search title, description and checklist, with list and date in results | Existing search service and Search dialog | Search unit tests, browser audit and E2E | Implemented |
| Blue primary, semantic colors, English ICU strings and preference-aware formatting | Theme tokens, English catalog and view-format | Catalog and preference tests, light and dark captures | Implemented |
| Keyboard navigation, named controls, focus restoration, targets of at least 24 px and zero serious or critical axe findings | Workspace, TaskList, TaskActions and Search | Accessibility audit in light and dark at desktop and mobile widths, keyboard tests | Implemented |
| Approved visual reference and original assets | Existing shadcn components, Lucide icons and app tokens | Prototype opened in Chromium and compared with the seeded captures | Implemented |
