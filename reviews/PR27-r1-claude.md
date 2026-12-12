# Review of PR #27 by Claude Opus 5.5

## Summary

PR #27 adds four things to the web app:
- An axe-core 4.10.3 test harness that runs in jsdom (pinned version, lockfile and `pnpmDeps` hash updated).
- A headless Chromium script (`pnpm --filter @brinketask/web audit:a11y`). It runs axe with `color-contrast` turned on and also measures that each control is at least 24×24 px. It covers 16 states × 2 themes × 2 viewports (1280 and 390 px).
- Two keyboard fixes: Up/Down arrows move between task rows, and Escape closes the mobile sidebar and returns focus to its toggle.
- A catalog test based on the TypeScript AST. It checks message IDs in both directions, parses every ICU message, and scans `.tsx` files for hardcoded English.

The colour changes are small. Light `--muted-foreground` goes from 0.556 to 0.5. Dark `--primary-foreground` now uses dark text on the same blue. The blue primary itself is unchanged.

I checked every acceptance criterion in the brief and all of them are met. I also broke the build on purpose to see whether the audits can fail, and they do:
- Putting the old colour tokens back into the built CSS makes the Chromium audit fail, with 62 `color-contrast` failures across every view.
- Shrinking `.size-6` to 16 px makes it fail on the checkbox.
- Adding an untranslated JSX string and an unknown `t()` key makes the catalog test fail.
- axe in jsdom reports serious violations when given broken markup.

None of my findings are blocking or important. The main gap is that the new keyboard behaviour is only checked by the manual browser script, and CI does not run that script.

## Findings

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **The keyboard fixes have no tests in CI.** Files: `apps/web/src/TaskList.tsx:481` (Up/Down arrows) and `apps/web/src/Workspace.tsx:155-167` (Escape on the mobile sidebar).
   - Both are only checked in `apps/web/scripts/accessibility.mjs`, and neither `nix/` nor `.github` runs that script.
   - The brief asks for "tests for each fix", and `docs/CONVENTIONS.md` §11 asks for negative controls.
   - **Fix:** add jsdom cases to `Workspace.test.tsx` next to the existing Escape test (around line 374):
     - Fire ArrowDown/ArrowUp on `#task-<id>` and check which row has focus, including the first and last rows.
     - Set a mobile width, open the sidebar, fire Escape, and check that it closes and the toggle has focus.
     - Confirm both tests fail when the handlers are removed.

2. **The browser audit is easy to forget.** CI does not run it, and the command is only documented in the REPORT and in a comment at `apps/web/scripts/accessibility.mjs:2`.
   - Contrast or target-size regressions can come back without anyone noticing.
   - **Fix:** list `pnpm --filter @brinketask/web audit:a11y` under Commands in `AGENTS.md` (or in `dev/testenv/README.md`). If possible, also add it as a Nix or CI step, since Chromium is already in `nix develop`.

3. **The Schedule editor is only partly audited.**
   - The fixture task is an all-day task with no repeat rule, so neither audit renders:
     - the time and time-zone fields;
     - the weekday toggle buttons (`size="sm"`);
     - the custom, monthly or end-date/count fields;
     - the "repeat from" select.
   - The jsdom `detail` case (`apps/web/src/accessibility.test.tsx:36`) waits for "Add reminder" but never clicks it, so the reminder fields are only audited in Chromium. The brief asks for the Schedule/Reminders editor to be open.
   - **Fix:**
     - Add a timed, weekly-repeating fixture task, or pick `weekly`/`custom` in the script before running the audit.
     - Click "Add reminder" in the jsdom `detail` case.

4. **The REPORT claims more than the audits check.**
   - The script only checks that `color-contrast` appears in passes or violations (`accessibility.mjs:53-58`). Results axe marks `incomplete` are dropped silently. These are nodes with translucent or overlapping backgrounds, such as the `bg-primary/10` selected rows and sidebar items.
   - So the REPORT line "Every scan evaluated text contrast" is broader than what is enforced.
   - The REPORT also names only `color-contrast` as a rule jsdom cannot evaluate. Rules that depend on layout, such as `target-size` and `scrollable-region-focusable`, are also unreliable there.
   - **Fix:** report the `incomplete` contrast nodes (or fail on new ones), and list both points under "Audit limits".

5. **The catalog test has some fragile special cases.** File: `apps/web/src/i18n/catalog.test.ts`.
   - Line 85 maps *any* identifier named `message` passed to `t()` anywhere in `src` to `['actions.skipped', 'shell.completed']`.
   - The `domains` table (lines 40-79) repeats value sets by hand that already exist as types in the code.
   - The hardcoded-English scan only looks at `aria-label`, `title` and `placeholder`. There are no uses of `alt`, `aria-description` or `aria-roledescription` today.
   - **Fix:** limit the `message` special case to `TaskList.tsx` / `showCompletion`, and add `alt`, `aria-description` and `aria-roledescription` to the attribute list.

