# Review round 2 of PR #35 by Gemini Neon

## Summary

All 14 items from the round 1 fix brief—covering every BLOCKING/IMPORTANT and MINOR finding from both round 1 reviews—are resolved across commits `0946db4..a1e320a` (`5eb361b..HEAD`). The new diff is clean, well-tested, and passes diff hygiene, i18n catalog checks, and targeted regression runs, with CI/orchestrator quality evidence recorded in `.review-evidence.md`. Only two **MINOR** edge cases remain in the new round 2 changes; neither blocks merge.

---

## Resolution of Round 1 Findings & Fix Brief Items

| Brief item | Previous findings | Status | Evidence |
| --- | --- | --- | --- |
| 1. Focus loss in Preferences | Claude I-1, Gemini I-4 | **Resolved** | `apps/web/src/Preferences.tsx:29, 42-50, 68, 103, 110, 126, 138, 157` replaces `<fieldset disabled>` and disabled selects with `aria-busy` / `aria-disabled` (guarded in `Workspace.tsx:44` and submit handlers), keeps both submit buttons mounted, and uses independent `usePreferenceDraft` hooks after removing `key` on `<Preferences>` (`apps/web/src/Workspace.tsx:390`). Verified by `apps/web/src/Workspace.test.tsx:2079-2123, 2249-2271`. |
| 2. `CalendarField` input handling | Gemini I-2, Claude m-1 | **Resolved** | `apps/web/src/CalendarField.tsx:25, 33-45, 70-74` converts slash-separated input only when `format !== 'yyyy-MM-dd'`, pads month/day with `padStart(2, '0')`, checks `isValidIsoPlainDateString(iso)` before emitting (otherwise `''`), and keeps raw text in `editing: { text, iso }` until blur on a valid selection. Verified by `apps/web/src/Preferences.test.tsx:110-146`. |
| 3. `useSchedule` `RangeError` | Gemini I-1 | **Resolved** | `apps/web/src/useSchedule.ts:231` guards `Temporal.PlainDate.from(next.date)` with `isValidIsoPlainDateString(next.date)`. Verified by `apps/web/src/Workspace.test.tsx:2211-2226`. |
| 4. Invalid optimistic `timeZone` | Gemini I-3 | **Resolved** | `apps/web/src/Preferences.tsx:59-65, 98-102` normalizes via `normalizeRegionTimeZone(zone.trim())`, renders inline alert `prefs.invalidZone` (`apps/web/src/i18n/locales/en.json:274`) on unknown zones without calling `save`, and submits the canonical regional ID. `ZoneNotice` also validates with `normalizeRegionTimeZone`. Verified by `apps/web/src/Workspace.test.tsx:2079-2135`. |
| 5. Calendar popup layout, focus, Escape & a11y audit | Gemini I-5, Claude I-1 | **Resolved** | `apps/web/src/CalendarField.tsx:46-58, 88, 130-142` styles day cells `h-8 min-w-6 px-0` (≥ 24 px targets fitting 7 columns), focuses the selected day or profile-zone today on open via `activeDate`/`autoFocus`, closes on day pick or `Escape` returning focus to `toggle`, and stops propagation while `apps/web/src/Detail.tsx:287-291` prevents mobile `SheetContent` from closing on `Escape` inside `[data-calendar-open]`. `apps/web/scripts/accessibility.mjs:119-162` audits the open calendar at 320 px and 761 px viewports and checks 7-column bounds, ≥ 24 px targets, and `Escape` focus return. Verified by `apps/web/src/Preferences.test.tsx:55-85`. |
| 6. Workspace & regression tests | Claude I-2, Gemini I-6 | **Resolved** | `apps/web/src/Workspace.test.tsx:2039-2305` covers non-default profiles (`MM/dd/yyyy`, `yyyy-MM-dd`, 12 h clock, `defaultAlldayReminderTime: '07:15'`, `weekStart: 7`, `theme: 'dark'`), row labels, new reminder default time, `document.documentElement`/`localStorage` theme sync, successive versioned `PATCH` calls, `409` reload adopting distinct `{ dateFormat: 'MM/dd/yyyy', version: 3 }` for the follow-up `PATCH`, `ZoneNotice` `Switch` refetching tasks, and `Add reminder` → `ReminderPrompt` → `push.subscribe`. Pre-fix failure checks and negative controls are documented in `tasks/P1-T9b-preferences-ui.REPORT.md:38-42`. |
| 7. `CalendarField` `weekStart` clamp & `name` prop | Gemini m-1, Claude m-2 | **Resolved** | `apps/web/src/CalendarField.tsx:29-31` clamps `weekStart` to integer `1..7` (default `1`). `CalendarField.tsx:10, 65`, `TimeField.tsx:8, 35`, and `Schedule.tsx:143, 153, 344` forward `name` to inner inputs so `Detail`'s `attachForm` restores focus across the mobile breakpoint (checked in `apps/web/scripts/accessibility.mjs:149-162` and `apps/web/src/Preferences.test.tsx:143-179`). |
| 8. `QuickAdd` `dateOrder` & `weekStart` | Gemini m-2 | **Resolved** | `apps/web/src/QuickAdd.tsx:44-45` passes `dateOrder` and `weekStart` from the profile; `packages/core/src/quick-add/{types,lang-en,index}.ts` and `packages/core/src/index.ts` cleanly generalize `QuickAddWeekStart` to all 7 weekdays via `QUICK_ADD_WEEK_STARTS`. Verified by `apps/web/src/Workspace.test.tsx:2188-2194, 2299-2305`. |
| 9. `Snooze` & `useSchedule` default all-day time fallback | Gemini m-3 | **Resolved** | `apps/web/src/Snooze.tsx:55-58` passes `defaultAllDayReminderTime: Temporal.PlainTime.from(profile.defaultAlldayReminderTime)` and `apps/web/src/useSchedule.ts:37, 52, 183-190` uses `profile.defaultAlldayReminderTime` instead of `DEFAULT_ALLDAY_REMINDER_TIME_STR`. Verified by `apps/web/src/Workspace.test.tsx:2169-2206`. |
| 10. `ReminderPrompt` edge cases | Gemini m-4, Claude m-7 | **Resolved** | `apps/web/src/ReminderPrompt.tsx:15-99` handles `401` (`onExpired`, wired via `TaskList.tsx:626` → `Detail.tsx:220` → `Schedule.tsx:362`), `push_not_configured` and `publicKey === null` (`push.unconfigured`), polite `<p role="status">` showing `push.saved` on success, and `window` `focus` permission refresh. Verified by `apps/web/src/Preferences.test.tsx:204-245` and `apps/web/src/Workspace.test.tsx:2228-2247`. |
| 11. Next 7 Days weekday headings & ICU date/time separator | Claude m-3, Claude m-4 | **Resolved** | `apps/web/src/TaskList.tsx:406-411, 491` formats day headings with `views.weekdayDate` (`"{weekday}, {date}"`); `apps/web/src/view-format.ts:16-39` uses `views.dateTime` (`"{date}, {time}"`) across `TaskList`, `Completed`, `QuickAdd`, `Search`, and `Snooze`. Verified by `apps/web/src/Preferences.test.tsx:247-259`, `apps/web/src/Workspace.test.tsx:1496`, `apps/web/src/accessibility.test.tsx:32`, and `apps/web/scripts/accessibility.mjs:225`. |
| 12. `preferenceError` & `ZoneNotice` layout, focus & canonical key | Claude m-5, Gemini m-5, Gemini m-6 | **Resolved** | `apps/web/src/Workspace.tsx:84, 241-249, 319, 328, 389-447` renders `errorNotice` (with `Dismiss`) inside the Preferences card on Settings (or below `ThemeSelect` in the sidebar footer), clears it on navigation, and renders `ZoneNotice` inside `<main>` on every view (confirmed in updated `preferences-light.png` and `preferences-dark.png`). `apps/web/src/Preferences.tsx:167-197` keys dismissals on normalized `profileZone` and focuses `<main> h1[tabIndex=-1]` on `Switch`/`Keep`. Verified by `apps/web/src/Preferences.test.tsx:181-202` and `apps/web/src/Workspace.test.tsx:2066-2070, 2137-2146, 2286-2293`. |
| 13. Storage-guarded reads & `TimeField` trimming | Claude m-8, Gemini m-7 | **Resolved** | `apps/web/src/browser-preferences.ts` wraps `localStorage` access in `try/catch` (used by `ZoneNotice`, `theme.ts`, and `TaskList.tsx`), and `apps/web/src/Settings.tsx:37-44` guards `push.device(user)`. `apps/web/src/TimeField.tsx:22-24` trims input before 12 h parsing. Verified by `apps/web/src/Preferences.test.tsx:163-202` and `apps/web/src/Workspace.test.tsx:2273-2297`. |
| 14. SW `notificationclick` & report notes | Claude m-6, Claude m-9, Claude m-10 | **Resolved** | `apps/web/src/sw/worker.ts:23-29` starts `client.focus().catch(() => undefined)` immediately alongside `client.navigate(url)` in `Promise.all` and falls back to `openWindow(url)` only when `navigate` rejects; updated tests in `apps/web/src/sw/worker.test.ts:43-69` cover all three outcomes. `tasks/P1-T9b-preferences-ui.REPORT.md:34` documents both the Snooze fired-at profile zone and server theme override on upgrade. |

