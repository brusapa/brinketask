# Review of PR #35 by Gemini Neon

## Summary

PR #35 implements P1-T9b (Preferences UI, browser time zone notice, inline notification enrollment prompts for issue #20, and the remaining issue #17 Settings/push minors) cleanly and concisely:

- Adds the Preferences section in Settings (`Preferences.tsx`, `zones.ts`) wired to versioned `PATCH /api/v1/me` with optimistic updates, 409 conflict reload, and theme synchronization (`Workspace.tsx`, `theme.ts`).
- Adds the dismissible browser time zone notice (`ZoneNotice`) with canonical zone comparison via `normalizeRegionTimeZone`, per-user/zone-pair dismissal in `localStorage`, and view refresh on time zone switch.
- Applies date/time formatting preferences (`view-format.ts`, `CalendarField.tsx`, `TimeField.tsx`) across task lists, Next 7 Days headings, Completed, Search, QuickAdd chips, Snooze, and Recurrence editors, and seeds new all-day reminders with `profile.defaultAlldayReminderTime`.
- Adds inline reminder notification enrollment (`ReminderPrompt.tsx`), browser/OS device label prefill without blocking on empty labels (`push.ts`, `Settings.tsx`), and resolves the issue #17 minors (`aria-current`, `pushError` clearing, non-current device removal test, permission denial from `default`, `discardDevice()` fingerprint check, and SW `open()` navigate-before-focus).
- i18n catalog check passes with all new strings in `apps/web/src/i18n/locales/en.json`, and light/dark screenshots + implementation report are clean of private data.

However, targeted inspection and reproduction uncovered several **IMPORTANT** defects in `CalendarField`/`useSchedule`, optimistic `timeZone` handling, `Preferences` focus/remount behavior, calendar layout/a11y auditing, and test coverage gaps against Deliverable 5 that need to be addressed before merge.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **`useSchedule` crashes with an uncaught `RangeError` when choosing a recurrence preset while `Due date` holds a partial date**
   - **Location:** `apps/web/src/useSchedule.ts:230-231` (triggered by `apps/web/src/CalendarField.tsx:26-32`)
   - **Details:** Previously, `<Input type="date">` only emitted `""` or valid ISO `YYYY-MM-DD`. Replacing it with a free-text `CalendarField` allows partial or invalid strings (e.g., `'15/01/202'`) into `draft.date`. When the user then changes `Repeat` to any preset (`weekly`, `monthly_on_day`, `monthly_on_weekday`), `update()` executes `Temporal.PlainDate.from(next.date)` with no validity guard or `try/catch`, throwing an uncaught `RangeError` inside the state updater and crashing the React tree (reproduced).
   - **Fix:** Guard `useSchedule.ts:230` with `isValidIsoPlainDateString(next.date)` before calling `Temporal.PlainDate.from(next.date)`.

2. **`CalendarField` corrupts user input mid-edit in `dd/MM/yyyy` / `MM/dd/yyyy` formats and mis-parses `/` in `yyyy-MM-dd` mode**
   - **Location:** `apps/web/src/CalendarField.tsx:26-32, 43`
   - **Details:** In `edit(text)`, any string with three `/`-separated segments and a 4-character third segment is unconditionally rearranged into `[y, b, a].join('-')` (or `[y, a, b].join('-')`) and passed to `change()`. When a user edits `'15/01/2026'` by deleting one digit from the day (`'1/01/2026'`) or month (`'15/1/2026'`), or enters an invalid date like `'32/01/2026'`, `change()` receives `'2026-01-1'` / `'2026-01-32'`. Because `isValidIsoPlainDateString` returns `false`, `<Input value={selected ? dateLabel(selected, format) : value} />` immediately rewrites the input box under the user's cursor to `'2026-01-1'` (reproduced). In addition, `edit()` still splits on `/` and parses as `dd/MM/yyyy` even when `profile.dateFormat === 'yyyy-MM-dd'`.
   - **Fix:** Only convert slash-separated input when `format !== 'yyyy-MM-dd'`, require two-digit day/month and a valid ISO date (`isValidIsoPlainDateString(iso)`) before emitting the ISO string, and otherwise pass `text` unchanged (or maintain an `editing` draft string like `TimeField.tsx` does) so in-progress typing and invalid dates are never rewritten into malformed ISO strings.

