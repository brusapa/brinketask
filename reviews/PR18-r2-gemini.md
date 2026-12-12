# Review round 2 of PR #18 by Gemini 4 Neon

## Summary

All 5 IMPORTANT and 4 MINOR findings from the Gemini round-1 review, all 3 IMPORTANT and 11 MINOR findings from the Claude round-1 review, and all 15 items in the fix round 1 brief have been resolved in commits `f4f735a`..`4579502` (delta from `47829ce..HEAD`: 14 files, web-only + refreshed screenshots + report, no server or core changes). No regressions or blocking/important issues were found in the round-2 diff; two minor edge-case polish notes are listed below.

---

## Resolution of Round 1 Findings & Fix Brief Items

| Item | Previous findings | Status | Evidence |
| --- | --- | --- | --- |
| 1. Custom recurrence validity & core constants | Gemini I-1, Claude m-7 | **Resolved** | Weekday picker renders only when `d.preset === 'weekly' \|\| (d.preset === 'custom' && d.frequency === 'WEEKLY')` (`apps/web/src/Schedule.tsx:192`); `byDay` is passed to `buildEditorRRule` only for `WEEKLY` (`apps/web/src/useSchedule.ts:103`); changing `frequency` clears `days: []` (`apps/web/src/Schedule.tsx:95`). Hard-coded limits replaced with `@brinketask/core` exports `MAX_RRULE_INTERVAL_BY_FREQ`, `MAX_RRULE_COUNT`, `MAX_RRULE_UNTIL_YEAR`, `MAX_REMINDER_OFFSET_MINUTES`, `MAX_REMINDER_DAYS_BEFORE` (`apps/web/src/Schedule.tsx:9-15,112-125,189,235,289-290`); `packages/core` needed no edits. Regression test: `apps/web/src/Workspace.test.tsx:827-842`. |
| 2. Bounded preview & `repeatFrom=completion` arithmetic | Gemini I-2 | **Resolved** | Preview advances civil dates via `@brinketask/core`'s `nextOccurrence` (`apps/web/src/useSchedule.ts:144-168`), stopping cleanly on `status === 'ended'` so sparse valid rules (`YEARLY;INTERVAL=150`) show 2 dates and save, matching core's Temporal `constrain` arithmetic for `completion` (`Jan 31`, `Feb 28`, `Mar 28`), and guarding the initial `due` entry against `parsed.count` and inclusive `parsed.until` (`apps/web/src/useSchedule.ts:148-151`). Regression tests: `apps/web/src/Workspace.test.tsx:843-876`. |
| 3. Separate inline draft-validation errors | Claude m-6 | **Resolved** | `evaluate()` separates `RecurrenceExhaustedError` (`'recurrence_exhausted'`) from `RRuleParseError`/`RangeError` (`'invalid_rrule'`) (`apps/web/src/useSchedule.ts:171-178`). `validationMessage()` displays field-range (`schedule.numberRange`), end-year (`schedule.endRange`), missing date (`errors.invalid_date`), and exhausted-rule (`errors.recurrence_exhausted`) messages inline inside `<div aria-live="assertive">` in the Recurrence fieldset (`apps/web/src/Schedule.tsx:108-127,185`), and `Detail.tsx:103-104` no longer routes all failures to a single global alert. Regression tests: `apps/web/src/Workspace.test.tsx:787-798,877-897`. |
| 4. Focus after Yes/No in complete-subtasks dialog | Claude I-1, Gemini I-3 | **Resolved** | For `completeSubtasks !== undefined`, `complete()` computes the neighbor checkbox (`complete-<neighbor.id>`) or `#quick-add` and stores it in `closeFocus.current` rather than calling `.focus()` while the modal focus trap is mounted (`apps/web/src/TaskList.tsx:174-181`). `DialogContent`'s `onCloseAutoFocus` prevents default and focuses `closeFocus.current` once unmounted (`apps/web/src/TaskList.tsx:334-337`). Regression test asserts `document.activeElement` for `Yes`, `No`, and `Cancel` (`apps/web/src/Workspace.test.tsx:614-641`). |
| 5. Dedicated Skip action & `aria-disabled` controls | Claude m-5, Gemini I-3 | **Resolved** | `skip(task)` is its own action sharing `showCompletion` without hiding the row or moving focus out of the Detail panel (`apps/web/src/TaskList.tsx:147-173`). Skip (`apps/web/src/Detail.tsx:160-168`) and Snooze (`apps/web/src/Snooze.tsx:84-94`) buttons use `aria-disabled={busy}` plus `if (!busy)` guards instead of `disabled`. Regression tests: `apps/web/src/Workspace.test.tsx:668-680,898-922`. |
| 6. Snooze 404 refresh & bogus conflict test | Claude I-2, Claude m-13 | **Resolved** | On snooze `not_found`, `apps/web/src/TaskList.tsx:215-217` re-fetches `api.get(task.id)`, replaces the row, and notifies `"This reminder has changed."` (`role="status"`); only a `404` from that `GET` drops the task via `run()` (`apps/web/src/TaskList.tsx:117-121`). Removed the impossible `version_conflict` snooze case from `apps/web/src/Workspace.test.tsx:743-772` and added 200/404/503 GET-refresh tests (`apps/web/src/Workspace.test.tsx:923-956`). |
| 7. Non-alarming snooze outcomes, hiding controls, API gap | Claude m-10 | **Resolved** | `not_fired`, `stale_occurrence`, and `already_handled` (200 and 409) render as neutral status notices without `error: true` (`apps/web/src/TaskList.tsx:200-214`). Successful snoozes (and `200 already_handled`) store `{ original, fireAt }` in `snoozedFirings` (`apps/web/src/TaskList.tsx:193,198-199`) and `apps/web/src/Snooze.tsx:55-72` hides the buttons until `fireAt` (persisting across Detail close/reopen and invalidating if `original` changes). The `expired`-job → `stale_occurrence` gap and reload limitation are documented in `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md:53-55`. Regression tests: `apps/web/src/Workspace.test.tsx:668-742`. |
| 8. Localized ICU recurrence summaries & lists | Claude I-3, Gemini m-1, Claude m-8 | **Resolved** | `apps/web/src/Schedule.tsx:45-83` and `apps/web/src/i18n/locales/en.json:143-153` provide one ICU template per frequency with interval pluralization, `Intl.ListFormat` for weekday/month/preview lists, `selectordinal` positions (including `Last`), month day, annual date, and `count`/`until` bounds. Position select uses `schedule.position` (`apps/web/src/Schedule.tsx:220-222`). Table test checks exact summaries for all presets plus `count`, `until`, and stored `YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=4` (`apps/web/src/Workspace.test.tsx:534-591,816-826`). |
| 9. `Repeat from: Completion` for plain MONTHLY/YEARLY | Gemini I-4 | **Resolved** | `apps/web/src/useSchedule.ts:126-135` enables `Completion` whenever `!parsed.byDay && !parsed.byMonthDay && !parsed.byMonth`, strips `RSCALE`/`SKIP`/`WKST` via core `formatRRule` (`skip: 'OMIT'`, no `rscale`), re-parses with `parseRRule`, and validates via `validateRepeatFromRule(parsed, 'completion')`. Regression tests cover `yearly`, `custom MONTHLY`, and `custom YEARLY` (`apps/web/src/Workspace.test.tsx:957-975`). |
| 10. Effective restart-series warning | Gemini I-5, Claude m-4 | **Resolved** | `evaluate()` computes the effective `from = completion ? d.from : 'due'` (`apps/web/src/useSchedule.ts:137`), shared by `patch()` (`apps/web/src/useSchedule.ts:199-203`) and the restart check `task.rrule && result.rule && (result.rule !== task.rrule || result.from !== task.repeatFrom)` (`apps/web/src/Schedule.tsx:260-264`), suppressing the warning for `None`, invalid drafts, and stale `d.from`. Regression test: `apps/web/src/Workspace.test.tsx:976-992`. |
| 11. Preserve reminders on kind round-trip | Gemini m-2 | **Resolved** | `changeKind` caches `{ reminders, remindersEdited }` per `TaskDateKind` in `reminderDrafts` (`apps/web/src/useSchedule.ts:214-225`), restoring original or edited reminders and edit state when returning to a date type. Regression tests cover both `edited: false` and `edited: true` (`apps/web/src/Workspace.test.tsx:1004-1017`). |
| 12. Defaults from due date & largest exact reminder unit | Claude m-9 | **Resolved** | Existing timed reminders load in `days` / `hours` / `minutes` by exact divisibility (`apps/web/src/useSchedule.ts:39-51`); switching presets derives `weekly` day, `monthly_on_day` day, and `monthly_on_weekday` weekday + nth/last position from the draft due date (`apps/web/src/useSchedule.ts:229-238`). Regression tests: `apps/web/src/Workspace.test.tsx:1018-1051`. |
| 13. Announce schedule warnings | Claude m-11 | **Resolved** | Date-kind removal/redefinition warnings (`apps/web/src/Schedule.tsx:163-167`) and restart-series warning (`apps/web/src/Schedule.tsx:259-265`) render inside persistent `<div role="status">` containers. Regression tests: `apps/web/src/Workspace.test.tsx:976-1003`. |
| 14. Standard shadcn `Dialog` primitive & `No` button variant | Claude m-12, Gemini m-3 | **Resolved** | Added `apps/web/src/components/ui/dialog.tsx` on `@radix-ui/react-dialog` with `max-w-[calc(100%-2rem)]` and `data-slot="dialog-content"`, wired into `apps/web/src/TaskList.tsx:9,325-359` with `variant="outline"` on `No` (`TaskList.tsx:347`). Asserted in `apps/web/src/Workspace.test.tsx:618-620`. |
| 15. Tests, i18n hygiene, screenshots & report | Gemini m-4, Claude m-13, Claude m-14 | **Resolved** | Translation key guard covers all 7 source files including `Schedule.tsx` and `Snooze.tsx` (`apps/web/src/Workspace.test.tsx:422-494`); added tests for pinning/unpinning `timeZone` (`1052-1059`), `dateKind: 'none'` warning + PATCH (`1060-1068`), and subtask recurrence hiding (`1069-1074`); pruned unused `detail.{date,repeats,minutes,days}` from `apps/web/src/i18n/locales/en.json`. Refreshed all 4 synthetic-data screenshots in `design/shots/impl/` and added a `Fix round 1` section with verbatim command outputs and commit subjects to `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md:45-156` (marking the initial section historical). |