---

## Findings on New Round 2 Changes (`5eb361b..HEAD`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Module-level `volatile` fallback map in `browser-preferences.ts` introduces a test-order dependency**
   - **Location:** `apps/web/src/browser-preferences.ts:2-21` (exercised by `apps/web/src/Workspace.test.tsx:2137-2156, 2273-2297`)
   - **Details:** When `localStorage.setItem` throws, `writeBrowserPreference` stores the value in the module-level `volatile` `Map`, and `readBrowserPreference` always checks `volatile` before `localStorage`. Because test teardown calls `localStorage.clear()` without clearing `volatile`, a blocked-storage test that clicks `Keep` leaks that dismissed zone key into later tests in the same worker. Confirmed by running the two `Workspace.test.tsx` zone-notice tests with `--sequence.shuffle --sequence.seed=2`: `shows the zone notice in Settings even when browser storage is unavailable` runs first and causes `switches browser zone, focuses the main heading and refetches tasks after confirmation` to fail looking for the `Switch` button.
   - **Fix:** Export a `clearBrowserPreferences()` helper from `apps/web/src/browser-preferences.ts` (`volatile.clear()`) and invoke it in `afterEach` of `apps/web/src/Workspace.test.tsx` and `apps/web/src/Preferences.test.tsx`.

