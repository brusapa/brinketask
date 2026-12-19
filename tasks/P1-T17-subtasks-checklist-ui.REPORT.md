# P1-T17 — Subtasks and checklist items in task details

Subtasks appear as task cards with an editable title, priority, date and reminders. The chevron opens the child's own detail panel and the breadcrumb opens its parent. Checklist rows have a progress bar, inline editing, a drag handle, keyboard moves and visible move buttons. Delete Undo restores a subtask by its deleted version. Checklist Undo restores the original text and checked state. It reads the current checklist and reuses the old sort key if available. If another item has taken that position, the server appends the restored item.

Merge PR #45 (T19a) before PR #46. Reopening a previously completed subtask after reload uses the server endpoint introduced by PR #45.

## Verification after PR #46 review

- `pnpm typecheck`, `pnpm lint`, `pnpm --filter @brinketask/web test`, and `pnpm build` passed. The web suite reported `292 passed (292)`.
- `pnpm --filter @brinketask/web audit:a11y` reported `Accessibility, contrast and target checks passed in both themes and viewports.` The browser audit measured the drag handles and inspected the open checklist options and child breadcrumb at desktop and mobile widths. The screenshots below show the production build with the same audit fixture.
- `nix flake check --no-write-lock-file -L` reported `all checks passed!` with 596 core, 292 web and 418 server tests, including PostgreSQL integration and both NixOS VM checks.
- Workspace regressions cover missing children in list and smart views, mobile Escape and menu blur, focus after deleting middle, last and only items, create-ID retries and Undo after a sort-key collision. Self-review against `AGENTS.md` and `docs/CONVENTIONS.md` included negative controls for focus, retries and checklist Undo, a diff hygiene scan and `git diff --check`.

## Earlier implementation verification

- Development-shell checks passed: `pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build`, and the Playwright TypeScript check. Vitest passed 596 core, 279 web and 247 server tests without a database URL.
- `nix flake check --no-write-lock-file -L` passed, including all 418 server tests with PostgreSQL and both NixOS VM tests. Final output: `all checks passed!`
- The browser accessibility audit reported: `Accessibility, contrast and target checks passed in both themes and viewports.`
- The fixed-clock Chromium test in `dev/testenv/e2e/tasks-detail.spec.ts` exercised editing a dated child with a reminder, completing, reopening, deleting and restoring it. It exercised checklist editing, all three reorder controls, Undo and reload. Output: `1 passed (8.5s)`.
- A second Chromium run used a disposable copy with the T19a server changes. It completed a child, reloaded the page, then required a successful response from the reopen endpoint before continuing. Output: `1 passed (7.0s)`. The T17 base lacks that endpoint.
- The workspace tests held a reorder request open to inspect the optimistic state, then returned either a server failure or a conflict and asserted the resulting order and accessible alert. The database regression changes a sibling while the item's own version remains current.
- Cross-review prompted fixes for focus after keyboard and menu moves, inline rename focus, retaining an unsuccessful add, and keeping a parent open across smart-view refreshes. The Chromium flow checks focus after reordering. Workspace tests exercise the breadcrumb refresh, restoring a deleted child into Today, and failed-add retry. Gemini approved the fixes in the third review round.
- Reviewed the change against `docs/CONVENTIONS.md`, including version checks under the existing task lock, localization, accessible controls, clock use, frozen directories and diff hygiene.

![Task details with subtasks and checklist in light mode](../design/shots/impl/task-parts-light.png)

![Task details with subtasks and checklist in dark mode](../design/shots/impl/task-parts-dark.png)

## SPEC coverage

The table covers the task-detail requirements and their existing server behavior. The release-wide context in the brief also names sidebar organization, task dragging between lists, task context menus and multi-selection. The project assigns those features to its organization work and the separate P1-T18 and P1-T19b briefs.

