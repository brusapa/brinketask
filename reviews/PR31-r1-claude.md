# Review of PR #31 by Claude Opus 5.5

## Summary

The PR replaces the title-only quick-add form in `TaskList.tsx` with a new `QuickAdd` component. The component parses the raw input with `parseQuickAdd` on every change, using the profile time zone, the loaded tags and lists, and the `en` locale. It shows one dismissible chip per active token and applies dismissals with `applyDismissals`. The create body is built from the parsed title, tags (sorted), priority, list (a `^List` token overrides the current list) and the due date. A date-only token gives `allday`; a timed token gives `datetime` with `timeZone: null`, which is floating time and matches SPEC-MVP §5.3. The idempotent `pendingCreate` now keys on a JSON fingerprint of the whole create body without the ID, so any field change allocates a new UUIDv7 and an identical retry reuses the old one. Dismissed token IDs are reconciled on every edit: an ID is kept only if the same ID with the same text exists in the new parse. This handles the `monday` → `friday` collision and keeps a dismissal through unrelated appended text.

The change is small (about 200 non-test lines), stays inside `apps/web`, and leaves `packages/core` and the server untouched. Its tests cover every case listed in the brief. I found no blocking or important problems, only minor UX and a11y polish items.

## Acceptance criteria check

| # | Criterion | Status |
|---|---|---|
| 1 | Parse as you type, profile time zone, org tags/lists, `en`, never throws | ✅ `QuickAdd.tsx:34-43`. The clock is `Temporal.Now.instant` behind a `clock` prop, which tests fix via `vi.spyOn` (the existing web pattern). |
| 2 | Chips labelled with the resolved value, `aria-label` "Remove …", ≥ 24 px, keyboard operable, polite live region, dismissals reconciled on edit, dismissal restores text | ✅ Chips are native `<button type="button">` with `size="xs"` (`h-6` = 24 px). Visible text is part of the accessible name (WCAG 2.5.3). Focus goes back to the input on dismiss. Reconciliation is at `QuickAdd.tsx:44-60`. Live-region quality: see m1. |
| 3 | Submit maps title/tagIds/priority/listId/date; idempotent retry fingerprint covers the new fields; empty title is rejected with the existing validation style; unknown tags/lists stay text | ✅ `QuickAdd.tsx:68-80`, `TaskList.tsx:250-271`. The body shape matches the `POST /api/v1/tasks` row in `docs/api.md`. `errors.invalid_title` is reused. A task created in another list is filtered out of the current view by `replace()` (`TaskList.tsx:195`). |
| 4 | Smart views keep current behaviour; list token works; no focus regressions | ✅ Still rendered only when `!view`. The `quick-add` id, its readOnly-not-disabled focus target, and the fallbacks at `TaskList.tsx:122` and `:335` are unchanged. |
| 5 | i18n in `en.json` (ICU), a11y harness extended, light/dark, mobile | ✅ 4 `quickAdd.*` keys, registered in `catalog.test.ts`. The axe harness fills chips in both themes. The chip row uses `flex-wrap`. |
| 6 | Tests: fixed clock, chips per type, dismiss restores, monday→friday, unknown tokens, list override, payload exactness incl. non-UTC, retry with changed chips, empty title | ✅ Three new tests in `Workspace.test.tsx`. They include `23:30Z` → `Europe/Madrid` next-day `datetime`, same-body retry identity and changed-priority fresh ID. Coverage gaps are minor (m4). |
| 7 | Report | ✅ `tasks/P1-T11b-quick-add-ui.REPORT.md` |

## Findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

**m1: The live region wraps the interactive chips, so announcements are terse and removals are unreliable.** At `apps/web/src/QuickAdd.tsx:99` the container has `aria-live="polite" aria-relevant="all"`. When a chip appears, most screen readers read the inserted text content (for example "Planning"), not the button's `aria-label`. Removal announcements (`aria-relevant` containing `removals`) are poorly supported. Clearing the form after a submit can also announce a burst of removals.
- **Fix:** take `aria-live` off the chip container. Add a separate `sr-only` `role="status"` element that announces a short ICU message whenever the token set changes, for example `quickAdd.added`: "Tag {value} detected" and `quickAdd.removed`: "{value} removed". Suppress it after a successful submit.

