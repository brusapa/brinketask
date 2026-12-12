# Review of PR #18 by Gemini 4 Neon

## Summary

PR #18 implements the Phase 1 T4b web UI for task date/time-zone editing, recurrence editing with live preview, reminder editing (max 5), Skip/Undo on recurring tasks, the 3-choice complete-subtasks modal prompt, and in-app snooze with error handling, while keeping `apps/server` and `packages/core` untouched and documenting the server API gaps in `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md`.

The core architecture is clean and concise: RRULEs are built through `@brinketask/core` helpers rather than hand-assembled strings, calendar math uses `Temporal` (no `Date`), reminders/schedule mutations respect optimistic concurrency (`version`) with conflict refresh, interactive controls are labelled and meet the 24 px target minimum, and the 4 browser screenshots under `design/shots/impl/` use synthetic data only.

However, targeted code inspection and reproduction tests turned up five **IMPORTANT** correctness/accessibility bugs that should be fixed before merge:

1. Custom recurrence exposes the weekday picker for `DAILY`/`YEARLY` (where `BYDAY` is invalid) and allows `YEARLY` intervals up to `999` (core caps at `200`), causing silent preview failure and misleading validation alerts.
2. The next-3 preview loop throws away valid high-interval rules (`YEARLY;INTERVAL=101..200`), diverges from `nextOccurrence` on `repeat_from=completion` monthly/yearly dates, and unconditionally previews `dueDate` even past `UNTIL`.
3. Focus management breaks on `Yes`/`No` in the complete-subtasks modal (drops to `document.body`) and on `Skip occurrence` (yanks focus out of the still-open Detail panel onto a neighbor task checkbox).
4. Plain `Monthly`/`Yearly` intervals cannot select `Repeat from: Completion` (and the limitation is not documented as a core gap).
5. The restart-series warning fires falsely when clearing recurrence (`None`) or after a stale `d.from` value remains `'completion'`.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Custom recurrence allows invalid `BYDAY` combinations (`DAILY`/`YEARLY`) and out-of-range `YEARLY` intervals** (`apps/web/src/Schedule.tsx:121-148`, `apps/web/src/useSchedule.ts:81-87`)
   - **Problem:** `Schedule.tsx:124` renders the `Days of the week` picker whenever `d.preset === 'weekly' || d.preset === 'custom'`, regardless of `d.frequency`. Because `d.frequency` defaults to `'DAILY'`, selecting `Custom` and clicking any weekday calls `buildEditorRRule({ preset: 'custom', freq: 'DAILY', interval: 1, byDay: [{ weekday }] })`, which throws `RRuleParseError` (`FREQ=DAILY does not support BYDAY, BYMONTHDAY, or BYMONTH`). The same failure occurs for `YEARLY` (`FREQ=YEARLY with BYDAY requires BYMONTH`), and switching `Frequency` from `WEEKLY` to `DAILY`/`YEARLY` retains stale `d.days`. In addition, `Schedule.tsx:121` sets `max={999}` even when `d.frequency === 'YEARLY'`, whereas `@brinketask/core` caps `YEARLY` intervals at `MAX_RRULE_INTERVAL_BY_FREQ.YEARLY` (`200`). In all of these cases, `evaluate()` returns `null`, hiding the preview and failing Save with the misleading alert `"Choose a recurrence with an occurrence on or after the due date."`
   - **Fix:** Render the weekday picker only when `d.preset === 'weekly' || (d.preset === 'custom' && d.frequency === 'WEEKLY')`, pass `byDay` in `useSchedule.ts:86` only when `d.frequency === 'WEEKLY'`, and bind the interval input's `max` to `MAX_RRULE_INTERVAL_BY_FREQ[d.frequency]`.

2. **Next-3 preview blocks saving valid high-interval rules, diverges on `repeat_from=completion`, and previews `dueDate` past `UNTIL`** (`apps/web/src/useSchedule.ts:114-134`)
   - **Problem:**
     - `FREQ=YEARLY;INTERVAL=101..200` is valid per `MAX_RRULE_INTERVAL_BY_FREQ.YEARLY` and passes `assertHasOccurrence(parsed, anchor)`, yet the preview loop (`iterateCivilDates`) requests up to 3 dates and throws `RecurrenceExhaustedError` when the 3rd occurrence crosses the 200-year horizon. Because `evaluate()` catches all errors and returns `null`, the UI refuses to save a valid rule (`FREQ=YEARLY;INTERVAL=150` verified with 0 requests and an `invalid_rrule` alert).
     - For a stored plain `FREQ=MONTHLY` task on `2026-01-31` with `repeatFrom: 'completion'`, `parsed.skip` is `'OMIT'`, so `iterateCivilDates` previews `Jan 31, 2026 · Mar 31, 2026 · May 31, 2026`, contradicting `nextOccurrence` (which uses Temporal `constrain` and produces `Feb 28, 2026`, `Mar 28, 2026`).
     - `dates` unconditionally starts with `[due]` without checking `parsed.until` or `limit <= 0`: editing `dueDate` past `UNTIL` on an unchanged stored rule (e.g., `2026-01-10` with `UNTIL=20260103`, `seriesStart: 2026-01-01`) passes `assertHasOccurrence(parsed, anchor)` and displays `Upcoming dates: Jan 10, 2026`.
   - **Fix:** Wrap only the preview iteration loop in a `try/catch` that stops cleanly on `RecurrenceExhaustedError` (displaying 1–2 dates when fewer than 3 fall within the horizon). For `repeatFrom === 'completion'`, compute preview dates using Temporal `constrain` interval addition (or `nextOccurrence` stepping from `due`), bounded by `until` and `count`. Guard the initial `due` preview entry against `parsed.until` and `limit <= 0`.

