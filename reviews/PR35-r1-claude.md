# Review of PR #35 by Claude Opus 5.5

## Summary

PR #35 (`p1/preferences-ui`) adds three things:

- **Preferences card in Settings.** It covers time zone, week start, date format, 12/24 h clock, default all-day reminder time and theme. Saves use a versioned `PATCH /me` with an optimistic update. A 400 or 409 rolls the change back, and a 409 also reloads the profile.
- **Browser time zone notice.** It offers "Switch to <zone>?" with Keep and Switch.
- **Inline notification prompt.** It appears when a reminder is added. The PR also adds a browser and OS device-label fallback, fixes several issue #17 minors (fingerprint-checked `discardDevice`, focusing the window only after navigation succeeds in the service worker, clearing `pushError` on success, new Settings tests), and new date and time fields that follow the profile (calendar week start, `dateFormat`, 12/24 h).

The overall structure is sound. Versioning and 409 handling are correct: the patch always carries `profile.version`, rollback uses the profile from before the save, the 409 path reloads `/me` and bumps `taskRevision` when the zone changed, and a 401 goes to `onExpired`. Zone comparison uses `normalizeRegionTimeZone`. The calendar uses Temporal throughout. Every new string is in the catalog. The change is about 640 non-test lines, inside the brief's ~800 limit.

I am requesting changes for two reasons:

1. Keyboard focus is lost after almost every preference change and after picking a date in the new calendar.
2. Brief deliverable 5 asks for tests of "save" and "formatting applied". The non-default branches (12 h clock, `MM/dd/yyyy`, a non-default reminder time, theme sync, refresh after Switch) have no tests.

## Acceptance criteria check

| Brief item | Status |
| --- | --- |
| 1. Preferences screen (zone list, week start, date format, 24 h, default reminder time, theme synced to server, local fallback while loading) | Done. Theme comes from `profile.theme` through `setTheme`, which keeps the localStorage fallback. |
| 1. Optimistic save, rollback, clear error on 409/400 | Done (`Workspace.tsx` `save`). |
| 1. All visible dates and times use preferences, including date-picker week start | Mostly done. Weekday names are dropped from day-group headings (MINOR-3). The weekly BYDAY toggles still run MO..SU (acceptable). |
| 2. Zone notice: dismissible, never switches on its own, per browser + zone pair, refresh after switch | Done. The key is `[profile.id, profile zone, browser zone]` in localStorage, and Switch goes through `save`, which bumps `taskRevision`. |
| 3. Prompt in `default` state, `denied` explanation, label prefill, empty label never blocks | Done. |
| 4. Issue #17 minors (aria-current, pushError clearing, non-current device removal test, denial from default test, fingerprint check, SW race) | Done. `aria-current` was already on main. The SW change has a caveat (MINOR-6). |
| 5. Tests | Partial: see IMPORTANT-2. |
| 6. Report with light and dark screenshots of the screen and the notice | Done. Both screenshots show the notice and the Preferences card. |

## BLOCKING

None.

## IMPORTANT

### IMPORTANT-1: Focus is lost after every preference change and after picking a calendar date

**Where:**
- `apps/web/src/Preferences.tsx:53`
- `apps/web/src/Preferences.tsx:77`
- `apps/web/src/Preferences.tsx:126`
- `apps/web/src/Workspace.tsx:378`
- `apps/web/src/CalendarField.tsx:108`

**What happens:**
- **The fieldset disables the focused control.** The whole `<fieldset disabled={busy}>` becomes disabled while a save is in flight. Changing a select (week start, date format, clock, theme) therefore disables the element that has focus. Under the HTML focus-fixup rule, browsers then move focus to `<body>`. A keyboard or screen-reader user is sent back to the top of the document after each change.
- **The submit buttons unmount on success.** "Save time zone" and "Save reminder time" are rendered only while the draft differs from the profile, so they disappear once the save succeeds.
- **Preferences remounts during a zone save.** The component is keyed on `timeZone:defaultAlldayReminderTime`. It remounts once on the optimistic update and again on success or rollback, so focus never survives a zone save.
- **Picking a day unmounts the focused button.** In `CalendarField`, choosing a day calls `setMonth(undefined)`, which removes the focused day button. Focus drops to `<body>` in the middle of the task Detail form.
- **The calendar has no Escape handling and does not move focus into the grid when it opens.**