2. **Stale `invalidZone` alert persists if `profile.timeZone` changes externally**
   - **Location:** `apps/web/src/Preferences.tsx:56-66`
   - **Details:** If a user enters an unknown zone (e.g., `Mars/Phobos`) and submits, `invalidZone` becomes `true` and renders `"Choose a valid regional time zone or UTC."` with `aria-invalid="true"`. If the user then clicks `Switch` in the `ZoneNotice` banner directly above (or a `409` reload updates `profile.timeZone`), `usePreferenceDraft(profile.timeZone)` resets the input text to the valid new zone, while `invalidZone` remains `true` until the user edits the input again.
   - **Fix:** Clear `invalidZone` whenever `profile.timeZone` changes (e.g., track `invalidZone` with the same render-time prop-sync check used in `usePreferenceDraft`, or store `invalidFor: string | null` and compare against `zone`).

---

## What I Verified

- **Evidence reviewed (`.review-evidence.md`):** Confirmed orchestrator quality build passed on `a1e320a` (`nix build .#checks.x86_64-linux.quality` exit 0) and diff hygiene/leakage checks are clean.
- **Full round 2 diff inspection (`5eb361b..HEAD`, 31 files, +935 / −165):** Read every changed production, core, script, i18n, and test file (`browser-preferences.ts`, `Preferences.tsx`, `Settings.tsx`, `Workspace.tsx`, `ReminderPrompt.tsx`, `CalendarField.tsx`, `TimeField.tsx`, `Schedule.tsx`, `useSchedule.ts`, `Detail.tsx`, `QuickAdd.tsx`, `Snooze.tsx`, `TaskList.tsx`, `Completed.tsx`, `Search.tsx`, `view-format.ts`, `theme.ts`, `sw/worker.ts`, `i18n/locales/en.json`, `scripts/accessibility.mjs`, `packages/core/src/quick-add/{types,lang-en,index}.ts`, `packages/core/src/index.ts`, `Preferences.test.tsx`, `Workspace.test.tsx`, `sw/worker.test.ts`, `accessibility.test.tsx`, `tasks/P1-T9b-preferences-ui.REPORT.md`) and inspected both updated screenshots (`design/shots/impl/preferences-light.png`, `design/shots/impl/preferences-dark.png`).
- **Diff hygiene & private-data check:** `git diff --check 5eb361b..HEAD` and grep of added/changed non-report lines for `file://`, `/home/`, and private IP patterns: exit `0`, zero matches.
- **Targeted unit & regression tests:**
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Preferences.test.tsx src/sw/worker.test.ts`: **2 files, 23 tests passed**.
  - `nix develop -c pnpm --filter @brinketask/core exec vitest run src/quick-add/parser.test.ts`: **1 file, 128 tests passed**.
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/i18n/catalog.test.ts`: **1 file, 1 test passed**.
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "<11 new preference test patterns>"`: **13 passed (116 skipped)**.
  - Targeted suspicion check (`vitest run src/Workspace.test.tsx -t "switches browser zone|storage is unavailable" --sequence.shuffle --sequence.seed=2`): **1 failed, 1 passed**, confirming Minor 1 (`volatile` leak across shuffled tests).
- **Working tree check:** `git status --short` clean (only untracked `.review-evidence.md`). Did not run the full suite, `nix flake check`, test-env pod, smoke, or E2E per the verification policy.

VERDICT: APPROVE