**m2: Repeated `^List` / `!priority` tokens each get a chip, but only the last one applies.** For `Plan ^Work ^Home !low !high`, four chips show with equal weight. Dismissing `^Work` or `!low` changes nothing in the payload, and the UI gives no hint of that. `#work #work` likewise gives two identical "Remove tag Work" chips, and dismissing one has no effect because the tag is deduplicated. `docs/domain/quick-add.md` suggests grouping repeated priority/list chips.
- **Fix:** render one chip per type for `list` and `priority`, labelled with the effective value. Dismissing it should dismiss all token IDs of that type. Dedupe tag chips by `value.id` the same way (`QuickAdd.tsx:100-127`).

**m3: The parse instant is frozen at the last keystroke.** `QuickAdd.tsx:32` and `:57` sample the clock only on edit. If a user types `Pay rent today` before midnight and submits after, the task gets yesterday's date, and it is already overdue. The report explains this as deliberate, so the chip and a retry stay consistent. That is a reasonable trade-off, but it is not documented in code.
- **Fix:** add a one-line comment explaining the choice. Optionally, re-sample on submit when `pendingCreate` is empty, i.e. no retry is in flight.

**m4: Small test gaps.**
- The "retry with changed chips" case is exercised only by editing the text (`!high` → `!low`), not by dismissing a chip between a failed attempt and the retry.
- Restoring text after a dismissal is asserted only for a date token, not for tag, list or priority.
- **Fix:** in `Workspace.test.tsx`, after the failed first submit in the first new test, dismiss the `Remove tag Planning` chip. Then assert that the retry gets a new `id`, has no `tagIds`, and its title contains `#planning`.

**m5: Pressing Enter on a completely empty input now shows a 10-second error alert.** Before this PR it was a silent no-op (`TaskList.tsx:252-255`). The brief asks for validation when the title is empty *after parsing*. Alerting on a blank field is arguably noisy.
- **Fix:** in `QuickAdd`'s submit handler, return early when `raw.trim() === ''`. Keep the `invalid_title` notice for token-only input such as `!high`.

## What I verified

- `git diff origin/main...HEAD`: read all non-test source changes, the three test diffs, the brief and the report. Cross-checked against `docs/domain/quick-add.md`, SPEC-MVP §5.3/§5.7/§5.8, the `POST /api/v1/tasks` contract in `docs/api.md`, `createTaskInput` in `packages/core/src/task-schemas.ts`, and the token types in `packages/core/src/quick-add/types.ts`. Token types are `tag | priority | list | date`, matching the 4 i18n keys. The parser emits no recurrence, so the absence of an `rrule` mapping is correct for the MVP.
- Button `xs` variant is `h-6` (24 px): `apps/web/src/components/ui/button.tsx:21`.
- Traced `replace()` (`TaskList.tsx:190-202`): a task created into a different list via `^List` is not inserted into the current list's rows.
- Traced the focus fallbacks referencing `#quick-add` (`TaskList.tsx:122`, `:335`). The id and focusability are preserved, so I found no regression from #24/#26/#29.
- `pnpm exec vitest run src/Workspace.test.tsx src/accessibility.test.tsx src/i18n/catalog.test.ts` (in `apps/web`, inside `nix develop`): **3 files, 145 tests passed**.
- `git diff --check origin/main...HEAD`: clean.
- Grep of the diff for `10.80.`, `/home/`, `file://`: no matches.
- Commit subjects all follow Conventional Commits (`feat:`, `test:`, `fix:`, `docs:`).
- Per the verification policy, I relied on `.review-evidence.md` for the full quality check (typecheck, lint, all tests, build) rather than re-running it.

VERDICT: APPROVE