3. **Focus management regressions on Complete Subtasks `Yes`/`No` and on `Skip occurrence`** (`apps/web/src/TaskList.tsx:146-152`, `apps/web/src/TaskList.tsx:287-315`, `apps/web/src/TaskList.tsx:322`)
   - **Problem:**
     - When clicking `Yes` or `No` in the complete-subtasks dialog (`TaskList.tsx:304-308`), the click handler sets `trigger.current = null`, calls `setPrompt(undefined)`, and invokes `complete(prompt, answer)` synchronously. `complete()` immediately focuses the neighbor checkbox / `#quick-add` while Radix's modal `FocusScope` is still mounted and trapping focus; when the dialog then unmounts, `onCloseAutoFocus` calls `e.preventDefault()` and has no target (`trigger.current === null`), leaving focus on `document.body`.
     - Clicking `Skip occurrence` inside the open Detail panel calls `complete(active, undefined, true)` (`TaskList.tsx:322`), which unconditionally executes `document.getElementById(neighbor ? 'complete-' + neighbor.id : 'quick-add')?.focus()` (`TaskList.tsx:150`). This yanks keyboard focus out of the Detail panel onto a list checkbox even though the recurring task advances in place and the Detail panel stays open.
   - **Fix:** In the complete-subtasks dialog, store the desired post-close focus target in `trigger.current` (the initiating checkbox on cancel/escape, or the neighbor checkbox / `#quick-add` on `Yes`/`No`) so `onCloseAutoFocus` moves focus once the modal unmounts, and avoid moving focus synchronously inside `onClick`. In `complete()`, do not move focus to the list neighbor when `skip === true` (let `TaskList.tsx:57-63` handle focus restoration only if `seriesEnded` closes the Detail panel).