| Requirement | Where implemented | Test(s) | Status |
| --- | --- | --- | --- |
| §5.2 task fields, including child date, priority, tags and reminders | Detail, Schedule, task service | Workspace tests and fixed-clock task detail E2E | Done |
| §5.2 one child level, inherited list and cascade on move | TaskParts, task service and database constraints | Task integration test for subtask rules and checklist CRUD | Done |
| Add children repeatedly without losing focus, rename and open the child, navigate back | TaskParts, TaskList and Detail | Workspace child editing test and task detail E2E | Done |
| Complete or reopen a child after navigation or reload | TaskParts, task API client and T19a reopen endpoint | Workspace stored-version test and combined-server Chromium run | Done in this PR (client); requires PR #45 (T19a) merged first |
| §5.2 ask whether to complete children on a one-off parent | TaskList completion prompt and task service | Task detail E2E and non-recurring parent integration test | Done |
| §5.2 show dated children independently with parent references in Today, Tomorrow and Next 7 Days | Smart views and TaskList | Views integration test for date buckets and parent references | Done |
| §5.2 simple checklist text, checked state and order | TaskParts and checklist endpoints | Workspace checklist action tests and task detail E2E | Done |
| Reorder checklist by drag with insertion feedback, keyboard or visible move controls | TaskParts | Task detail E2E and Workspace optimistic order test | Done |
| §5.2 soft deletion, parent cascade and cleanup | Task service, organization service and trash purge | Task, organization and trash purge integration suites | Done |
| §5.2 stale versions reload current data and announce conflict | TaskList, versioned checklist client and task service | Workspace conflict and missing-child refresh tests, stale checklist patch integration test | Done |
| §5.2 notification actions use their action token | Notification action service | Scheduler push integration suite | Done |
| §5.2 ten-second Undo for completion and deletion | TaskList, TaskParts and Notices | Workspace action tests and task detail E2E | Done |
| §5.2 move a task to another list by menu or sidebar drag (prototype item 5) | Existing Detail list selector and task service; sidebar dragging belongs to P1-T18 | Workspace move tests and task integration tests | Menu done; sidebar drag tracked by P1-T18 under issue #41 |
| §5.4 recurrence belongs to the parent, with no child repeat control | Detail, Schedule and task validation | Workspace dated-subtask test and task detail E2E | Done |
| §5.4 recurring advance skips the parent prompt, resets checklist and children, shifts child dates and reschedules reminders | TaskList and task service | Recurrence and task integration tests | Done |
| §5.4 immutable completion and reversal records, restore the previous occurrence on Undo | Task service and completion snapshot | Task integration tests for advance, skip and Undo | Done |
| §5.4 repeat from due date or completion, skip overdue positions, inclusive civil UNTIL and COUNT | Core recurrence and task service | Recurrence table tests and task integration tests | Done |
| §5.4 recurrence patterns, presets, end dates, series restart and completion at series end | Core recurrence, Schedule and task service | Core recurrence suite, Workspace schedule tests and task detail E2E | Done |
| Prototype item 1 child cards, metadata, chevron and return breadcrumb | TaskParts and Detail | Task detail E2E, accessibility audits and both screenshots | Done |
| Prototype item 1 checklist rows, progress and explanatory headers | TaskParts and English catalog | Task detail E2E, catalog test and both screenshots | Done |
| Prototype item 4 list and folder creation and actions | OrganizationNav and organization service; the separate T19b brief covers context-menu invocation | OrganizationNav and organization integration suites | Existing management actions done; context-menu work tracked by P1-T19b under issue #41 |
| Prototype item 6 task context menu, selection and bulk actions | P1-T19b task brief; the detail-panel operations here can also be performed individually | P1-T19b owns the menu and bulk-action acceptance tests | Tracked by P1-T19b under issue #41 |
| Accessible optimistic add, delete and reorder feedback, rollback on failure | TaskParts, TaskList and Notices | Workspace action, rollback, mobile Escape and deletion focus tests | Done |
