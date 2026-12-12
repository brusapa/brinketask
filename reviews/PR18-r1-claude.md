# Review of PR #18 by Claude Opus 5.5

## Summary

This PR adds the T4b schedule UI to the task detail panel: date kind, time and pinned zone editing, a recurrence editor, a reminders editor (up to 5), Skip with Undo, the 3-choice "Complete subtasks too?" prompt, and in-app snooze. It only touches `apps/web` (server and `packages/core` are unchanged, as the brief requires). The code is compact and mostly well grounded in core:

- RRULEs are built only through `buildEditorRRule`, or through `parseRRule`/`formatRRule` for the "keep current rule" path. No RFC 5545 text is assembled by hand.
- The preview uses `iterateCivilDates` and `assertHasOccurrence` on Temporal dates. `repeatFrom = completion` is offered only when `validateRepeatFromRule` accepts the rule.
- Snooze is gated on core's `computeReminderFireAt`.
- PATCH bodies match the strict `updateTaskInputSchema`. I checked that PATCH `reminders` does not accept `id`, so the report's claim about draft IDs is correct.
- Kind switches always send a full `reminders` replacement, as the server expects.
- Tests cover most of the brief's matrix, with exact request bodies and fixed clocks.

I reproduced three user-facing problems with targeted tests:

1. After answering **Yes** or **No** in the completion prompt, keyboard focus is lost (it lands on `<body>`).
2. A `404` from snooze is treated as "the task was deleted": the task disappears from the list and the panel closes.
3. The "human-readable summary" leaves out most of the rule and is misleading for some presets (for example "Every month Mon" for "first Monday of the month").

There are also several smaller a11y, i18n and maintainability issues.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Focus is lost to `<body>` after Yes/No in the completion prompt.** `apps/web/src/TaskList.tsx:301-311` (with `146-150`)
   - What happens: the Yes/No handler sets `trigger.current = null`, closes the prompt and calls `complete()` in the same tick. `complete()` tries to focus the neighbouring row's checkbox while the Radix dialog's focus trap is still mounted, so that call has no effect. Then `onCloseAutoFocus` calls `preventDefault()` and has nothing to focus, because `trigger` is null. The Yes button is removed and focus falls to `<body>`.
   - Reproduced: a temporary test with two rows, clicking the first row's checkbox, then **Yes**, then waiting for "Task completed". It logged `R1 focus after Yes: BODY`.
   - Why it matters: the brief (item 5/7, "focus moves sensibly on dialogs") and the T4a pattern both move focus to the next row (or quick-add) after completing. Keyboard and screen-reader users lose their place on the main completion path. The existing tests only check focus for Cancel.
   - Fix: work out the neighbour target (`complete-<next id>` or `quick-add`) in the Yes/No handler and store it in `trigger.current` instead of `null`. Let `onCloseAutoFocus` focus it, and skip the focus move inside `complete()` for this path (or call `complete()` from `onCloseAutoFocus`). Add a test asserting focus after Yes and after No.

2. **A snooze `404` removes the whole task from the list and closes the panel.** `apps/web/src/TaskList.tsx:116-119`, `323-328`
   - What happens: snooze runs through `run(..., active.id)`. Any `not_found` there is read as "the task is gone", so the row is filtered out, the panel is deselected and "This item is no longer available." is shown.
   - When it triggers: `docs/api.md` says snooze "Returns `404` for foreign tasks/reminders", and `service.ts` also returns `404` when no job exists for the reminder. A reminder replaced from another tab or device (full PATCH replacement soft-deletes the old rows) makes the task vanish until the page is reloaded.
   - Reproduced: mocking `404 {error:'not_found'}` for `POST …/snooze` logged `row still listed: false detail open: false` and the alert above.
   - Why it matters: the brief asks for distinct, non-alarming snooze messages.
   - Fix: don't apply the task-level 404 handling to sub-resource calls. For snooze, on `not_found` re-fetch the task (`api.get(id)` then `replace`), and only drop the row if that GET also returns 404. Show a reminder-specific message (for example "This reminder has changed."). Add a test.

3. **The recurrence summary is incomplete and sometimes misleading.** `apps/web/src/Schedule.tsx:181-188`
   - What happens: the summary is `summary.<FREQ>` (interval plural only) followed by a hard-coded `', '` join of `byDay` weekday names. Reproduced output:
     - `monthly_on_weekday` (first Monday): "Every month Mon". This reads as "every Monday"; the nth/last position is dropped.
     - `monthly_on_day`: "Every month" (no day of month).
     - `weekly` with no day selected: "Every week" (no weekday shown).
     - COUNT/UNTIL never appear (`count=2`: "Every week Mon, Tue, Wed, Thu, Fri").
   - Why it matters: brief item 2 asks for "a human-readable ICU summary". Building the sentence by concatenating fragments also hard-codes English word order.
   - Fix: use one ICU message per shape, with arguments for interval, `Intl.ListFormat` weekday lists, `selectordinal` position (including "last"), month day, and the end condition (`{count, plural, …}` or a localized until date). For example: `"{interval, plural, one {Every month} other {Every # months}} on the {nth, selectordinal, …} {weekday}"`. Add the summary text to the preset table test.

