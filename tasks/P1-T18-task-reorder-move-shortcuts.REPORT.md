# P1-T18 implementation report

In a manually sorted list, drag above or below a sibling, press Alt+Up or Alt+Down, or choose Move up or Move down from the row options. The insertion line marks the drop position. In a parent’s detail panel, subtasks stay in sibling order regardless of the outer view. A separate drag handle keeps inline rename text selectable. Date, priority and smart views explain how to enable manual ordering for top-level tasks.

Drag a task onto a different sidebar list, including Inbox. Ctrl-click or Cmd-click task titles to select several parents before dragging. The row list selector also accepts the selection. Undo uses each successful PATCH response's version and restores that task's original list and fractional key. If a write fails after some tasks have moved, the notice reports how many tasks moved and offers Undo for those tasks. Session expiry stops the batch immediately.

N and Q focus Quick Add in the current task view. Smart views default new tasks to Inbox, and briefly confirm the destination, including when a draft specifies another list. Completed shows creation errors beside Quick Add and retains the draft for retry. The shortcuts respect text editing, composition, modifiers and open dialogs.

![Task row options in light mode](screenshots/task-order-light.png)

![Task row options in dark mode](screenshots/task-order-dark.png)

## Verification after review

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Core, server and web typechecks passed. |
| `pnpm lint` | ESLint passed. Prettier reported “All matched files use Prettier code style!” |
| `pnpm --filter @brinketask/web test` | `317 passed (317)`. Removing the Completed submit lock made the same-tick regression test report two writes. With the lock in place it observed one. |
| `pnpm build` | Passed. Vite emitted its bundle-size advisory. |
| `pnpm --filter @brinketask/web audit:a11y` | “Accessibility, contrast and target checks passed in both themes and viewports.” The audit includes the open task order menu. |
| `pnpm exec tsc -p dev/testenv/e2e` | Passed. |
| `pnpm exec playwright test -c dev/testenv/e2e/playwright.config.ts task-order.spec.ts` | “1 passed (4.6s)”. With a fixed clock and isolated PostgreSQL and OIDC, Chromium verified focus after Alt+Down and Alt+Up on a task and a subtask, plus a subtask menu move. It also checked pointer reorder, sidebar move, Undo restoring IDs and keys, and both Quick Add shortcuts. |
| `nix flake check --no-write-lock-file -L` | “all checks passed!” The quality check ran 599 core, 317 web and 450 server tests with throwaway PostgreSQL. Both NixOS VM tests passed. |
| `git diff --check` | Passed for the implementation and report. |

Self-reviewed against `docs/CONVENTIONS.md`, including versioned writes, conflict recovery, deterministic tests, accessible alternatives, catalog strings and repository hygiene. The implementation uses the existing API and database schema. The shared test pod was left alone.

## Spec coverage

| Requirement | Where it is implemented | Test(s) | Status |
| --- | --- | --- | --- |
| §5.1 one folder level, named and colored lists, fixed Inbox | Organization service and OrganizationNav | Organization integration and navigation suites | Done |
| §5.1 per-user tags with unique names and colors, multiple tags per task | Organization service and task detail | Organization and task integration suites | Done |
| §5.1 fractional order for folders and lists with keyboard and pointer alternatives | OrganizationNav and core sort keys | OrganizationNav tests | Done |
| §5.1 fractional task order with keyboard, drag and single-pointer alternatives | TaskList gates top-level reorder on manual list sort. TaskParts orders siblings independently in Detail. | Workspace edge-key, tied-key, conflict and sibling tests from Inbox and Today. Chromium checks task and subtask keyboard focus. | Done |
| §5.1 checklist order with accessible alternatives | TaskParts and checklist endpoints | Workspace checklist reorder tests | Done |
| §5.2 task fields, status and completion time | Detail, Schedule and task service | Workspace and task integration suites | Done |
| §5.2 one child level with independent dates and reminders, inherited list and parent move cascade | Task service moves the parent and children together; TaskList sends parent IDs | Task integration suite and Workspace drop-target test | Done |
| §5.2 optional child completion for one-off parents and child reopening on recurring advance | TaskList and task service | Workspace and task integration suites | Done |
| §5.2 dated children in Today, Tomorrow and Next 7 Days with parent reference | Smart views and TaskList | Views integration suite | Done |
| §5.2 checklist text, checked state and order | TaskParts and task service | Workspace checklist tests and task integration suite | Done |
| §5.2 soft deletion, purge, folder detachment, list notification cancellation and parent cascade | Organization service, task service and trash purge | Organization, task and purge integration suites | Done |
| §5.2 version conflict message and reload | TaskList write handler and optimistic reorder rollback | Workspace conflict and failed-write tests | Done |
| §5.2 token-based notification actions | Notification action service | Scheduler push integration suite | Done |
| §5.2 ten-second Undo on completion and deletion | TaskList and Notices | Workspace action tests | Done |
| §5.2 move by sidebar drag or menu | OrganizationNav, TaskList, OrderMenu and existing detail list selector | Workspace menu focus tests for next row, previous row, empty list and smart view. Chromium covers sidebar move and Undo. | Done |
| §5.7 desktop columns and stacked mobile navigation | Workspace and Detail | Workspace mobile tests and two-viewport accessibility audit | Done |
| §5.7 Today with overdue section, Tomorrow, grouped Next 7 Days, Inbox and chronological Completed with recurring occurrences | Smart views, TaskList and Completed | Views integration and Workspace suites | Done |
| §5.7 tag view | Smart views and TaskList | Workspace tag-view tests | Done |
| §5.7 manual list order by default, date and priority options | TaskList sort preference and manual-order guard | Workspace sort tests and task-order E2E | Done |
| §5.7 Quick Add at top of task views, existing-entity tokens, priority, bounded English dates and dismissible chips | QuickAdd, TaskComposer, CompletedQuickAdd and core parser | Core parser and Workspace tests for destination confirmation, inline errors, retry and same-tick duplicate submission | Done |
| §5.7 search titles, descriptions and checklist, displaying list and date | Search and task search service | Search UI and integration suites | Done |
| §5.7 N and Q focus Quick Add; slash opens search, Escape closes and arrows navigate | Workspace, QuickAdd and TaskList | Workspace shortcut guard tests, search tests and task-order E2E | Done |
| Prototype item 4 list and folder management | OrganizationNav and organization service | OrganizationNav and organization integration suites | Existing management actions done; additional context-menu behavior tracked by P1-T19b under issue #41 |
| Prototype item 5 highlighted destination, single or multiple tasks, Inbox and Undo | OrganizationNav validates the selection. TaskList describes marked tasks and keeps the original position of each successful move. | Workspace tests for target highlight, grouped-row drag ID, partial move and Undo, Undo conflict and session expiry. Chromium covers Inbox. | Done |
| Prototype item 5 blue insertion line and sibling order | task-order, TaskList and TaskParts | Workspace tests for dragleave across children and siblings, independent subtask order and the inline editor. Chromium covers pointer reorder. | Done |
| Prototype item 5 row and detail move alternatives and Alt+Up/Down | OrderMenu, Detail and task-order | Workspace tests for Move up, Move down and Move to list. Chromium checks consecutive keyboard moves and subtask menu focus. The accessibility audit covers the row menu. | Done |
| Prototype item 6 full action menu, range selection, selection bar and bulk actions | P1-T19b owns the extended menu and bulk controls; P1-T18 supplies multi-task move | P1-T18 Workspace batch move test; extended acceptance belongs to P1-T19b | Extended controls tracked by P1-T19b under issue #41 |