4. **Plain `Monthly` and `Yearly` intervals cannot select `Repeat from: Completion`** (`apps/web/src/useSchedule.ts:98-101`, `apps/web/src/useSchedule.ts:125-130`, `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md`)
   - **Problem:** `DECISIONS.md` defines `repeat_from=completion` for all four plain interval frequencies (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY` without `RSCALE`/`SKIP`/`BY*`). Because `ruleFor()` always calls `buildEditorRRule()` — which unconditionally emits `RSCALE=GREGORIAN;SKIP=BACKWARD` for `monthly`, `yearly`, and `custom` (`MONTHLY`/`YEARLY`) — `validateRepeatFromRule(parsed, 'completion')` always fails for monthly and yearly presets, hiding the `Completion` option entirely. This limitation is also omitted from the report's API/core gaps section.
   - **Fix:** Allow `Completion` whenever the selected rule has no `BYDAY`/`BYMONTHDAY`/`BYMONTH` selectors (`daily`, `weekly` with no days, `yearly`, and `custom` with no days), and when `d.from === 'completion'` serialize the plain interval via `@brinketask/core`'s `formatRRule` (already imported in `useSchedule.ts`) with `skip: 'OMIT'` and no `rscale`, verified through `parseRRule` and `validateRepeatFromRule`. (Alternatively, if strictly restricting serialization to `buildEditorRRule`, document this core helper gap in `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md`.)

5. **Restart-series warning triggers falsely when clearing recurrence or when `d.from` retains a stale `'completion'` value** (`apps/web/src/Schedule.tsx:191`)
   - **Problem:** `Schedule.tsx:191` checks `task.rrule && (result?.rule !== task.rrule || task.repeatFrom !== d.from)`. Setting `Repeat` to `None` (`result?.rule === null`) still renders `"Changing the rule or repeat basis restarts this series."` even though recurrence is being removed. Likewise, on a `weekdays` task (`repeatFrom: 'due'`), switching to `Daily` → `Repeat from: Completion` → back to `Keep current rule` (`stored`) leaves `d.from === 'completion'`, showing the restart warning even though `patch()` resolves the effective `from` to `'due'` (`useSchedule.ts:154`) and sends no recurrence change.
   - **Fix:** Compute `const effectiveFrom = result?.rule ? (result.completion ? d.from : 'due') : null;` and display the warning only when `Boolean(task.rrule && result?.rule && (result.rule !== task.rrule || effectiveFrom !== task.repeatFrom))`.

---

### MINOR

1. **ICU recurrence summary omits day-of-month, weekday ordinal (`Nth`/`Last`), and end bounds** (`apps/web/src/Schedule.tsx:181-188`)
   - **Problem:** `Schedule.tsx:183-184` renders only `summary.{freq}` plus bare weekday abbreviations (`v.weekday`), so `monthly_on_weekday` (`Last Mon`) displays `"Every month Mon"` and `monthly_on_day` displays `"Every month"`. It also hardcodes `', '` and `' · '` separators rather than `Intl.ListFormat` or ICU message parameters.
   - **Fix:** Add ICU summary templates in `apps/web/src/i18n/locales/en.json` covering `byMonthDay`, ordinal `byDay` (`1..5` / `Last`), and `count`/`until`, and format lists with `Intl.ListFormat(locale)`.

2. **Toggling `Date type` away and immediately back silently clears existing reminders without warning** (`apps/web/src/Schedule.tsx:88`, `apps/web/src/Schedule.tsx:98-100`)
   - **Problem:** Changing `Date type` immediately sets `reminders: [], remindersEdited: true`. Switching an `allday` task with saved reminders to `datetime` and back to `allday` leaves `reminders` empty while hiding the warning (`task.dateKind !== d.kind` is `false`), so clicking Save sends `reminders: []` and deletes all reminders.
   - **Fix:** When switching back to `task.dateKind` without having edited reminders under the new kind, restore the task's initial reminders and reset `remindersEdited: false` (or show an explicit cleared-reminders notice).

3. **Complete-subtasks modal reuses `Sheet` with positioning overrides instead of a shadcn `Dialog` primitive** (`apps/web/src/TaskList.tsx:9`, `apps/web/src/TaskList.tsx:281-316`)
   - **Problem:** Deliverable #5 specifies a shadcn `Dialog`. Reusing `Sheet` (`@radix-ui/react-dialog`) preserves modal ARIA semantics, but overriding `inset-0` with `w-max max-w-full` leaves no viewport gutter at narrow widths, and both `No` and `Yes` render with identical primary `default` button styling.
   - **Fix:** Add `apps/web/src/components/ui/dialog.tsx` (standard shadcn Dialog wrapper on `@radix-ui/react-dialog`) with `max-w-[calc(100%-2rem)]`, and give `No` `variant="secondary"` or `"outline"`.

4. **Test coverage and i18n hygiene gaps** (`apps/web/src/Workspace.test.tsx:421-452`, `apps/web/src/i18n/locales/en.json:40,44,47-48`)
   - **Problem:** The static i18n key check in `Workspace.test.tsx:422` still only globs `{App,Workspace,TaskList,Detail,Notices}.tsx` (omitting `Schedule.tsx`, `Snooze.tsx`, and the five new `errors.*` keys). Unit tests do not yet cover pinning/unpinning `timeZone`, the `dateKind: 'none'` removal warning/patch, hiding recurrence for subtasks (`parentId !== null`), or focus after `Yes`/`No` in the complete-subtasks dialog. `en.json` also leaves four unused T4a keys (`detail.date`, `detail.repeats`, `detail.minutes`, `detail.days`).
   - **Fix:** Extend the glob and key list in `Workspace.test.tsx:422-449`, add targeted tests for the missing cases (plus regression tests for the IMPORTANT findings above), and prune unused `detail.*` keys from `en.json`.

---

## Verification

Reviewed `.review-evidence.md` (orchestrator ran `git diff --check`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`, and `nix build .#checks.x86_64-linux.quality`) and inspected all 16 changed files, screenshots, `tasks/P1-T4b-recurrence-reminders-ui.REPORT.md`, `packages/core/src/{rrule,recurrence,reminders,schemas,task-schemas,time-zone}.ts`, and `apps/server/src/tasks/service.ts`.

Targeted commands executed:

| Command | Result |
| --- | --- |
| `git diff --check origin/main...HEAD` | Exit 0 (clean) |
| `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx` | Exit 0 — 53/53 tests passed (`6.59s`) |
| Targeted Vitest reproduction script (10 cases, cleaned up on exit; tracked files untouched) | Exit 0 — confirmed: `YEARLY;INTERVAL=150` blocked with 0 mutations; `Custom` + `DAILY` + `Mon` blocked with `invalid_rrule` alert; stored `FREQ=MONTHLY` + `completion` on `2026-01-31` previewed `Jan 31 · Mar 31 · May 31`; Complete Subtasks `Yes` left `activeElement === BODY`; `Skip occurrence` moved focus to neighbor checkbox `complete-...`; restart warning shown on `preset=none` and stale `d.from=completion`; `allday -> datetime -> allday` patched `reminders: []`; `monthly_on_weekday` summary dropped `Last`; `yearly` and `custom MONTHLY` offered no `Completion` option; `dueDate` past `UNTIL` still previewed `Jan 10, 2026` |
| `git status --short` | Only pre-existing untracked `.review-evidence.md` |

VERDICT: CHANGES_REQUESTED