3. **Optimistically storing an unvalidated `timeZone` in `profile` can crash views with `RangeError`**
   - **Location:** `apps/web/src/Workspace.tsx:50`, `apps/web/src/Preferences.tsx:46-50`
   - **Details:** `Preferences.tsx` submits any non-empty trimmed string from the Time zone input directly to `save({ timeZone: value })` without validating it via `normalizeRegionTimeZone`. `Workspace.tsx:50` immediately applies `setProfile({ ...profile, ...patch })`. If the user types an invalid zone (e.g., `'Mars/Phobos'`) and navigates to Inbox/Today/Completed or opens Search before the `400` response settles, `Temporal` calls using `profile.timeZone` (`QuickAdd.tsx:36`, `view-format.ts:27`, `CalendarField.tsx:57`, `Snooze.tsx:54`) throw an uncaught `RangeError: Invalid time zone` and crash the app (reproduced).
   - **Fix:** Validate/canonicalize the entered zone in `Preferences.tsx` with `normalizeRegionTimeZone` (e.g., setting custom validity or inline error for unknown zones), and/or guard the optimistic update in `Workspace.tsx:50` so an unvalidated `patch.timeZone` is not applied to `profile.timeZone` until the server confirms it.

4. **Remounting `<Preferences>` via `key` drops keyboard focus on save/rollback and wipes unsaved edits**
   - **Location:** `apps/web/src/Workspace.tsx:377-380`, `apps/web/src/Preferences.tsx:44-45`
   - **Details:** `<Preferences key={profile.timeZone + ':' + profile.defaultAlldayReminderTime} ... />` unmounts and remounts the entire Preferences `<fieldset>` whenever `timeZone` or `defaultAlldayReminderTime` changes (on optimistic save, server canonicalization such as `US/Eastern` → `America/New_York`, 400/409 rollback, or 409 reload). Submitting Time zone or Default all-day reminder time with Enter immediately destroys the focused input and drops focus to `document.body` (reproduced), and saving one text field discards any unsaved edit in the other.
   - **Fix:** Remove the `key` prop on `<Preferences>` and synchronize local `zone` and `time` state when `profile.timeZone` / `profile.defaultAlldayReminderTime` change (matching the existing pattern in `apps/web/src/Detail.tsx:114-115` and `apps/web/src/useSchedule.ts:184-189`). Also restore focus appropriately when the submit button unmounts after a successful click.

5. **Calendar popup day buttons overflow narrow containers, drop focus on selection, and are excluded from the a11y audit**
   - **Location:** `apps/web/src/CalendarField.tsx:87-115`, `apps/web/scripts/accessibility.mjs:116-119`
   - **Details:** Each day cell in the 7-column grid renders a default-sized `<Button>` (`h-9 px-4 py-2`, 32 px horizontal padding alone → ~48 px minimum per column, ~336 px total). Inside the desktop Detail panel (`w-[min(31vw,23rem)]` with `p-6` → 304 px inner width, or 280 px inside the Recurrence `fieldset` for `End date`), the 7-column grid overflows its container horizontally. Additionally, clicking a day calls `setMonth(undefined)` and unmounts the clicked button without moving focus back to the toggle button or input, dropping focus to `document.body`. Finally, `apps/web/scripts/accessibility.mjs` never opens the `CalendarField` popup during `Task details`, so the new calendar UI is not checked by axe-core or the 24 px target-size check.
   - **Fix:** Style day buttons with `size="sm"` or `className="h-9 min-w-6 px-0"` (keeping ≥ 24 px touch targets while fitting comfortably in 7 columns), restore focus to the calendar toggle button or input when closing the popup via day click (and handle `Escape` to close the calendar before closing the Detail panel), and open the calendar popup during `audit('Task details')` in `apps/web/scripts/accessibility.mjs`.

