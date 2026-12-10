# BrinkeTask — Feature research (TickTick and comparables)

Date: 2026-12-10. Author: research agent.

> **Confidence level.** Official sources (help.ticktick.com, ticktick.com/upgrade) are cited where they were read. Prices and limits come from third-party reviews, which contradict each other (see §9). The rest of the feature catalog (views, habits, Pomodoro, etc.) is based on general product knowledge and search snippets; **it must be verified against the real app before fixing the scope**. Anything marked ⚠️ is my inference, not a source fact.

## 1. Sources
- TickTick home / upgrade: https://www.ticktick.com/ · https://ticktick.com/upgrade
- Help – task repetition: https://help.ticktick.com/articles/7054286604315131904
- Help – end of repetition: https://help.ticktick.com/articles/7055782206349770752
- Blog – repeat from completion date: https://blog.ticktick.com/2013/10/29/repeat-your-tasks-upon-completion-date/
- Help – calendar subscription (Google, etc.): https://help.ticktick.com/articles/7055781593733922816 · https://help.ticktick.com/articles/7055781614550253568
- Review with Free/Premium limits (2026-11-29): https://smartremotegigs.com/software/ticktick/
- 2026 pricing (April, doubtful data): https://aitoolpick.org/blog/ticktick-pricing-2026/
- Todoist: https://www.todoist.com/ · https://www.morgen.so/es/blog-posts/todoist-pricing · https://rytepad.com/todoist-review/
- Things 3: https://culturedcode.com/things/
- 2026 comparison (Any.do, Things, etc.): https://www.any.do/blog/the-9-best-to-do-list-apps-in-2026-tested-and-compared/
- Things vs Microsoft To Do: https://taskapps.info/compare_differences_between/things_todo_app-vs-microsoft_todo

## 2. Task model
| Feature | TickTick | Todoist | Things 3 | MS To Do | Any.do |
|---|---|---|---|---|---|
| Subtasks (nested) | Yes, multi-level | Yes, multi-level | 1-level checklist | Steps (1 level) | Subtasks |
| Checklist inside task | Yes (checklist mode in description) | Not native | Yes | Steps | Yes |
| Priorities | 4 (none/low/medium/high) | P1–P4 | No | Important (star) | Yes |
| Tags | Yes (free and premium) | Yes | Yes | Categories | Yes |
| Lists / folders | Lists + folders | Projects + sub-projects | Areas + projects | Lists + groups | Lists |
| Smart lists / filters | Smart lists (Today, Tomorrow, 7 days…), custom filters (Premium) | Filters with query syntax | Today/Upcoming/Someday | My Day, Planned | My Day |

