# Review round 2 of PR #18 by Claude Opus 5.5

## Scope

This round looks at the fix-round commits `cbad190..4579502`, which come after the r1 review commit `47829ce`. They touch:

- `apps/web/src/{useSchedule,Schedule,TaskList,Detail,Snooze}.tsx/ts`
- `apps/web/src/api/tasks.ts`
- the new `apps/web/src/components/ui/dialog.tsx`
- `en.json` and `Workspace.test.tsx`
- the four screenshots and the report

Server and core code are unchanged. I did not re-review code that was already reviewed in r1.

## Part 1: Previous findings and brief items

| Brief item / r1 finding | Status | Evidence |
| --- | --- | --- |
| 1. Custom recurrence validity (Gemini I-1, Claude m-7) | ✅ Resolved | `Schedule.tsx:192` shows the weekday picker only for `weekly` or for `custom` + `WEEKLY`. `useSchedule.ts:103` passes `byDay` only for WEEKLY. Changing the frequency clears `days` (`Schedule.tsx:95`). The interval `max` is `MAX_RRULE_INTERVAL_BY_FREQ[freq]`. `MAX_RRULE_COUNT`, `MAX_REMINDER_OFFSET_MINUTES` and `MAX_REMINDER_DAYS_BEFORE` replace the literals. Tested by "limits custom weekday selection and interval bounds to the frequency". |
| 2. Preview (Gemini I-2) | ✅ Resolved | The preview now steps forward with core `nextOccurrence`. On horizon exhaustion `nextOccurrence` returns `status: 'ended'` (core `recurrence.ts:466-475`), so the loop stops cleanly. In completion mode it uses `addPlainInterval` (Temporal constrain). The loop guard checks COUNT and UNTIL before adding the due date. Tests "saves a valid sparse series with only two dates…" and "previews completion-based months from each constrained civil day" cover this. |
| 3. Separate draft-validation errors (Claude m-6) | ✅ Resolved | `evaluate()` returns `error: 'recurrence_exhausted' \| 'invalid_rrule'`. `validationMessage()` shows field-specific inline text (interval, day, count, date, end year). There are tests for the inline interval message and the until limit. |
| 4. Focus after Yes/No (Claude I-1, Gemini I-3) | ✅ Resolved | `complete()` stores the neighbour or `quick-add` in `closeFocus` when `completeSubtasks` is defined, and `onCloseAutoFocus` focuses it. `run()` calls the action synchronously (`TaskList.tsx:102-107`), so the ref is set before the dialog closes. Covered by `it.each(['Yes','No','Cancel'])`. |
| 5. Skip as its own action (Claude m-5, Gemini I-3) | ✅ Resolved | `skip()` doesn't call `setCompleting` and doesn't move focus. Skip and Snooze use `aria-disabled` with `if (!busy)` guards. Tested by "keeps the row and detail focus throughout a skip and guards busy actions". |
| 6. Snooze 404 (Claude I-2) | ✅ Resolved | On `not_found`: `replace(await api.get(task.id))` and the notice "This reminder has changed." If that GET also returns 404, it falls through to `run()`'s row removal. Tested with `it.each([200, 404, 503])`. The bogus `version_conflict` snooze test was replaced by "refreshes once after a conflicted %s" (schedule, prompt, skip). |
| 7. Snooze messages (Claude m-10) | ✅ Resolved | `not_fired`, `stale_occurrence` and `already_handled` are now neutral `notify` notices without error styling. `already_handled` was added to the 409 mapping, matching server `service.ts:1975`. A successful snooze records `{original, fireAt}`, which hides the controls until the child job fires. The `expired` → `stale_occurrence` gap is recorded in the report's "API gap" section. |
| 8. Recurrence summary (Claude I-3, Gemini m-1, Claude m-8) | ✅ Resolved | There is one ICU message per frequency, with interval plural, `Intl.ListFormat` weekday and month lists, `selectordinal` positions (including "last" and "N-to-last"), month day, and a count/until end clause. The position select uses `schedule.position` (I checked that `=-1` renders "Last" through the test). The preview uses `Intl.ListFormat`. The table test (`Workspace.test.tsx:535-553`) asserts exact strings. |
| 9. Completion for plain MONTHLY/YEARLY (Gemini I-4) | ✅ Resolved | When there is no BYDAY, BYMONTHDAY or BYMONTH and Completion is selected, the RSCALE/SKIP/WKST extensions are removed with `formatRRule({..., skip:'OMIT', wkst:'MO'})` (no `rscale`). The rule is then re-parsed and checked with `validateRepeatFromRule`. `formatRRule` derives its output from fields, not `presentParts`, so the stale `presentParts` is harmless. Bonus: choosing the `monthly` preset on a stored completion `FREQ=MONTHLY` rule normalizes to an identical rule, so the series doesn't restart unnecessarily. |
| 10. Restart warning (Gemini I-5, Claude m-4) | ✅ Resolved | `result.from` is now the single source used by both `patch()` and the warning. The warning requires `task.rrule && result.rule` and a rule or `from` difference, so it never shows for None or an invalid draft. Tested by "announces only effective recurrence restarts…". |
| 11. Reminder restore on kind round-trip (Gemini m-2) | ✅ Resolved | `changeKind` keeps each kind's reminders and edit flag in `reminderDrafts`. Switching away still sends full reminders because `p.dateKind` forces it (`useSchedule.ts:203`). Switching back restores the original reminders with `remindersEdited: false`. Tested by `it.each([false, true])`. |
| 12. Defaults from the due date (Claude m-9) | ✅ Resolved | `weekly` preselects the due date's weekday. `monthly_on_weekday` gets the nth weekday, or "last" when it's in the final 7 days. `monthly_on_day` gets the due date's day. Reminders load in the largest exact unit (1440 → 1 day). |
| 13. Warnings announced (Claude m-11) | ✅ Resolved | Both warning containers are persistent `role="status"` elements. Tests cover them. |
| 14. Dialog primitive (Claude m-12, Gemini m-3) | ✅ Resolved | New `components/ui/dialog.tsx` built on `@radix-ui/react-dialog`, with `max-w-[calc(100%-2rem)]`. `No` uses `variant="outline"`. |
| 15. Tests and i18n hygiene (Gemini m-4, Claude m-13) | ✅ Resolved | The i18n guard glob now includes `Schedule` and `Snooze` (`Workspace.test.tsx:424`). New tests cover pin/unpin, `none` body and warning, and recurrence hidden for subtasks. The `detail.date`, `repeats`, `minutes` and `days` keys were pruned and are unused. |
| Claude r1 #14 (report hygiene) | ✅ Resolved | The report's "Fix round 1" section includes verbatim command output and the commit subjects. |
| Screenshots | ✅ Resolved | They were regenerated because the UI changed visibly, using synthetic data. |

