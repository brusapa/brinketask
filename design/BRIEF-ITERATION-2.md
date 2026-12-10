# Iteration 2 on `proposals/gemini-a` (chosen by Bruno)

Copy `design/proposals/gemini-a/` to `design/proposals/gemini-a-v2/` and work ONLY in `gemini-a-v2/`. The
original is not touched. Keep everything that already works, the visual style and the same constraints as the
original brief (`design/BRIEF-PROPOSALS.md`): self-contained HTML, no network or CDN, English, blue, light/dark,
accessible and keyboard-usable.

## Changes requested by Bruno
1. **Subtasks vs checklist, visibly different.** They are two different things and the UI must make that clear:
   - a *subtask* is a full task: it can be opened, has its own date, reminders and priority, and appears in
     Today/Next 7 Days. It is shown as a task row with its metadata (date and priority), and clicking it opens
     its own detail with a breadcrumb to the parent;
   - a *checklist* item is a simple, checkable line without metadata.
   Add short help text or a tooltip on each header ("Subtasks: full tasks with their own date & reminders" /
   "Checklist: quick steps").
2. **Real date picker in the detail panel.** Clicking the date opens a popover with:
   - shortcuts: Today, Tomorrow, Next Monday, No date;
   - a **navigable monthly calendar**, week starting on Monday, today highlighted;
   - an "All day" / time toggle (24 h time field);
   - recurrence (Daily / Weekdays / Weekly / Monthly / Yearly / Custom…) and repeat from due/completion;
   - reminders (add several);
   - Clear / OK buttons.
   Functional in the mockup: the chosen date is reflected in the task and in the list.
3. **Settings.** Add access from the user/avatar at the bottom of the sidebar, plus a gear icon. It opens a
   Settings view or modal with sections:
   - **General:** Theme (System/Light/Dark), Language (English; "more coming"), Time zone (with browser-detection
     notice), Week starts on, Date format, Time format (12/24 h), Default reminder time for all-day tasks (06:00);
   - **Notifications:** browser permission status, list of subscribed devices (name and date, Remove button),
     "Send test notification" button;
   - **Account:** name and email (from Pocket ID, read-only), Log out button. There is NO password change or
     sign-up: authentication is OIDC only;
   - **About:** version.
4. **Creating lists and folders.**
   - "+" button in the lists section header, with a "New list" / "New folder" menu.
   - New list dialog: name, color and folder (optional). New folder dialog: name.
   - Context menu (right click and "…" button on hover) on lists and folders: Rename, Change color, Move to
     folder, Delete (with confirmation).
   - Functional in the mockup.
5. **Dragging tasks.**
   - Dragging a task onto a sidebar list moves it to that list. The target list is highlighted on hover and a
     "Moved to X · Undo" toast appears.
   - Dragging within the list reorders.
   - Non-drag alternative (WCAG 2.5.7): "Move to…" in the context menu and in the detail panel.
6. **Task context menu (right click and "…" button).** Actions:
   - quick dates (Today, Tomorrow, Next week, Pick date… which opens the picker from item 2);
   - priority (icons for the 4 priorities);
   - Move to… (submenu with the lists);
   - Tags…;
   - Add subtask;
   - Duplicate;
   - Copy link;
   - Complete / Reopen;
   - Delete (in red).
   Keyboard-navigable, closes with Esc and never goes off screen. Also works for several tasks selected with
   Ctrl/Shift+click.

## When done
Update `gemini-a-v2/NOTES.md` with the list of changes. Check there are no JS errors. Reply with the paths of
the files created.