6. **The dark-theme colour change is not recorded as a design decision.** File: `apps/web/src/index.css:41`.
   - Dark text on the blue primary passes contrast and keeps the blue, but it is a visible change: every primary button and checked checkbox now has dark text or check marks in dark mode.
   - The hover state (`hover:bg-primary/90`, which gets slightly darker in dark mode) is not audited.
   - **Fix:** add a one-line note in `design/ui-decisions.md`, or darken the dark primary enough to keep white text. Either is fine, but write the choice down.

7. **The report doesn't fully follow `CONVENTIONS.md` §12.** File: `tasks/P1-T12-a11y-i18n.REPORT.md`. It does not cite commit subjects, and the "Selected verification output" block is trimmed rather than verbatim.

## Acceptance criteria checklist

| Criterion | Status |
| --- | --- |
| axe harness, pinned exact version, lockfile + `pnpmDeps` hash | ✅ `axe-core` `4.10.3`; hash updated; Nix quality build passed (from the evidence file) |
| Fails on critical/serious; rules jsdom can't evaluate are stated | ✅ (only partly stated, see MINOR 4) |
| Views: Inbox, Today/Overdue, Next 7, Completed, list, tag, detail, org dialogs, Settings, empty/error, light + dark | ✅ (Schedule editor only partly, see MINOR 3) |
| Chromium contrast in light/dark, desktop + 390 px, against built SPA with mocked API | ✅ I ran it and it passed; it also fails when the tokens are reverted |
| 24×24 target measurement, no undocumented exceptions | ✅ Checks each control's own box, claims no exceptions; fails when the checkbox is shrunk |
| Keyboard: tab order, focus ring, Escape returns focus, arrows | ✅ Covered by the browser script (no CI tests, see MINOR 1) |
| Catalog: used ⊆ catalog, catalog ⊆ used (ignore list empty), ICU parse, hardcoded-English scan | ✅ Negative control confirmed |
| Numbers via `Intl` | ✅ ICU `number` args; `Intl.NumberFormat` for the year in `Schedule.tsx:125` |
| REPORT with per-view findings, limits, self-review | ✅ (see MINOR 4 and 7) |
| `git diff --check`, no `file://`, secrets, IPs or paths | ✅ |

## What I verified

- `git diff --check origin/main...HEAD`: clean. A grep of the diff for `file://`, home paths and private IP ranges found nothing.
- `nix develop -c pnpm install --frozen-lockfile`: succeeded.
- `pnpm exec vitest run src/accessibility.test.tsx src/i18n/catalog.test.ts` in `apps/web`: 2 files, 27 tests passed.
- Throwaway untracked jsdom test (deleted afterwards): markup with an unnamed `<button>`, an `<img>` with no alt text and an unlabelled `<input>` produced serious/critical violations with `color-contrast` turned off, so the harness is not vacuous.
- Throwaway copy of `catalog.test.ts` with an extra fake source containing `<p title="Hello">Hi {t("nope.key")}</p>`: failed, listing `../fake.tsx Hello` and `../fake.tsx Hi`.
- `nix develop -c pnpm --filter @brinketask/web audit:a11y`: passed ("Accessibility, contrast and target checks passed in both themes and viewports.").
- Negative control, contrast: in the built `dist` CSS, I set muted-foreground back to 55.6% and dark primary-foreground back to 98.5%, then ran `node scripts/accessibility.mjs`. It exited 1 with 62 `color-contrast` failures across all views, both widths and both themes. I restored the CSS afterwards.
- Negative control, target size: I set `.size-6{width:16px;height:16px}` in the built CSS. The script exited 1 and listed the `role="checkbox"` controls in the Inbox, Today, Next 7 Days, Roadmap, Planning and Task details views. I restored the CSS afterwards.
- Code reading:
  - Arrow navigation follows `visibleRows`, which in grouped views is the groups flattened in display order (`TaskList.tsx:131-133`).
  - The Workspace Escape handler runs after Radix layers have called `preventDefault()`, so menus and dialogs close first.
  - `@playwright/test` resolves from the root devDependencies.
  - The Nix filesets include `apps/`, so the new script is linted in the quality check.
- Not run, per the verification policy: the full test suite, the Nix flake check, smoke and e2e. Those results come from `.review-evidence.md`.

VERDICT: APPROVE
