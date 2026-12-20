# Task context menus and multi-selection

Project lists, dated smart lists, tag views, completed history and search results expose task actions through the pointer or keyboard. Completed history resolves the current task before editing it. Copy link uses the existing task detail route. The date picker uses the profile time zone and the existing calendar.

The selection bar opens the bulk action menu. In mixed Search results, Complete targets open tasks and Reopen targets completed tasks. Completed history offers Reopen for currently completed tasks. Opening the menu on an earlier occurrence of an active series cannot advance the series.

Requests run sequentially so a parent can snapshot its children's final versions. With “Yes”, a one-off parent completes all its open children in one request. With “No”, selected children complete first. Delete and restore use the parent's cascade. A conflict leaves later tasks eligible for the operation. One Undo reverses successful writes using the returned completion IDs or versions. Move Undo restores the original list and sort key.

The round-one review deferred the extra history refetch when opening a Completed menu and a concurrency pool for independent tasks. Both follow-ups are recorded in [issue #17](https://github.com/brusapa/brinketask/issues/17#issuecomment-7892886854).

![Task menu in the light theme](../design/shots/impl/context-menu-light.png)
![Task menu in the dark theme](../design/shots/impl/context-menu-dark.png)

## Round-one fix verification

| Command | Result |
| --- | --- |
| `pnpm typecheck` | `apps/web typecheck: Done` and `apps/server typecheck: Done` after core. |
| `pnpm lint` | `All matched files use Prettier code style!` |
| `pnpm --filter @brinketask/web test` | `Test Files  16 passed (16)` and `Tests  357 passed (357)`. |
| `pnpm build` | `apps/web build: Done`. Vite reported its 500 kB chunk-size advisory. |
| `pnpm --filter @brinketask/web audit:a11y` | `Accessibility, contrast and target checks passed in both themes and viewports.` Includes Inbox and Search with a menu open. |
| Playwright with the isolated clock harness | `3 passed (17.6s)` covering task order and bulk Undo, smart lists across midnight, and recurrence Skip. |
| `nix flake check --no-write-lock-file -L` | `all checks passed!` Includes 599 core, 357 web and 450 server tests with PostgreSQL, and both NixOS VM checks. |
| `git diff --check` | Passed. |

Self-reviewed against `docs/CONVENTIONS.md`, including versioned writes and inverse operations, an injected Temporal instant for quick dates, exact request sequences, ICU formatting, focus restoration and repository hygiene. The Playwright selectors now distinguish row titles from their task-specific action labels. The shared-pod scenarios were outside this fix run.

## Spec coverage

| Requirement | Where it is implemented | Tests | Status |
| --- | --- | --- | --- |
| §5.2 task fields | Detail, Schedule, TaskParts and TaskActions | Workspace and server task tests | done |
| §5.2 one-level subtasks, inherited list and completion prompt | TaskParts, TaskList, TaskActions and task service | Workspace mixed recurring/one-off completion tests for both prompt answers and parent/child request and Undo order, task-order E2E and server integration tests | done |
| §5.2 dated subtasks with parent reference | Smart view queries and TaskList | Smart-list and accessibility tests | done |
| §5.2 ordered checklist | TaskParts and task service | Workspace and server task tests | done |
| §5.2 soft deletion, cascades, folder removal and purge | TaskActions, organization service, task service and trash purge | Workspace parent/child Delete and restore, task-order E2E, organization and purge integration tests | done |
| §5.2 version conflict, notification actions and timed Undo | TaskActions, Notices, task service and push action routes | Mixed batch conflict and Undo test, push and task integration tests | done |
| §5.2 drag or menu move | TaskList, OrganizationNav and TaskActions share destination eligibility and skip tasks already there | Workspace mixed-destination drag and Inbox-only menu tests, task-order E2E | done |
| §5.7 desktop columns and responsive navigation | Workspace and Detail | Accessibility audit at desktop and mobile widths | done |
| §5.7 Today, Tomorrow, Next 7 Days, Inbox and Completed | TaskList, Completed and view endpoints | Workspace, smart-list integration and completed-history browser tests | done |
| §5.7 tag view | OrganizationNav and task view queries | Workspace and organization integration tests | done |
| §5.7 manual, date and priority sorting | TaskList and shared sort functions | Workspace and core tests | done |
| §5.7 quick add and dismissible date and organization shortcuts | QuickAdd and core parser | Workspace and core parser tests | done |
| §5.7 search across title, description and checklist | Search and server search queries | Search and server integration tests | done |
| §5.7 keyboard shortcuts and arrows | Workspace, TaskList and ActionMenu | Workspace and task-order E2E | done |
| §5.8 system, light and dark themes | Workspace, theme preferences and CSS | Preferences tests and both theme screenshots | done |
| §5.8 blue primary and semantic tokens | Web stylesheet and menu components | Browser audit and screenshots | done |
| §5.8 English ICU catalog and localized formatting | English catalog, CalendarField and view-format | Catalog parsing and single-task success, failure and Undo messages, preference tests | done |
| §5.8 accessibility, keyboard operation and target size | ActionMenu, TaskList and OrganizationNav | jsdom keyboard tests and browser accessibility audit | done |
| §5.8 original task-manager interface | BrinkeTask components and design tokens | Browser screenshots | done |
| Prototype 4 creation controls and list/folder dialogs | Existing separate add controls and organization editor | OrganizationNav tests and browser audit | done |
| Prototype 4 list/folder management via context menu | OrganizationNav opens its existing editor, deletion and reorder actions, including new list in folder | OrganizationNav tests for right-click, Shift+F10, ContextMenu, arrows, Home, End, Escape, and the folder ID in the create request | done |
| Prototype 5 sidebar drop, target highlight and Undo | TaskList drag selection and OrganizationNav drop targets | Workspace and task-order E2E | done |
| Prototype 5 insertion line and reorder | task-order and TaskList | Task-order E2E | done |
| Prototype 5 keyboard reorder and move without dragging | TaskActions, order controls and Detail | Workspace and task-order E2E | done |
| Prototype 6 pointer, ellipsis and keyboard invocation | TaskList row handlers reused by Search and Completed | Workspace, browser audit and task-order E2E | done |
| Prototype 6 date, priority, list, tags, subtask, duplicate, link, complete/reopen and delete | TaskActions and CalendarField use the profile week start, colored priority flags and explicit Cancel controls | Fixed-clock quick dates, endpoint and Cancel tests, Search subtask focus and task-order E2E | done |
| Prototype 6 keyboard navigation and viewport clamping | ActionMenu resolves submenu keys against current items and focuses the menu when all items are disabled | ActionMenu empty-menu, anchor-change and refreshed-item tests, Workspace global shortcut tests and desktop/mobile audit | done |
| Prototype 6 selection gestures, selection bar and bulk actions | TaskList supports Ctrl/Cmd+click, Shift+click, Ctrl/Cmd+Space, Ctrl/Cmd+A and Escape. TaskActions scopes writes to eligible rows | Workspace keyboard toggle and range tests, Search Escape from a row and the selection bar, Completed and mixed Search batches, conflict and reverse Undo, row-removal focus and task-order E2E | done |