On main, Detail used a native date input, so this is a regression.

**Fix:**
- Don't disable the focused control while saving. Use `aria-disabled` plus a guard in `save`, or disable only the *other* controls.
- After a save settles, return focus to the control that triggered it. Keep the Apply buttons mounted (for example disabled or `aria-disabled` when there is nothing to save) instead of conditionally rendering them.
- Remove the zone and time from the `key`. Reset the local draft state with an effect or a "derive from props" check instead.
- In `CalendarField`, move focus back to the "Choose …" toggle (keep a ref) when a day is picked or Escape is pressed. Move focus to the selected day (or today) when the grid opens.
- Add jsdom tests that assert `document.activeElement` after a select change resolves and after a day is picked.

### IMPORTANT-2: Brief test items "save" and "formatting applied" are only covered on the default values

**Where:** `apps/web/src/Workspace.test.tsx:2029` and `apps/web/src/Preferences.test.tsx`.

**Gaps:**
- **Every fixture uses `defaultAlldayReminderTime: '06:00'`.** That equals `DEFAULT_ALLDAY_REMINDER_TIME_STR`, the constant this PR replaced (`Schedule.tsx`). A regression back to the constant would not be caught.
- **12 h clock.** No test renders `timeFormat24h: false` (display or `TimeField`'s am/pm parsing).
- **US date format.** No test renders `MM/dd/yyyy` (`dateLabel` or `CalendarField.edit` parsing).
- **Successful save.** No test saves successfully and checks that the server response is adopted and views re-render (for example, switch the date format and see a task row change).
- **Theme sync.** No test checks that `profile.theme` reaches `setTheme` and localStorage.
- **Switched zone.** The "switched" notice test only asserts that `save` was called. Nothing checks that task views are refetched after the zone changes.
- **409 reload.** The 409 test does not check that the *reloaded* profile is shown: the GET returns the same fixture, so "rolled back" and "reloaded" look the same.

**Fix:** add Workspace-level tests with:
- a non-default profile (`MM/dd/yyyy`, `timeFormat24h: false`, `defaultAlldayReminderTime: '07:15'`, `weekStart: 7`, `theme: 'dark'`), asserting a task row label, a new reminder's time field and `document.documentElement` theme state;
- a successful PATCH that changes the date format and updates a visible row;
- Switch in the notice, followed by a task refetch;
- a 409 whose follow-up GET returns a different version and value.

## MINOR

1. **Unpadded typed dates break.** `apps/web/src/CalendarField.tsx:26`: typing `1/2/2026` in the `dd/MM/yyyy` format turns into the invalid string `2026-2-1`. The input then *shows* `2026-2-1` instead of what the user typed (reproduced, see below). **Fix:** `padStart(2, '0')` the day and month before joining, and keep the user's raw text in local state (as `TimeField` already does with `editing`) until the value parses.

2. **The new date and time inputs have no `name`.** `apps/web/src/Schedule.tsx:133-147`: `Detail`'s `attachForm` restores focus by `name` when the form crosses the mobile breakpoint into or out of the portal. The old `<Input name="date" | "time" | "until">` had names. Now focus on these fields is not restored after a resize or rotation. **Fix:** pass `name` through `CalendarField` and `TimeField` to the inner `Input`.

3. **Day-group headings lost their weekday.** `apps/web/src/TaskList.tsx:474`: headings in "Next 7 Days" changed from "Friday, January 2, 2026" to "02/01/2026". In a 7-day view the weekday is the main cue. **Fix:** prepend a localized weekday, e.g. `date.toLocaleString(locale, { weekday: 'long' }) + ', ' + dateLabel(...)`, through a catalog message.

4. **Date/time separator and format labels are not in the catalog.** `apps/web/src/view-format.ts:18` hard-codes the `', '` separator. The date-format options and the calendar placeholder show raw tokens (`dd/MM/yyyy`). **Fix:** use an ICU message such as `"dateTime": "{date}, {time}"`. Optionally add readable option labels, e.g. "31/12/2026 (dd/MM/yyyy)".

5. **Notice and preference errors sit outside the layout.** `apps/web/src/Workspace.tsx:439-445`:
   - The notice and the preference-error alert render *above* `.workspace`, which is `min-h-svh`, so the page always scrolls by the notice's height.
   - The 409/400 alert shows at the top of the page, far from the Settings control that caused it, and is cleared only on the next save.
   - **Fix:** render the notice inside the main column, or switch the layout to a flex column with `h-svh`. Show the preference error inside the Preferences card, or clear it on navigation.

6. **The SW may now focus too late.** `apps/web/src/sw/worker.ts:25`: `focus()` now runs only after `navigate()` resolves, i.e. after the new page loads. `WindowClient.focus()` is only allowed during the short user-activation window that `notificationclick` grants (Firefox uses about 1 s by default). On a slow load the window may navigate without being focused. This fixes the "focused plus new window" race from issue #17, but trades it for this risk. **Fix:** call `focus()` and `navigate()` without awaiting focus first (focus inside the activation window), and only fall back to `openWindow` when navigate rejects. Alternatively, document the trade-off.

7. **`ReminderPrompt` feedback gaps.** `apps/web/src/ReminderPrompt.tsx:20,29`:
   - A missing VAPID key (`push_not_configured`, or `publicKey` null) shows the generic "sync failed" message instead of a "not configured" message.
   - Success gives no confirmation (the prompt just disappears).
   - **Fix:** map `push_not_configured` to the existing Settings message, and show a short polite status on success.

8. **Unguarded `localStorage` reads during render.** `apps/web/src/Preferences.tsx:142`: `localStorage.getItem` is called during render without a guard. In storage-restricted contexts it throws and takes down the whole workspace tree. `push.device()` already wraps storage in try/catch. **Fix:** wrap it the same way, and treat a failure as "not dismissed".

9. **Fired-reminder time zone changed silently.** `apps/web/src/Snooze.tsx:78`: the "fired at" label now uses the profile zone instead of the previous `task.timeZone ?? zone`. This matches `dueLabel`, but the report does not mention it. Either mention it, or keep the task zone when one is set.

10. **Upgrade resets a local theme choice.** Before this PR the theme lived only in localStorage. After upgrading, the server value (default `system`) overrides an existing local `dark`/`light` choice on first load. This is acceptable for a single user, but worth a line in the report.

## What I verified

- `git diff --stat origin/main...HEAD` and the full diff of every changed source file. I read the brief, the report, issue #17 (the minors for PRs #19, #24 and #33), issue #20, `SPEC-MVP.md` §5.8 / `DECISIONS.md` format rules, and `packages/core/src/me.ts`.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Preferences.test.tsx src/Settings.test.tsx src/sw/worker.test.ts`: **3 files, 25 tests passed.**
- A temporary reproduction test (deleted afterwards; `git status` clean apart from the pre-existing untracked evidence file):
  - `CalendarField` with `dd/MM/yyyy`: typing `1/2/2026` produced the displayed value `"2026-2-1"`. **MINOR-1 confirmed.**
  - `TimeField` with `timeFormat24h: false`: `13:05` displays as `01:05 PM`, `12:30 am` parses to `00:30`, and the value after blur is `12:30 AM`. **12 h handling works.**
- `git diff --check origin/main...HEAD`: clean.
- Grep of the diff for `file://`, `/home/` and private IP patterns: no hits.
- Non-test, non-asset line count: +638 / −92, within the brief's limit.
- Viewed `design/shots/impl/preferences-light.png`: it shows the notice ("Switch to Europe/Paris?", Switch, Keep UTC) and the full Preferences card.
- As instructed, I did not run the full suite, nix checks, smoke or e2e. `.review-evidence.md` records a passing `quality` check on this head (core 593, web 236, server 399).

VERDICT: CHANGES_REQUESTED
