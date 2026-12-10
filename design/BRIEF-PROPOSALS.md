# Brief: BrinkeTask interface proposals (round 1)

First read `SPEC-MVP.md` (sections 5.1–5.8) and `DECISIONS.md` at the repo root to understand the product.

## What to deliver
TWO distinct interface proposals (A and B), each as a **static, self-contained** HTML prototype:
- `design/proposals/<FAMILY>-a/index.html` and `design/proposals/<FAMILY>-b/index.html`
  (the prompt tells you the `<FAMILY>`).
- A single HTML file per proposal, with inline CSS and JS. No CDN or external resources of any kind:
  no web fonts, no remote images, no Tailwind CDN. Use the system font stack. Icons go in
  as inline SVG.
- `design/proposals/<FAMILY>-<a|b>/NOTES.md`: 5–10 lines with the idea behind the proposal, how it differs
  from the other, and the design decisions taken.

## Requirements for both proposals
- The app is a task web app **very close in spirit to TickTick** (Bruno really likes its style).
  Take inspiration from it, but do not copy logos or assets.
- Desktop, in 3 columns:
  - sidebar: smart lists Today, Tomorrow, Next 7 Days, Inbox and Completed; folders with lists; tags;
  - task list;
  - task detail panel on the right.
- It must also look good at 390 px wide (mobile), with stacked navigation.
- Interface in **English**.
- Primary colour **blue**.
- **Light and dark theme** following `prefers-color-scheme`, plus a working manual System/Light/Dark
  switch. Use CSS variables (semantic design tokens).
- Realistic sample data, in English, for a person who uses project lists, reminders and recurring tasks.
  Include:
  - overdue tasks ("Overdue" section in Today);
  - priorities;
  - tags;
  - a recurring task (repeat icon) with reminders (bell icon);
  - a task with subtasks;
  - a task with a checklist.
- The quick add bar above the list, with chips for what was detected (e.g. typing
  "Call mom tomorrow 9am #family !high" shows date, tag and priority chips). A simple
  JS simulation is enough.
- Minimal interactivity:
  - switch smart list or list in the sidebar;
  - select a task to open its detail;
  - mark a task as completed, with an "Undo" toast;
  - switch the theme.
- The detail panel shows:
  - title;
  - date and time, recurrence and reminders;
  - priority, list and tags;
  - description;
  - subtasks and checklist.
- Accessibility:
  - semantic HTML;
  - visible focus;
  - AA contrast in both themes;
  - everything usable by keyboard.

## How A and B should differ
The two proposals must be genuinely different, not the same one in another colour. For example, they can vary in
density, visual hierarchy, sidebar treatment or detail style (fixed panel or drawer).
A should be the closest to TickTick. B, your more distinctive interpretation, keeping the same functional
structure.

## Constraints
- Do not modify anything outside `design/proposals/<FAMILY>-a/` and `design/proposals/<FAMILY>-b/`.
- Do not install packages or use the network.
- When finished, open or mentally validate that the HTML has no obvious JS errors. Reply with the
  paths of the files created.