---

## New Findings (Round 2 Diff `47829ce..HEAD`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Stored `BYMONTHDAY=-1` renders `"on the last"` without `"day"`** (`apps/web/src/Schedule.tsx:61`, `apps/web/src/i18n/locales/en.json:148`)
   - `@brinketask/core` allows `BYMONTHDAY=-1` (last day of month) on stored rules created via the API. `summary()` maps `n = -1` through `ordinal(-1)` (`"last"`) and `summary.monthDay` (`"the {position}"`), producing `"Every month on the last"` (or `"Every year on the last in March"`).
   - **Fix:** Add a dedicated message or selector in `apps/web/src/i18n/locales/en.json:148` (e.g., `"monthDay": "{last, select, yes {the last day} other {the {position}}}"`) and pass `last: n === -1 ? 'yes' : 'no'` at `apps/web/src/Schedule.tsx:61` (and `'no'` at line 70).

2. **`update({ preset })` parses `next.date` without a validity guard** (`apps/web/src/useSchedule.ts:229-230`)
   - Native `<input type="date">` emits only `""` or valid `YYYY-MM-DD`, so normal browser usage is safe, but if a non-ISO string ever enters `next.date` before changing `Repeat`, `Temporal.PlainDate.from(next.date)` would throw an uncaught `RangeError` inside the React state updater (unlike `evaluate()`, which catches `RangeError`).
   - **Fix:** Import `isValidIsoPlainDateString` from `@brinketask/core` and guard line 229 with `if (value.preset && isValidIsoPlainDateString(next.date))`.

---

## Verification

Reviewed `.review-evidence.md` (recording clean `git diff --check`, clean forbidden-pattern scan, and green `nix build .#checks.x86_64-linux.quality` covering typecheck, lint, core/web/server tests, and build), inspected the entire round-2 diff (`47829ce..HEAD`), read all modified production and test files in full against `packages/core/src/{rrule,recurrence,reminders,task-schemas}.ts` and `apps/server/src/tasks/service.ts`, and visually inspected all four refreshed screenshots under `design/shots/impl/` (confirming synthetic data, updated localized summaries/previews, and desktop/mobile layout).

Targeted commands run:

| Command | Result |
| --- | --- |
| `git diff --stat 47829ce..HEAD && git diff --check 47829ce..HEAD` | Exit 0 — 14 files changed (913 insertions, 190 deletions), no whitespace issues |
| Diff scan on `47829ce..HEAD` for `new Date(`, `Date.now(`, file-URL links, user paths, and internal addresses | Clean (0 matches) |
| `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx` | Exit 0 — **82 passed (82)** in `8.64s` |
| `git status --short` | Clean (only pre-existing untracked `.review-evidence.md`) |

VERDICT: APPROVE
