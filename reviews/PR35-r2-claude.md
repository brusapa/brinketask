# Review round 2 of PR #35 by Claude Opus 5.5

## Scope

- **Previous round:** reviews committed in `5eb361b` (`reviews/PR35-r1-claude.md`, `reviews/PR35-r1-gemini.md`).
- **New changes reviewed:** `5eb361b..a1e320a`, which is six fix commits plus the report update: 31 files, +935/−165. These touch `CalendarField`, `TimeField`, `Preferences`, `Workspace`, `ReminderPrompt`, `sw/worker`, `useSchedule`, `Snooze`, `TaskList`, `Completed`, `Search`, `QuickAdd`, `Detail`, `Schedule`, `Settings`, `theme`, the new `browser-preferences.ts`, the quick-add week-start widening in core, `scripts/accessibility.mjs`, the catalog, the screenshots and the report.
- Unchanged code from round 1 was not re-reviewed.

## Previous findings and fix-brief items

| # | Finding(s) | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Preferences focus loss (Claude I-1, Gemini I-4) | **Resolved** | Details below the table. |
| 2 | CalendarField input handling (Gemini I-2, Claude m-1) | **Resolved** | Details below the table. |
| 3 | `useSchedule` RangeError (Gemini I-1) | **Resolved** | `useSchedule.ts:231` checks `isValidIsoPlainDateString(next.date)` first. A hook test and a Workspace test with partial text both exist. |
| 4 | Invalid optimistic zone (Gemini I-3) | **Resolved** | Details below the table. |
| 5 | Calendar popup (Gemini I-5, Claude I-1) | **Resolved** | Details below the table. |
| 6 | Test gaps (Claude I-2, Gemini I-6) | **Resolved** | Details below the table. |
| 7 | weekStart clamp; `name` on date/time inputs | **Resolved** | `CalendarField.tsx:28-30` (test with `-1`). `name` is passed through both fields (`Schedule.tsx:139,150,338`). The a11y script checks focus restore across the breakpoint. |
| 8 | QuickAdd `dateOrder` / `weekStart` | **Resolved** | Details below the table. |
| 9 | Hardcoded 06:00 fallback | **Resolved** | `useSchedule.ts:52` uses `defaultTime`. `Snooze.tsx:54-57` passes `defaultAllDayReminderTime`. |
| 10 | ReminderPrompt edge cases | **Resolved** | Details below the table. |
| 11 | Weekday in day headings; ICU separator | **Resolved** | `views.weekdayDate` and `views.dateTime` are in the catalog. `TaskList.tsx:406` and `view-format.ts:16-21` use them. The a11y marker is updated. |
| 12 | Error placement, notice layout, focus, canonical key | **Resolved** | Details below the table. |
| 13 | Guarded storage reads; TimeField trim | **Resolved** | `browser-preferences.ts` (try/catch with an in-memory fallback) is used by `ZoneNotice`, `TaskList` sort and `theme`. `Settings` also wraps `push.device`. `TimeField.tsx:22` trims. |
| 14 | SW focus timing; report notes | **Resolved** | Details below the table. |

Details for the longer rows:

- **Item 1.**
  - The fieldset uses `aria-busy` instead of `disabled`, and each select uses `aria-disabled` (`Preferences.tsx:68,113,126,138`). `save()` is guarded by `if (saving) return` (`Workspace.tsx:47`).
  - The Apply and Save buttons stay mounted with `aria-disabled` (`Preferences.tsx:103,157`).
  - The `key` on `<Preferences>` is removed. Drafts re-sync through `usePreferenceDraft`, using the same derive-from-props pattern as Detail.
  - Tests cover focus on the date format select and preservation of the other text field's draft across successive versioned saves.
- **Item 2.**
  - Slash parsing only runs when the format is not `yyyy-MM-dd`. It needs 1–2 digit day and month, pads them, and validates the result as ISO. Anything else is emitted as `''`.
  - The raw text stays in `editing` while `editing.iso === value` (`CalendarField.tsx:32-44,70-72`).
  - A parameterized test covers both slash formats, invalid days and ISO mode.
- **Item 4.** `submitZone` normalizes with `normalizeRegionTimeZone` and shows an inline `role="alert"` error before any PATCH (`Preferences.tsx:58-65,98-102`). `ZoneNotice` only ever saves a normalized browser zone, so no unvalidated zone reaches `profile.timeZone`.
- **Item 5.**
  - Day buttons use `h-8 min-w-6 px-0` and the grid uses `text-xs`.
  - When the grid opens, `autoFocus` puts focus on the selected day or on today in the profile zone.
  - `close()` returns focus to the toggle on day pick and on Escape. Escape calls `stopPropagation` for the desktop aside. In the mobile Sheet, `onEscapeKeyDown` prevents dismissal (`Detail.tsx:309-312`).
  - The a11y script now opens the End-date calendar at 320 and 761 px. It asserts containment, ≥24 px targets and focus, runs axe, and checks that Escape returns focus to the toggle.
