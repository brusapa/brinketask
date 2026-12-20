# Task context menus and multi-selection

Project lists, dated smart lists, tag views, completed history and search results expose task actions through the pointer or keyboard. Completed history resolves the current task before editing it. Copy link uses the existing task detail route. The date picker uses the profile time zone and the existing calendar.

The selection bar opens the bulk action menu. Requests run sequentially, with one Undo for successful writes in reverse order. A conflict contributes to the failure count and leaves later tasks eligible for the operation. Completion Undo uses the returned occurrence identifier. Move Undo restores the original list and sort key.

![Task menu in the light theme](../design/shots/impl/context-menu-light.png)
![Task menu in the dark theme](../design/shots/impl/context-menu-dark.png)

## Verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Core, server and web passed. |
| `pnpm lint` | ESLint passed. “All matched files use Prettier code style!” |
| `pnpm -r test` | 599 core, 333 web and 257 server tests passed. The local run skipped 193 database tests. |
| `pnpm build` | Passed. Vite reported its large-chunk advisory. |
| `pnpm --filter @brinketask/web audit:a11y` | “Accessibility, contrast and target checks passed in both themes and viewports.” Includes Inbox and search with a task menu open. |
| `pnpm exec playwright test -c dev/testenv/e2e/playwright.config.ts task-order.spec.ts` | One isolated fixed-clock browser scenario passed, including move, complete and delete with batch Undo, duplicate and reopen. |
| `nix flake check -L` | “all checks passed!” Includes 450 server tests with PostgreSQL and both NixOS VM checks. |
| `git diff --check` | Passed. |

Self-reviewed against `docs/CONVENTIONS.md`, including versioned writes, client-generated duplicate IDs, Temporal calendar operations, catalog coverage, focus restoration, deterministic assertions and repository hygiene. The implementation and tests are committed on the requested branch. Independent pre-merge review is pending.

## Spec coverage

| Requirement | Where it is implemented | Tests | Status |
| --- | --- | --- | --- |
| §5.2 task fields | Detail, Schedule, TaskParts and TaskActions | Workspace and server task tests | done |
| §5.2 one-level subtasks, inherited list and completion prompt | TaskParts, TaskList, TaskActions and task service | Workspace, task-order E2E and server integration tests | done |
| §5.2 dated subtasks with parent reference | Smart view queries and TaskList | Smart-list and accessibility tests | done |
| §5.2 ordered checklist | TaskParts and task service | Workspace and server task tests | done |
| §5.2 soft deletion, cascades, folder removal and purge | TaskActions, organization service, task service and trash purge | Task-order E2E, organization and purge integration tests | done |
| §5.2 version conflict, notification actions and timed Undo | TaskActions, Notices, task service and push action routes | Mixed batch conflict and Undo test, push and task integration tests | done |
| §5.2 drag or menu move | TaskList, OrganizationNav and TaskActions | Task-order E2E | done |
| §5.7 desktop columns and responsive navigation | Workspace and Detail | Accessibility audit at desktop and mobile widths | done |
| §5.7 Today, Tomorrow, Next 7 Days, Inbox and Completed | TaskList, Completed and view endpoints | Workspace, smart-list integration and completed-history browser tests | done |
| §5.7 tag view | OrganizationNav and task view queries | Workspace and organization integration tests | done |
| §5.7 manual, date and priority sorting | TaskList and shared sort functions | Workspace and core tests | done |
| §5.7 quick add and dismissible date and organization shortcuts | QuickAdd and core parser | Workspace and core parser tests | done |
| §5.7 search across title, description and checklist | Search and server search queries | Search and server integration tests | done |
| §5.7 keyboard shortcuts and arrows | Workspace, TaskList and ActionMenu | Workspace and task-order E2E | done |
| §5.8 system, light and dark themes | Workspace, theme preferences and CSS | Preferences tests and both theme screenshots | done |
| §5.8 blue primary and semantic tokens | Web stylesheet and menu components | Browser audit and screenshots | done |
| §5.8 English ICU catalog and localized formatting | English catalog, CalendarField and view-format | Catalog and preference tests | done |
| §5.8 accessibility, keyboard operation and target size | ActionMenu, TaskList and OrganizationNav | jsdom keyboard tests and browser accessibility audit | done |
| §5.8 original task-manager interface | BrinkeTask components and design tokens | Browser screenshots | done |
| Prototype 4 creation controls and list/folder dialogs | Existing separate add controls and organization editor | OrganizationNav tests and browser audit | done |
| Prototype 4 list/folder management via context menu | OrganizationNav opens its existing editor, deletion and reorder actions, including new list in folder | OrganizationNav tests and browser audit | done |
| Prototype 5 sidebar drop, target highlight and Undo | TaskList drag selection and OrganizationNav drop targets | Workspace and task-order E2E | done |
| Prototype 5 insertion line and reorder | task-order and TaskList | Task-order E2E | done |
| Prototype 5 keyboard reorder and move without dragging | TaskActions, order controls and Detail | Workspace and task-order E2E | done |
| Prototype 6 pointer, ellipsis and keyboard invocation | TaskList row handlers reused by Search and Completed | Workspace, browser audit and task-order E2E | done |
| Prototype 6 date, priority, list, tags, subtask, duplicate, link, complete/reopen and delete | TaskActions and CalendarField | Workspace menu action tests and task-order E2E | done |
| Prototype 6 keyboard navigation and viewport clamping | ActionMenu focus and placement | Workspace keyboard tests and desktop/mobile audit | done |
| Prototype 6 selection gestures, selection bar and bulk actions | TaskList and TaskActions | Workspace range, conflict and batch Undo tests and task-order E2E | done |