### MINOR

4. **The restart warning can be wrong.** `apps/web/src/Schedule.tsx:191-193`
   - It compares the raw `d.from` with `task.repeatFrom`, but `patch()` sends `result.completion ? d.from : 'due'`.
   - Reproduced: weekdays rule, switch to Daily, choose Completion, switch back to "Keep current rule". The warning shows even though the PATCH would not touch recurrence.
   - It also shows whenever `result` is null (invalid draft).
   - Fix: compute the effective `from` exactly as `patch()` does, compare with `task.repeatFrom ?? 'due'`, and hide the warning when `result` is null.

5. **Clicked buttons are disabled, which drops focus.** `apps/web/src/Detail.tsx:163`, `apps/web/src/Snooze.tsx:76`, `apps/web/src/TaskList.tsx:322`
   - Skip and Snooze use `disabled={busy}`, so the button the user just activated becomes disabled and focus drops. T4a deliberately used `aria-disabled` for Save and the checkbox.
   - Skip also reuses `complete()`. It hides the row during the request and moves focus from the panel to the neighbour's checkbox. Reproduced: focus went to `complete-<other>` and the row was hidden mid-request. On mobile that checkbox is inside the inert background.
   - Fix: use `aria-disabled` plus guards, and give skip its own action that keeps the row and keeps focus in the panel.

6. **Draft validation failures always show the "exhausted" message.** `apps/web/src/useSchedule.ts:132`, `apps/web/src/TaskList.tsx:321`
   - Any exception in `evaluate()` (empty end date, interval above the per-frequency cap, `UNTIL` after 2200) shows "Choose a recurrence with an occurrence on or after the due date."
   - Fix: map `RRuleParseError` and `RecurrenceExhaustedError` separately, and show the problem inline near the editor.

7. **Hard-coded limits instead of core constants.** `apps/web/src/Schedule.tsx:121,167,215`
   - The code uses `999`, `10000`, `525600` and `365`. Core exports `MAX_RRULE_INTERVAL` / `MAX_RRULE_INTERVAL_BY_FREQ`, `MAX_RRULE_COUNT`, `MAX_REMINDER_OFFSET_MINUTES` and `MAX_REMINDER_DAYS_BEFORE`.
   - The yearly interval input allows 999 even though the YEARLY cap is lower.

8. **Remaining i18n gaps.** `apps/web/src/Schedule.tsx:152-154,186`
   - The position select shows raw "1"…"5" instead of localized ordinals.
   - The preview joins dates with a literal `' · '`.
   - Fix: use `selectordinal` and `Intl.ListFormat`.

9. **Defaults are not derived from the due date.** `apps/web/src/useSchedule.ts:36,48-51`
   - Existing timed reminders always load in minutes (a 1-day reminder shows as "1440 Minutes"). Pick the largest unit that divides the offset exactly.
   - Weekly starts with no day selected, and monthly-on-weekday defaults to "1 MO" whatever the due date is. Reproduced: due Thursday Jan 1 gives a preview of Jan 1, Jan 5, Feb 2. Preselect the due date's weekday and its nth/last position.

10. **Snooze controls stay visible indefinitely and errors look alarming.** `apps/web/src/Snooze.tsx:63-64`, `apps/web/src/TaskList.tsx:64-67`
    - Controls stay up for every past reminder, including after a successful snooze.
    - `not_fired` and `stale_occurrence` are shown with `error: true` styling, against the brief's "non-alarming".
    - An `expired` job yields `stale_occurrence` ("This task has moved to another occurrence."), which is not what happened.
    - Fix: show these as neutral notices, and record the remaining API gap in the report.

11. **Warnings are not announced.** `apps/web/src/Schedule.tsx:98-100,191-193`
    - The remove, redefine and restart warnings are plain `<p>` elements that appear after a change, so screen readers don't announce them.
    - Fix: use `role="status"` or link them to the Save button with `aria-describedby`.

12. **The prompt uses `Sheet` instead of a Dialog.** `apps/web/src/TaskList.tsx:281-316`
    - The brief asks for a shadcn Dialog. The `Sheet` wrapper (Radix Dialog) is restyled into a centred dialog. It behaves correctly (modal, trap, Escape), but the deviation isn't stated in the report.
    - Fix: add a `components/ui/dialog.tsx` primitive, or document the choice.