- **Item 6.** Each of these exists in `Workspace.test.tsx` and `Preferences.test.tsx`:
  - a non-default profile parameterized over US and ISO formats, with a 12 h clock, `weekStart: 7`, 07:15 and `theme: 'dark'`;
  - document class plus `localStorage` assertions for the theme;
  - successive PATCH versions;
  - a 409 whose reload returns a distinct `MM/dd/yyyy` profile at v3;
  - Switch followed by a task refetch;
  - Add reminder → grant → subscribe.

  The report also describes negative controls run against `5eb361b`.
- **Item 8.** `QuickAdd.tsx:44-45`. Core `QuickAddWeekStart` is widened to all seven days. The new `offsetInWeek` formula is equivalent to the old one for monday, saturday and sunday. A midweek test exists.
- **Item 10.**
  - A 401 calls `onExpired`.
  - Both `push_not_configured` and `configured:false` set `publicKey` to null, which hides the button and shows `push.unconfigured`.
  - Success shows `push.saved` in a polite status.
  - Permission refreshes on window `focus`.
  - The config is now prefetched, so `requestPermission` runs inside the user gesture.
- **Item 12.**
  - The error renders inside the Preferences card in Settings, and in the footer elsewhere. It has a Dismiss button and is cleared on navigation (`Workspace.tsx:84,319`).
  - The notice renders inside each `<main>` right after its focusable `h1`.
  - Keep and Switch move focus to that `h1`.
  - The dismissal key uses the normalized profile zone.
- **Item 14.**
  - `focus()` starts before `navigate()` and is not awaited first. `openWindow` runs only when navigate rejects. There are two worker tests.
  - The report covers the Snooze zone change and the theme override.

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **A partial date restored across the mobile breakpoint can bypass the date check.** The relevant code is `apps/web/src/Detail.tsx:121-131` together with `apps/web/src/CalendarField.tsx:62-64`. The date input now has a `name`, so Detail's `attachForm` restores its DOM text when the form moves into or out of the portal. `CalendarField` is a new instance after the move, so its `editing` state is gone.
   - **Steps:** type `15/01/202` (the draft date becomes `''`), cross the breakpoint, then press Save with no further keystroke.
   - **Result:** the DOM shows the restored text, but the custom-validity ref last ran with an empty value, so the form is valid. `editor.patch()` then sends `dueDate: ''`. The server rejects it with a 400, so no data is lost. This only happens when the window is resized in the middle of typing a date.
   - **Fix:** in `attachForm`, skip restoring fields whose state lives in the schedule editor (`date`, `until`, `time`, `reminder-time-*`). Alternatively, have `CalendarField` and `TimeField` dispatch an `input` event, or re-run `setCustomValidity` after a restore.
2. **Only the first same-origin window is tried when a notification is clicked.** In `apps/web/src/sw/worker.ts:26-28`, a rejected `navigate()` now `break`s out of the loop and goes straight to `openWindow`. The old code tried the next same-origin client. The new behaviour matches the brief and is acceptable. Optionally, `continue` to the next client before falling back.
3. **The core change has no core-level test.** `packages/core/src/quick-add/types.ts:7-16` widens `QuickAddWeekStart` to all seven days. Only the web-level Quick Add test covers this. **Fix:** add a `parseQuickAdd` unit test for `next week` and `next friday` with `weekStart: 'wednesday'` in `packages/core`.

## What I verified

- Read both round-1 reviews and the fix brief.
- Read the full `5eb361b..a1e320a` diff of every changed source file, plus the context around the changes:
  - `Workspace.save`;
  - `Detail.attachForm` and the submit path;
  - `Schedule.validationMessage`;
  - `useSchedule.evaluate`;
  - the `push.config` schema;
  - the `<main>`/`h1 tabIndex` targets that `ZoneNotice.focusHeading` relies on.
- Escape handling: the React `stopPropagation` reaches the aside's `onKeyDown` (desktop). Radix's document-level Escape is pre-empted by `onEscapeKeyDown` checking `[data-calendar-open]` (mobile).
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Preferences.test.tsx src/Workspace.test.tsx src/sw/worker.test.ts src/i18n/catalog.test.ts`: **4 files, 153 tests passed.**
- Confirmed the brief-6 coverage markers in the tests by grep (07:15, `MM/dd/yyyy` and `yyyy-MM-dd` rows, `timeFormat24h: false`, `weekStart: 7`, `brinketask.theme` = `dark`, 409 reload to v3, PATCH `version: 2` follow-up).
- `.review-evidence.md` records a passing `quality` check at head `a1e320a`. As instructed, I did not run the full suite, nix checks, smoke, e2e or the test pod.
- No tracked files were modified.

VERDICT: APPROVE