6. **Test coverage gaps against Deliverable 5 and `docs/CONVENTIONS.md` §11**
   - **Location:** `apps/web/src/Workspace.test.tsx:2029-2054`, `apps/web/src/Preferences.test.tsx:1-77`
   - **Details:** Deliverable 5 requires tests for *"preferences load/save/rollback, formatting applied, zone notice logic (differs / same / dismissed / switched), prompt shown only in `default`, denied explanation, label prefill"*. Several core flows lack assertions or fail a negative control:
     - **409 reload not proven:** In `Workspace.test.tsx:2029-2054`, the `409` case reuses the default `GET /api/v1/me` mock returning the same `{ version: 1, dateFormat: 'dd/MM/yyyy' }`. Even if the `GET /me` reload on 409 were deleted, this test would still pass via local rollback alone.
     - **No successful preference save test:** No test verifies `PATCH /api/v1/me` returning `200` with incremented `version: 2`, updating subsequent patch versions, syncing `theme` to `document.documentElement`/`localStorage`, or applying `defaultAlldayReminderTime` when clicking "Add reminder".
     - **No formatting-applied coverage for non-default preferences:** No test exercises `MM/dd/yyyy`, `yyyy-MM-dd`, 12-hour `timeFormat24h: false` rendering, or `TimeField` 12h/24h input parsing.
     - **No view refresh assertion on zone switch:** `Preferences.test.tsx:18-40` only asserts `expect(save).toHaveBeenCalledWith({ timeZone: browser })` on a mock; nothing verifies that `Workspace` refreshes views after a confirmed time zone change.
     - **No `Schedule` + `ReminderPrompt` granted-subscription test:** `Preferences.test.tsx:57-77` only tests `requestPermission` resolving to `'denied'` in isolation; nothing verifies that clicking "Add reminder" renders `ReminderPrompt` or that granting permission calls `push.subscribe`.
   - **Fix:** Expand `Preferences.test.tsx` and `Workspace.test.tsx` to cover: (1) successful preference saves (including `version` increment, theme application, and `defaultAlldayReminderTime` on new reminders), (2) a `409` test where `GET /api/v1/me` returns a newer server state (`version: 2` and a distinct preference value) and a follow-up edit sends `version: 2`, (3) switching time zone in `ZoneNotice` triggering view re-fetch, (4) `MM/dd/yyyy` / `yyyy-MM-dd` / 12-hour `TimeField` and `view-format` formatting, (5) `ReminderPrompt` shown on "Add reminder" and subscribing on `'granted'`, plus regression tests for Findings 1–4.

---

### MINOR

1. **`CalendarField` does not clamp out-of-range `weekStart` values from the loose read schema**
   - **Location:** `apps/web/src/CalendarField.tsx:24`
   - **Details:** `meResponseSchema` accepts loose `weekStart` values for forward compatibility. `Number(profile.weekStart) || 1` allows integers outside `1..7` (e.g., `8` or `-1`), where JS `(month.dayOfWeek - firstWeekday + 7) % 7` can become negative and produce invalid `gridColumnStart` / offset values.
   - **Fix:** Normalize with `const n = Number(profile.weekStart); const firstWeekday = Number.isInteger(n) && n >= 1 && n <= 7 ? n : 1;`.

2. **`QuickAdd` does not pass `dateOrder` or `weekStart` preferences to `parseQuickAdd`**
   - **Location:** `apps/web/src/QuickAdd.tsx:35-40`
   - **Details:** `@brinketask/core`'s `parseQuickAdd` already supports `dateOrder: 'dmy' | 'mdy'` and `weekStart: 'monday' | 'sunday' | 'saturday'`, but `QuickAdd.tsx` omits them. Users configured for `MM/dd/yyyy` or Sunday week start still get `dd/mm` / Monday parsing when typing numeric dates or `next week` in QuickAdd.
   - **Fix:** Pass `dateOrder: profile.dateFormat === 'MM/dd/yyyy' ? 'mdy' : 'dmy'` and map `weekStart` (`1` → `'monday'`, `6` → `'saturday'`, `7` → `'sunday'`).

3. **Fallback all-day reminder time in `Snooze` and `useSchedule` still uses hardcoded `06:00`**
   - **Location:** `apps/web/src/Snooze.tsx:54`, `apps/web/src/useSchedule.ts:51`
   - **Details:** Although the server snapshots `at_time` on write, if an all-day reminder ever arrives with `atTime: null`, `Snooze` calls `computeReminderFireAt` without `defaultAllDayReminderTime` and `useSchedule` falls back to `DEFAULT_ALLDAY_REMINDER_TIME_STR` instead of `profile.defaultAlldayReminderTime`.
   - **Fix:** Pass `defaultAllDayReminderTime: Temporal.PlainTime.from(profile.defaultAlldayReminderTime)` in `Snooze.tsx:54` and pass `profile.defaultAlldayReminderTime` into `useSchedule` for the `initial()` fallback.

