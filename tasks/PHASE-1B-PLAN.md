# Phase 1b plan (ordered, small PRs)

Source: `SPEC-MVP.md` §5 and §9 (Phase 1b), `DATA-MODEL.md`. Phase 1a (Inbox, task CRUD, recurrence engine + editor,
reminders, durable scheduler, Web Push, service worker actions, snooze, device settings) is merged and manually accepted.
Order follows dependencies (foundations first, UI polish later). Each task: < ~800 changed lines excluding tests,
lockfile and screenshots; split further if the diff grows. Every brief must reference `AGENTS.md` and
`docs/CONVENTIONS.md` and require a self-review against them.

Allocation: backend/domain/infra/Nix = Gemini 4 Neon; web UI = GPT-6.2 Astra; Claude Opus reviews only.
Critical = auth, permissions, recurrence, reminders, migrations, NixOS (two reviewers from other families); others get one.

| # | Task | Depends on | Implementer | Critical | Spec / acceptance refs | Folded-in issues |
| --- | --- | --- | --- | --- | --- | --- |
| T5 | Organization backend: folders (one level), lists CRUD + manual order (fractional keys), tags CRUD + task-tag links, move task between lists, soft delete of list = soft delete its tasks + cancel jobs in the same tx, folder delete leaves lists without folder | 1a | Gemini | yes (authz, jobs) | SPEC 5.1, 5.2; DATA-MODEL integrity rules (membership, Inbox, soft delete, 404 for non-members) | - |
| T6 | Organization UI: sidebar folders/lists/tags, create/edit/delete dialogs, move-to-list menu, reorder with Move up/down + drag | T5 | GPT | no | SPEC 5.1, 5.7, WCAG 2.5.7 | #17 (sidebar-related minors) |
| T7 | Smart lists backend: Today / Tomorrow / Next 7 Days / Completed, tag view, sort options; civil days in the profile zone, subtasks with a date appear separately | T5 | Gemini | yes (time zones) | SPEC 5.3, 5.7 | - |
| T8 | Smart lists UI, sort/group controls, subtask-with-parent rows, live refresh and "Next: <date>" feedback + Undo after completing a recurring task | T6, T7 | GPT | no | SPEC 5.7 | #21 |
| T9a | Profile + preferences backend: `users.time_zone`, week start/date format/24h/default all-day reminder time, recompute pending jobs of floating tasks on zone change | T7 | Gemini | yes (reminders) | SPEC 5.3, 5.5 | - |
| T9b | Preferences UI: browser-zone "Switch to <zone>?" notice, preferences screen, prompt to enable notifications when a reminder is added, device label prefill | T9a, T8 | GPT | no | SPEC 5.3, 5.6 | #20 |
| T10 | Search: Postgres FTS + trigram over title/description/checklist; endpoint (a), UI + `/` shortcut (b) | T5 | Gemini + GPT | no | SPEC 5.7 | - |
| T11 | Quick add: parser in `packages/core` (`#tag`, `!prio`, `^List`, bounded date grammar), chips UI, `N`/`Q` shortcuts, `Esc`, arrows | T5, T6 | Gemini (core) + GPT (UI) | no | SPEC 5.7 | - |
| T12 | Theme selector (System/Light/Dark), axe-core check on the main views, 24 px targets, i18n catalog completeness | T6, T8 | GPT | no | SPEC 5.8, section 8 | #17 |
| T13 | Notification report (scheduled / accepted / discarded / actioned) + delivery latency metric (< 60 s), Settings view | T9a | Gemini + GPT | yes (reminders) | SPEC 5.6, 9 (Phase 1b exit) | #14 |
| T14 | Trash purge at 30 days, retention tests; section 8 gap audit: two-user isolation test on every endpoint, Playwright E2E of the main flows with a fixed clock | all | Gemini | yes (data) | SPEC 8 | #8, #12 |
| T15 | First release: OCI image published to ghcr.io from CI, CHANGELOG + v0.1.0, complete deployment guide (NixOS module, Docker/Podman compose, reverse proxy, Pocket ID, VAPID, backups) verified by nixosTest + Docker/Podman smoke | T14b (last) | Gemini | yes (NixOS, secrets, CI) | SPEC 6, 9 (deploy for the 2-week daily-use exit) | - |
| T17 | Subtask + checklist editing UI in the detail panel (add/edit/toggle/delete, checklist reorder drag + keyboard) | T16 | GPT | no | SPEC 5.2 | #41 |
| T18 | Task reorder (drag + Alt+arrows), drag tasks onto sidebar lists with Undo, N/Q shortcuts | T17 | GPT | no | SPEC 5.1, 5.2, 5.7 | #41 |
| T19a | Reopen + duplicate task endpoints | - | Gemini | yes (reminders) | SPEC 5.2, 5.5 | - |
| T20 | HTTP security headers (CSP, frame-ancestors, nosniff, COOP, Permissions-Policy) | - | Gemini | yes (security) | SPEC 4, 6 | - |
| T21 | Installable PWA (manifest, icons, theme-color) | T20 | GPT | no | SPEC 5.6, 5.8 | - |
| T22a | Visual fidelity pass to the approved prototype: sidebar (icons, counts, footer), view header, task rows (priority checkboxes, meta chips, relative dates), screenshot bugs | T19b | GPT | no | SPEC 5.7, 5.8; gemini-a-v2 | - |
| T22b | Visual fidelity pass: task detail panel (header bar, sections, chips, inline snooze) | T22a | GPT | no | SPEC 5.8; gemini-a-v2 | - |
| T19b | Task context menu (right click, ..., Shift+F10), list/folder right click, multi-select + bulk actions | T18, T19a | GPT | no | prototype gemini-a-v2 items 4-6 | - |

Also: the very first small PR (#22, test env VAPID keys + smoke assertion) is a prerequisite for manual push checks.

Notes:
- T9a may move before T7 if T7 needs the profile zone; decide when writing the T7 brief.
- Open follow-up issues (#8, #12, #14, #17, #20, #21) are assigned above; minors that do not fit stay open.
- Exit criterion for the phase (SPEC 9): everything in section 5 covered by tests, notification report, then Bruno's two-week daily use.