13. **Test coverage gaps.** `apps/web/src/Workspace.test.tsx`
    - The i18n key test (around line 422) only scans `{App,Workspace,TaskList,Detail,Notices}.tsx`, not `Schedule.tsx`/`Snooze.tsx`. I checked every dynamic key by hand and they exist, but the guard doesn't cover them.
    - There are no tests for pinning or clearing the time zone, switching to `none` (body and warning), or focus after Yes/No.
    - The "conflicted snooze" test asserts a `version_conflict` the snooze endpoint can never return.

14. **Report hygiene.** `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md` shows selected output lines rather than verbatim output and doesn't cite commit subjects (`docs/CONVENTIONS.md` §12).

## Acceptance criteria check

| Brief item | Status |
| --- | --- |
| 1 Date kinds / zone | ✅ none/all-day/with-time; floating omits `timeZone`, clearing a pin sends `null` (verified: `{"timeZone":null,…}`); IANA list via core `normalizeRegionTimeZone` (core exposes no list; documented); none-warning and kind-switch full replacement ✅; `incompatible_reminder_kind` mapped ✅ |
| 2 Recurrence editor | ✅ presets, end never/until/count, `repeatFrom` limited by core, core-only RRULE, Temporal preview, restart note (false positive, #4); ⚠️ summary (#3) |
| 3 Reminders | ✅ max 5 with add disabled, offset/all-day shapes, 06:00 default, full replacement with `version`, `too_many_reminders` mapped; draft UUIDv7 used only as keys (schema rejects `id`, documented) |
| 4 Skip + Undo | ✅ (focus/hiding issue in #5) |
| 5 Complete-subtasks prompt | ✅ bodies, recurring never sends `completeSubtasks`, Cancel returns focus; ❌ focus after Yes/No (#1); Sheet vs Dialog (#12) |
| 6 In-app snooze | ✅ gated on `computeReminderFireAt`, presets, `already_handled`/`not_fired`/`stale_occurrence` messages, API gap recorded; ❌ 404 handling (#2); styling (#10) |
| 7 a11y/i18n | Mostly ✅ (labels, legends, `aria-pressed`, ≥24 px targets, alert region, en.json with ICU plurals); gaps #5, #8, #11 |
| 8 Tests | Mostly ✅; gaps #13 |
| 9 Screenshots | ✅ four synthetic captures under `design/shots/impl/` (I viewed desktop recurrence and mobile reminders) |
| 10 Report | ✅ API gaps and self-review present; #14 |

## What I verified

Per the verification policy I relied on `.review-evidence.md` for the full suite, build, lint, typecheck and Nix quality. It reports all green: core 422, web 59 and server tests passed, and `git diff --check` is clean. I did not run the test pod, smoke, e2e or `nix flake check`.

- `git diff --stat origin/main...HEAD`: 16 files, web-only plus screenshots and report; no server or core changes.
- `git diff --check origin/main...HEAD`: exit 0. A grep of added web lines for `new Date`, `Date.now`, `file://` and URLs found no matches.
- `pnpm install --frozen-lockfile` (inside `nix develop`): succeeded, lockfile unchanged.
- `pnpm exec vitest run src/Workspace.test.tsx` in `apps/web`: **53 passed (53)**.
- A temporary, untracked reproduction test (deleted afterwards; the working tree is back to clean) gave:
  - R1: focus after Yes is `BODY` (#1).
  - R2: snooze 404 leaves the row unlisted and the panel closed, with "This item is no longer available." (#2).
  - R3: unpinning sends `timeZone: null`; the zone list has 420 entries including `UTC` ✅.
  - R4: summary strings as quoted in #3; monthly-on-weekday preview "Jan 1, 2026 · Jan 5, 2026 · Feb 2, 2026" (#9).
  - R5: switching a recurring task with reminders to `none` sends `{"dateKind":"none","rrule":null,"repeatFrom":null,"reminders":[],…}` and shows the remove warning ✅.
  - R6: Skip hides the row mid-request and moves focus to the neighbour's checkbox (#5).
  - R7: restart warning false positive (#4).
- Code reading:
  - Against `docs/api.md` and `apps/server/src/tasks/service.ts`: PATCH date/recurrence merge, snooze 404/409 branches, past-dated reminder jobs inserted as `pending`.
  - `packages/core/src/task-schemas.ts`: PATCH reminders have no `id`.
  - `packages/core/src/rrule.ts`: `buildEditorRRule` presets and caps.

VERDICT: CHANGES_REQUESTED