4. **`ReminderPrompt` edge cases (session expiry, unconfigured push, focus/status feedback, focus refresh)**
   - **Location:** `apps/web/src/ReminderPrompt.tsx:10-44`
   - **Details:** (a) If `push.config()` / `push.subscribe()` returns `401`, `onExpired` is not invoked; (b) if push is unconfigured on the server (`!publicKey`), it still prompts for browser permission and then reports `push.syncFailed` instead of `push.unconfigured`; (c) on grant + subscribe success, the button unmounts without a status message or focus restoration; (d) unlike `Settings.tsx:58-63`, `permission` does not refresh on `window` `focus` if the user re-enables notifications in browser settings.
   - **Fix:** Pass `onExpired`, handle `401` and `!publicKey`, show a brief `role="status"` confirmation (e.g., `push.saved`) on success, and listen to `window` `focus` to keep `permission` current.

5. **`preferenceError` banner has no dismiss action, persists across views, and sits outside landmarks**
   - **Location:** `apps/web/src/Workspace.tsx:440-444`
   - **Details:** Once a preference save fails, `preferenceError` remains rendered at the top of the viewport outside any landmark even after navigating away from Settings, with no way to dismiss it other than saving another preference.
   - **Fix:** Add a dismiss button (or clear it on navigation/render inside a labelled region) so stale preference errors do not linger across views.

6. **`ZoneNotice` drops focus on dismiss/switch and keys on raw `profile.timeZone`**
   - **Location:** `apps/web/src/Preferences.tsx:136, 151-163`
   - **Details:** Clicking `Switch` or `Keep` removes `<aside>` immediately without moving focus, dropping focus to `document.body`. Also, `key` uses `profile.timeZone` rather than `normalizeRegionTimeZone(profile.timeZone) ?? profile.timeZone`.
   - **Fix:** Move focus to the main heading (or active landmark) when dismissing/switching `ZoneNotice`, and use the normalized profile zone in the dismissal key.

7. **`TimeField` does not trim surrounding whitespace in 12-hour input**
   - **Location:** `apps/web/src/TimeField.tsx:16`
   - **Details:** Typing `'06:30 PM '` (trailing space) fails the anchored regex because `text` is not trimmed before matching.
   - **Fix:** Run the regex against `text.trim()`.

---

## What I Verified

- **Evidence reviewed (`.review-evidence.md`):** Confirmed CI/orchestrator quality build passed at head (`nix build .#checks.x86_64-linux.quality`: core 593, web 236, server 399), `git diff --check` clean, and no leakage.
- **Full diff & source audit:** Reviewed `git diff origin/main...HEAD` (27 files, +859/-117), `tasks/P1-T9b-preferences-ui.md`, `tasks/P1-T9b-preferences-ui.REPORT.md`, `SPEC-MVP.md`, `docs/api.md`, `docs/CONVENTIONS.md`, both screenshots (`design/shots/impl/preferences-light.png`, `design/shots/impl/preferences-dark.png`), and surrounding web components (`Workspace.tsx`, `Settings.tsx`, `Preferences.tsx`, `CalendarField.tsx`, `TimeField.tsx`, `ReminderPrompt.tsx`, `Schedule.tsx`, `useSchedule.ts`, `Detail.tsx`, `Snooze.tsx`, `TaskList.tsx`, `Completed.tsx`, `QuickAdd.tsx`, `Search.tsx`, `push.ts`, `sw/worker.ts`, `theme.ts`, `view-format.ts`, `zones.ts`, `i18n/catalog.test.ts`, `scripts/accessibility.mjs`).
- **Whitespace & leakage check:**
  - `git diff --check origin/main...HEAD` + regex grep for `file://`, `/home/`, private IPs: exit `0`, zero matches.
- **Targeted unit tests:**
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Preferences.test.tsx src/Settings.test.tsx src/Workspace.push.test.tsx src/sw/worker.test.ts src/i18n/catalog.test.ts`: **5 files, 36 tests passed**.
- **Targeted reproduction tests (scratch Vitest harness outside the repo):**
  - Confirmed all 4 reproduced behaviors (4/4 passed):
    1. `CalendarField` rewriting `'1/01/2026'` to `'2026-01-1'` when editing `'15/01/2026'` in `dd/MM/yyyy` mode;
    2. `useSchedule` throwing uncaught `RangeError` on changing `Repeat` preset with partial date `'15/01/202'`;
    3. Optimistic invalid `timeZone` (`'Mars/Phobos'`) throwing uncaught `RangeError` when navigating to Inbox while `PATCH /api/v1/me` is in flight;
    4. Submitting `Time zone` with Enter dropping focus to `document.body` due to `<Preferences>` `key` remount.
- **Working tree check:** `git status --short` clean (only untracked `.review-evidence.md`). Did not run the full test suite, `nix flake check`, smoke, or E2E per the verification policy.

VERDICT: CHANGES_REQUESTED
