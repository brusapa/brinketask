# Review round 2 of PR #53 by Gemini

## Summary

All five commits since the round-1 reviews (`e9cee7d..a4689a0`, 19 files changed) cleanly resolve every blocking, important, and minor finding from both round-1 reviews and every item in the round-1 fix brief. The sidebar footer now stays strictly inside the 240 px sidebar in both desktop themes (verified both by the new Playwright geometry assertion and by pixel inspection of the regenerated captures), task row accessible descriptions preserve metadata, schedule, and selection state across all views, `Move to Today` filters by profile civil day, converts prior-day timed tasks and their reminders cleanly with full Undo restoration and focus recovery, and the audit fixture, screenshots, and report are consistent and reproducible.

No blocking or important regressions were found in the round-2 delta. One extreme-edge-case minor hardening note is recorded below.

## Resolution of Round-1 Findings and Fix Brief Items

| Fix brief / R1 finding | Status | Evidence |
| --- | --- | --- |
| **Brief 1 / Gemini BLOCKING 1 / Claude IMPORTANT 1:** Sidebar footer overflows sidebar; show name only; add desktop geometry assertion; regenerate screenshots | **Resolved** | `apps/web/src/index.css:122` uses `grid-cols-[minmax(0,1fr)]`; `apps/web/src/Workspace.tsx:390,409,423-424` adds `min-w-0`, shows `{name}`, and adds `block truncate` on the zone/clock `<small>`. `apps/web/scripts/accessibility.mjs:271-285` asserts footer and every footer button right edge `<=` `.sidebar` right edge at `1280px` in both themes. Pixel scan of regenerated `design/shots/impl/lists-after-{light,dark}.png` shows `0` overflow pixels at `x >= 240`. `apps/web/src/App.test.tsx:69,82,88` and `dev/testenv/e2e/login.spec.ts:16` updated to match. |
| **Brief 2 / Claude IMPORTANT 2 / Gemini IMPORTANT 2:** Restore due date, recurrence, and reminder info to task row accessible description in all views and keep it when marked | **Resolved** | `apps/web/src/TaskList.tsx:956-962,1037-1074` gives the trailing `<small>` `id={'task-due-' + row.id}`, uses `sr-only` text for `Repeat2`/`Bell`, keeps `aria-label={row.title}` and `aria-describedby` referencing `task-meta`, `task-due` (when `hasDue`), and `<span hidden id={'task-marked-' + row.id}>` when marked in all views. Covered by `apps/web/src/Workspace.test.tsx:3143,3875-3881` and `apps/web/scripts/accessibility.mjs:319-321`. |
| **Brief 3 / Gemini IMPORTANT 3:** Restore keyboard focus after activating `Move to Today` | **Resolved** | `apps/web/src/TaskList.tsx:876-883` sets `moveFocus.current = listFocusTarget` and immediately focuses `listFocusTarget()` when active focus is on the trigger or has dropped to `document.body`. Verified in `apps/web/src/Workspace.test.tsx:3926-3929`. |
| **Brief 4 / Gemini IMPORTANT 4 / Claude MINOR 3:** `Move to Today` must skip tasks already due earlier today in profile zone, convert prior-day timed tasks (including pinned zones and offset reminders) to all-day today with full Undo restoration, and hide when nothing qualifies | **Resolved** | `apps/web/src/TaskList.tsx:830-836,866` filters `movable` via `classifyTaskForSmartList(task, profile.timeZone, now)` keeping only `civilDay < today` and hides the button when `movable.length === 0`. `apps/web/src/task-batch.ts:85-134` patches `{ dateKind: 'allday', dueDate: today, dueTime: null, timeZone: null }`, converts datetime offset reminders to compatible all-day reminders, and restores all four date fields and original offset reminders on Undo. Covered by fixed-clock test in `apps/web/src/Workspace.test.tsx:3883-3966`. |
| **Brief 5 / Gemini IMPORTANT 5 / Claude MINOR 4 & 5:** Consistent screenshot fixture, regenerated captures, counts + `relativeDue` unit tests, accurate report coverage table | **Resolved** | `apps/web/src/audit-fixture.test-data.ts:6,51-57,124-156` pins `auditInstant = '2026-01-02T12:00:00Z'`, moves `Review outline` to `14:30:00` (in Today), derives all smart/list/tag counts from fixture arrays (`Today 3`, `Tomorrow 1`, `Next 7 Days 3`, `Inbox 3`, `Roadmap 0`, `Planning 1`), and `apps/web/scripts/accessibility.mjs:32-36` fixes both `page.clock` and `Temporal.Now.instant`. Regenerated `design/shots/impl/lists-after-{light,dark,mobile}.png` match the fixture visually. Unit tests added in `apps/web/src/Workspace.test.tsx:3824-3864,3968-3996`. `tasks/P1-T22a-visual-fidelity-lists.REPORT.md` coverage table and verification section accurately reflect what was tested in this revision. |
| **Brief 6 / Claude MINOR 6:** Injectable `clock` prop in `TaskList`/`Completed` and midnight refresh | **Resolved** | `apps/web/src/TaskList.tsx:55,72,93-105,727,800,1105` accepts `clock = Temporal.Now.instant`, refreshes `now` every 60 s while visible and on `visibilitychange`, passes `today` to `Completed` (`apps/web/src/Completed.tsx:10,21,100`), and threads `clock` to `TaskComposer` and `TaskActions`. Tested in `apps/web/src/Workspace.test.tsx:3998-4005`. |
| **Brief 7 / Claude MINOR 7 / Gemini MINOR 10:** Semantic `--warning` token for medium priority; only `<time>` turns red when overdue | **Resolved** | `apps/web/src/index.css:26,49,75` defines `--warning` (light/dark) and `--color-warning`; `apps/web/src/TaskList.tsx:940` uses `border-warning`; `apps/web/src/TaskList.tsx:1040,1056` keeps icons `text-muted-foreground` and applies `text-destructive` only to `<time>`. Confirmed in regenerated light and dark screenshots. |
| **Brief 8 / Claude MINOR 8 / Gemini MINOR 10:** Quick Add shortcut legend as `<kbd>` chips, hidden under `max-sm` | **Resolved** | `apps/web/src/QuickAdd.tsx:139-153` and `apps/web/src/i18n/locales/en.json:373-388` render the syntax support line plus `<kbd>` shortcut chips hidden with `max-sm:hidden` (using static `t(...)` keys so catalog checks stay complete). Confirmed in desktop and mobile screenshots. |
| **Brief 9 / Claude MINOR 9:** Avoid duplicate "Appearance" controls on Settings | **Resolved** | `apps/web/src/Workspace.tsx:386` hides the footer theme group when `settings` is open (`{!settings && ...}`). Verified in `apps/web/src/Workspace.test.tsx:3866-3873`. |
| **Brief 10 / Gemini MINOR 6:** Skip PATCH when clicking the already-selected theme | **Resolved** | `apps/web/src/Workspace.tsx:400-402` guards with `if (profile.theme !== theme) void save({ theme })`. Verified in `apps/web/src/Workspace.test.tsx:3868-3869`. |
| **Brief 10 / Gemini MINOR 7:** `aria-hidden` + `sr-only` labels for `↳`/`☑` glyphs; omit empty trailing `<small>` | **Resolved** | `apps/web/src/TaskList.tsx:999-1017` wraps `↳`/`☑` in `aria-hidden="true"` paired with `sr-only` labels; `apps/web/src/TaskList.tsx:1037` renders the trailing `<small>` only when `hasDue` is true. |
| **Gemini MINOR 8:** Expose sidebar counts to screen readers | **Resolved** | `apps/web/src/OrganizationNav.tsx:247-251,282,356,488-492,506` exposes loaded counts via `aria-description={t('shell.count', { count })}` on list/tag/smart buttons (omitted for folders, `Completed`, and unloaded counts). Tested in `apps/web/src/Workspace.test.tsx:3844-3855`. |
| **Gemini MINOR 9:** Refresh sidebar counts on `404 not_found` prune | **Resolved** | `apps/web/src/TaskList.tsx:336` calls `countsChanged?.()` in the `not_found` prune branch. |
| **Gemini MINOR 10:** Remaining prototype polish items (`Move to Today` color, `Completed` weekday heading, `Settings > Account` card/identity, avatar `.trim()`) | **Resolved** | `apps/web/src/TaskList.tsx:871` (`text-primary`), `apps/web/src/view-format.ts:14-19` + `apps/web/src/Completed.tsx:100` (shared `dayHeading`), `apps/web/src/Workspace.tsx:510-513` (`grid gap-3 rounded-lg border p-5` + `session.signedInAs`), and `apps/web/src/Workspace.tsx:415` (`name.trim()`). |