## Part 2: New findings in the fix-round delta

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **`evaluate()` rethrows the base recurrence validation error class during render.** `apps/web/src/useSchedule.ts:171-177`
   - The catch block only maps `RecurrenceExhaustedError`, `RRuleParseError` and `RangeError`. It rethrows anything else.
   - Two functions this code calls throw core's base class `RecurrenceValidationError`, not its `RRuleParseError` subclass: `validateRepeatFromRule`, which `evaluate()` now calls directly, and `nextOccurrence` (`recurrence.ts:116,284`).
   - Every path I traced is unreachable today. The rewrite removes every disallowed part before validating, and `occurrenceCount` is always ≥ 0.
   - But a future change to the rule shape or the editor would rethrow while rendering and take down the whole Detail panel instead of showing an inline message.
   - Fix: catch `RecurrenceValidationError` (the superclass, which also covers `RRuleParseError`) and map it to `'invalid_rrule'`.

2. **Save on an invalid draft now does nothing, with no feedback at the point of action.** `apps/web/src/Detail.tsx:104`, `apps/web/src/Schedule.tsx:185`
   - The global alert was removed. The only signal is the inline message next to the preset select, which may be scrolled out of view on mobile when the user presses Save.
   - That region is also `aria-live="assertive"`. It interrupts on every keystroke while a number is out of range, which is inconsistent with the `role="status"` regions used for the other warnings.
   - Fix:
     - Make the region polite (`role="status"`).
     - Give it an `id`, and reference it from Save's `aria-describedby` and the offending input's `aria-invalid`.
     - Optionally, on a blocked submit, focus the first invalid field or scroll the message into view.

## What I verified

Following the verification policy, I relied on `.review-evidence.md` for the full suite and Nix quality: core 422, web 88 and server 343 tests passed, and the build passed. I did not run the test pod, smoke, e2e or `nix flake check`.

- Read both r1 reviews, the fix brief, and the full `47829ce..HEAD` diff for every changed source file, `en.json`, `dialog.tsx` and the report's fix-round section.
- Checked the new behaviour against core source:
  - `nextOccurrence`: count, until and horizon handling, the completion branch using `addPlainInterval`, and the `RecurrenceExhaustedError` → `ended` conversion.
  - `validateRepeatFromRule` and the allowed parts.
  - `formatRRule`: emits from fields, so the stale `presentParts` doesn't matter.
  - The `errors.ts` class hierarchy.
- Checked the server snooze error codes (`service.ts` `already_handled` / `not_fired` / `stale_occurrence`) against the client's 409 mapping.
- Checked that `run()` invokes the action synchronously, so `closeFocus` is set before Radix's `onCloseAutoFocus`.
- Checked that a kind switch still sends a full `reminders` replacement through `p.dateKind`.
- `nix develop -c pnpm exec vitest run src/Workspace.test.tsx` in `apps/web`: **82 passed (82)**.
- `git diff --check 47829ce..HEAD`: clean. A grep of the added lines for file-URL links, absolute user paths, `new Date` and `Date.now` found no matches.
- I did not modify the working tree. The only untracked file is the pre-existing `.review-evidence.md`.

VERDICT: APPROVE
