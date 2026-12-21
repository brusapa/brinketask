# P1-T22a visual fidelity report

**Stopped at deliverable 1.** Accurate open-task counts for the whole sidebar require a backend change. The brief asks for a report at this point. No application changes were made.

## Evidence and required change

- [Organization loading](../apps/web/src/api/org.ts) fetches lists, folders and tags. The [list](../packages/core/src/task-schemas.ts) and [tag](../packages/core/src/org-schemas.ts) response schemas contain metadata without task totals.
- [TaskList](../apps/web/src/TaskList.tsx) loads the selected list or [smart view](../apps/web/src/api/views.ts). For example, adding an undated open task to another list can change both a list count and a tag count while leaving the Today response and organization metadata identical.
- The [task routes](../apps/server/src/tasks/routes.ts) expose individual collections. Counting every list client-side would require downloading full task records from every list, including checklists and reminders, whenever the counts need refreshing.
- The requested backend dependency is one authenticated aggregate read returning smart-view totals and totals keyed by list and tag ID for the current user. Smart-view membership should follow the existing view rules, including local-day boundaries and subtask handling. Completed uses completion history and needs a defined badge meaning if a badge is desired there.

## Verification

Inspected the registered GET routes, response schemas and workspace loading path. Opened the approved prototype in headless Chromium and verified its document title. The implementation stop precedes the seeded screenshot comparison, regression tests, UI acceptance commands and E2E run.

## Coverage

All entries are deferred pending the backend scope decision. Entries describe this pass, including existing behavior that still needs regression verification.

| Requirement | Implementation area | Verification pending |
| --- | --- | --- |
| Smart-view icons and counts, including Inbox and Completed | Organization navigation | Compare icons and totals across views |
| Search input, leading alignment and slash hint | Workspace and Search | Pointer and keyboard regression |
| Folder icons, list dots, tag icons and counts | Organization navigation | Check empty and populated groups |
| System, Light and Dark segmented control | Sidebar footer | Theme and system preference checks |
| Avatar initials, name, zone and clock format | Sidebar footer | Profile and preference checks |
| Settings gear alignment and Account sign out | Workspace and Settings | Navigation, focus and sign out |
| View title, current date and compact manual, date or priority sort | Task list header | Preference and sorting checks |
| Quick Add input, inline syntax, parser chips and shortcut legend | Quick Add and workspace | Parser and keyboard regression |
| Collapsible Overdue and dated sections with counts and Move to Today | Smart views | Grouping, collapse and bulk update checks |
| Priority checkbox colors, title and selected highlight | Task rows | Selection and theme comparison |
| List dot and name, subtask and checklist progress, tag chips and parent title | Task row metadata | Seeded parent and child comparison |
| Recurrence, bell, relative due date, time and overdue color | Task row trailing column | Local-day and preference checks |
| One menu button on selected rows and aligned menu and date on subtask rows | Task actions | Selected-row and subtask regressions |
| Desktop three-column layout and stacked mobile presentation | Workspace | Same-seed light, dark and mobile comparison |
| Today, Tomorrow, Next 7 Days, Inbox, Completed and tag membership | Task views | Existing view and E2E specs |
| Search by title, description and checklist, with list and date in results | Search | Search regression suite |
| New, search, close, arrow navigation, multi-select and reorder shortcuts | Workspace and task list | Keyboard and focus-order tests |
| Semantic colors, blue primary, English catalogs and localized formatting | Theme, catalog and formatters | Both themes and profile settings |
| Accessible names, 24 px targets and zero serious or critical axe findings | Main views | Browser and accessibility audit |
| Approved visual reference and original assets | Web interface | Side-by-side prototype comparison |