## New Findings (Round-2 Delta)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **`moveToToday` can emit `daysBefore = 366` for a maximum-offset reminder crossing a DST spring-forward transition (`apps/web/src/task-batch.ts:126`)**
   - When converting a datetime task's offset reminders to all-day reminders, `daysBefore: local.toPlainDate().until(dueDay).days` is unclamped.
   - A valid floating task with `offsetMinutes = 525599` (`364 * 1440 + 1439`, within `MAX_REMINDER_OFFSET_MINUTES = 525600`) due shortly after midnight on the day after a 23-hour DST spring-forward day (e.g., `2026-03-30 00:05` in `Europe/Madrid`) computes `local` on `2025-03-29 23:06`, giving `daysBefore = 366`, which exceeds `MAX_REMINDER_DAYS_BEFORE` (`365`) and would be rejected by `allDayReminderInputSchema` with `400 days_before_too_large`.
   - **Fix:** Import `MAX_REMINDER_DAYS_BEFORE` from `@brinketask/core` and clamp: `daysBefore: Math.min(MAX_REMINDER_DAYS_BEFORE, Math.max(0, local.toPlainDate().until(dueDay).days))`.

## What I Verified

- Reviewed `git log --stat e9cee7d..HEAD` and the full round-2 diff across all 19 changed files (`c82c5ba`, `40f0e9a`, `b333249`, `c70a1ca`, `a4689a0`), plus `.review-evidence.md` (which records `nix build .#checks.x86_64-linux.quality` PASS on `a4689a0`).
- Checked E2E specs under `dev/testenv/e2e/` against the `aria-label={row.title}` and `Alice Test` text updates to confirm no broken selectors.
- Cross-checked `moveToToday` reminder conversion against `packages/core/src/schemas.ts`, `packages/core/src/reminders.ts`, `packages/core/src/smart-lists.ts`, and `apps/server/src/tasks/service.ts:1350-1410`.
- Visually inspected regenerated `design/shots/impl/lists-after-{light,dark,mobile}.png` at high resolution and ran a pixel scan on `lists-after-light.png` and `lists-after-dark.png` confirming `0` footer pixels past the sidebar border (`x >= 240`).
- Ran targeted Node check confirming the `daysBefore = 366` DST boundary edge case (minor finding 1).
- Ran targeted Vitest check on the 6 new tests in `apps/web/src/Workspace.test.tsx`:
  `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "displays loaded navigation counts|keeps one Appearance control|describes the schedule and metadata|moves prior profile days|formats relative due labels|refreshes the heading and due label"` — 6 passed, 204 skipped.
- Ran `git diff --check e9cee7d..HEAD` (clean), privacy/link hygiene scan on `git diff e9cee7d..HEAD` (clean), and `git status -s` (no tracked files modified).

VERDICT: APPROVE