## 3. Dates
- **Due date, time, duration, all-day, multiple reminders** (help: https://help.ticktick.com/articles/7054286604315131904).
- **Recurrence**: daily/weekly/monthly/yearly/custom; end by date or by number of repetitions (https://help.ticktick.com/articles/7055782206349770752).
- **"Repeat from completion date"**: the next occurrence is computed from the day it is completed, not from the original due (https://blog.ticktick.com/2013/10/29/repeat-your-tasks-upon-completion-date/). Todoist equivalent is `every!`. Model: store `RRULE` (RFC 5545) + flag `repeat_from: due|completion`.
- **Time zones**: "floating" tasks (local time) vs. zone-anchored. ⚠️
- **Natural language**: "tomorrow 5pm", "every Monday", with live highlighting. Todoist is the reference.

## 4. Views
List, Kanban/Board, Calendar (day/week/month/agenda), Timeline/Gantt, Eisenhower Matrix, and habits view. In TickTick, Filter, Calendar and AI Assistant are listed as Premium (smartremotegigs). Timeline and Board as Premium according to aitoolpick (unreliable).

## 5. Productivity
- **Habits**: frequency, daily goal (amount), streaks, history, reminders, sections (morning/afternoon/evening). Free limited to 5 (smartremotegigs).
- **Pomodoro / Focus**: timer, stopwatch, white noise, statistics, linked to a task. Works in the background on mobile.
- **Notes**: note-type tasks + Markdown description.

## 6. Collaboration and data
- Share lists, assign tasks, comments, attachments (size limit on Free), activity history.
- **Notifications**: push, email, daily digest ⚠️.
- **Widgets** iOS/Android/desktop; Siri/Shortcuts, Apple Watch, Wear OS.
- **Offline and sync**: everything works offline; sync across devices.
- **Search**: full text across tasks/notes/comments.
- **Import/Export**: CSV, backup, import from Todoist/Things/etc. ⚠️ exact detail unverified.
- **Integrations**: Google/Outlook/iCal calendar subscription, read-only (https://help.ticktick.com/articles/7055781593733922816); CalDAV; email-to-task; open API ⚠️.

## 7. Free vs Premium split (reference for BrinkeTask)
TickTick (smartremotegigs): Free capped at 9 lists and 5 habits; Premium adds filters, calendar view, AI. Todoist: Free with 5 projects and 3 filters; Pro with reminders, calendar, AI (rytepad). Things 3: one-time purchase. Microsoft To Do: free. Any.do: freemium.

## 8. Classification for the clone

### MVP (Bruno alone + agents; goal: use it daily)
- Account + auth, tasks (title, Markdown notes, due, priority, completed)
- Lists, folders, tags, 1–2 level subtasks, checklist
- Fixed smart lists (Today, Tomorrow, 7 days, Inbox, Completed)
- Simple reminders + web push
- Basic recurrence (RRULE: daily/weekly/monthly) with *repeat from due*
- Simple search, responsive Web PWA, JSON/CSV export
- Server-client sync with optimistic UI (online-first, minimal offline write queue)

### v1
- Mobile app (React Native/Flutter) + real offline with sync
- Full recurrence + *repeat after completion*, time zones, end of repetition
- Natural language parsing (es/en)
- Kanban, Calendar, Eisenhower Matrix views
- Custom filters, attachments, reminder email
- Pomodoro and basic habits
- Import (CSV/Todoist), Google/iCal subscription (read-only)
- Basic widgets, Free/Premium model with Stripe

### Later
- Timeline/Gantt, sharing/collaboration, comments, assignment
- Two-way CalDAV/Google Calendar sync
- Native widgets, Watch, email-to-task, public API and webhooks
- Statistics, AI, templates

## 9. Data discrepancies to keep in mind
- Premium price VERIFIED at ticktick.com/about/upgrade (10 Dec 2026): US$49.99/year. Free: 9 lists, 99 tasks/list, 19 checklist items/task, 2 reminders/task, 5 habits, 2 members. Premium: 299 lists, 999 tasks/list, calendar, timeline, duration, email reminder, AI (incl. MCP servers), themes.
- aitoolpick claims Free has 1 list and 9 tasks; smartremotegigs says a cap of 9 lists. smartremotegigs prevails (more recent, verified a Free account). Do not rely on aitoolpick for limits.

## 10. Hard features and why
1. **Offline-first sync with conflict resolution** (the hardest): multiple devices edit without network; requires client IDs, tombstones for deletions, logical clock/per-field LWW or CRDT, and idempotent retries. Start with per-field LWW.
2. **Recurrence**: RRULE + exceptions ("only this" vs. "this and following"), repeat after completion, DST and time zones, generating the next instance on completion. Many edge cases (31st of each month). Use a library (`rrule`) and lots of tests.
3. **Reliable reminders/push**: iOS/Android restrict background; scheduled local alarms + server push; offline reminders. Device time zone change.
4. **Timeline/Gantt**: complex UI component (drag, dependencies, zoom); use a library.
5. **Calendar with two-way sync (CalDAV/Google)**: OAuth, tokens, webhooks/sync tokens, task↔event mapping, conflicts. Read-only (iCal feed) is much easier.
6. **Natural language**: multi-language, ambiguity; use `chrono-node` + custom rules.
7. **Real-time collaboration**: permissions, presence, WebSocket; pushes the data model toward multi-user from day 1 (think `owner_id`/`list_members` from the MVP).
8. **Native widgets and background Pomodoro timer**: native code per platform (WidgetKit, Glance), Live Activities.
9. **Attachments**: storage, quotas, antivirus, cost.
10. **Importers**: heterogeneous, poorly documented formats.

## 11. Architecture recommendation (⚠️ inference)
Design from the MVP: client-generated UUID IDs, `updated_at` + `deleted_at` on all tables, ordering with fractional indexing, and a list members table. This way sync, offline and collaboration don't force a schema migration later.
