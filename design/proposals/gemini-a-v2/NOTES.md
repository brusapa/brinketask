# Proposal A v2 (`gemini-a-v2`) — Classic Productivity (Iteration 2)

Direct evolution of `proposals/gemini-a`, keeping its flat TickTick-style 3-column layout, blue palette, light/dark themes (`System / Light / Dark`), WCAG 2.2 AA accessibility, full keyboard support and responsive design down to 390 px, with no external resources or CDN.

## Changes implemented in Iteration 2

1. **Subtasks vs checklist clearly differentiated:**
   - *Subtasks* are full tasks in the model (`parentId`), with their own date, time, priority, reminders, tags, description and checklist; they appear with their metadata in **Today**, **Tomorrow** and **Next 7 Days** (`↳ Parent`).
   - In the detail panel, subtasks are shown as task cards/rows with a priority-colored checkbox, date/priority/reminder pills and a chevron (`›`); clicking one opens its own detail panel with a **clickable breadcrumb** back to the parent task.
   - The *checklist* is shown as light lines without metadata or borders, with a simple round checkbox and a progress bar.
   - Explicit help text and tooltips on both headers (*"Subtasks: full tasks with their own date & reminders"* and *"Checklist: quick steps"*).

2. **Real date picker (popover) in the detail panel and context menu:**
   - Quick shortcuts: `Today`, `Tomorrow`, `Next Mon`, `No date`.
   - Navigable monthly calendar (previous/next month and jump to today), week starting on Monday by default (configurable in Settings), today highlighted.
   - `All day` / time toggle in **24 h** format (`HH:MM`) with quick time presets.
   - Recurrence (`None`, `Daily`, `Weekdays`, `Weekly`, `Monthly`, `Yearly`, `Custom…` with interval, unit and weekdays) and a `Repeat from` selector (`Due date` / `Completion date`).
   - Multiple reminders (up to 5) that can be added and removed from the same picker.
   - `Clear` / `Cancel` / `OK` buttons that immediately update the task and the list, with `Undo`.

3. **Settings from the sidebar footer:**
   - Opened from the user/avatar row (`Demo User`) and the gear button (`⚙`) at the bottom of the sidebar.
   - Modal with tabs:
     - **General:** `Theme` (System/Light/Dark, synced), `Language` (English, *"more coming"*), `Time zone` with browser-detection notice and *"Use detected"* button, `Week starts on`, `Date format` (`DD/MM/YYYY`, `YYYY-MM-DD`, `MM/DD/YYYY`), `Time format` (`24h`/`12h`) and `Default reminder time (all-day tasks)` (`06:00`). All apply live in the mockup.
     - **Notifications:** browser permission status, list of subscribed devices with date and a `Remove` button (with `Undo`), and a `Send test notification` button.
     - **Account:** Pocket ID (OIDC) name and email, read-only, and a `Log out` button (no password change or sign-up).
     - **About:** version (`0.2.0-prototype (Iteration 2)`) and basic information.

4. **Creating and managing lists and folders:**
   - `+` button in the `Lists` header with a `New list` / `New folder` menu.
   - `New list` dialog (name, 9-color palette, optional folder) and `New folder` dialog (name).
   - Context menu (right click and `…` button on hover/focus) on lists (`Rename`, `Change color`, `Move to folder`, `Delete` with confirmation) and folders (`New list in folder`, `Rename`, `Delete` with confirmation).

5. **Dragging tasks + accessible alternative (WCAG 2.5.7):**
   - Dragging one or more tasks onto any sidebar list (including Inbox) highlights the target, moves the tasks and shows a `"Moved to X"` toast with an `Undo` button.
   - Dragging within the list shows a blue insertion line and reorders tasks.
   - Non-drag alternative: `Move to…` in the task context menu and a `Move to: …` button in the detail panel, plus `Alt+↑` / `Alt+↓` to reorder by keyboard.

6. **Full task context menu and multi-select:**
   - Available via right click, the per-row `…` button and `Shift+F10` / the `ContextMenu` key.
   - Actions: quick dates (`Today`, `Tomorrow`, `Next wk`, `Pick…` opening the real picker), priority (4 colored icons), `Move to…` submenu, `Tags…` submenu, `Add subtask`, `Duplicate`, `Copy link`, `Complete / Reopen` and `Delete` in red.
   - Fully keyboard-navigable (arrows, `Home`/`End`, `Enter`, `Esc`), with automatic viewport clamping for menus and submenus.
   - Multi-select with `Ctrl/Cmd+click` and `Shift+click`, a multi-selection bar and bulk actions.
