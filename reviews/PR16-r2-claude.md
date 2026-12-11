# Review round 2 of PR #16 by Claude Opus 5.5

## Scope

- **New commits reviewed:** `d4f0227..5a6c490` (14 commits after the round-1 reviews commit `ffa997b`).
- **Changed files:**
  - code in `apps/web/src/`: `TaskList`, `Detail`, the new `Notices`, `Workspace`, `api/tasks`, `ensure-temporal`;
  - new shadcn primitives in `components/ui/`;
  - `index.css`, `en.json`, tests;
  - new dependencies `@radix-ui/react-checkbox`, `@radix-ui/react-dialog` and `temporal-polyfill` (same version as core), with the updated `pnpmDeps` hash;
  - refreshed screenshots and the report.
- The server, schema, Nix modules and frozen trees are unchanged.

## 1. Status of previous findings and brief items

| Item | Source | Status | Evidence |
| --- | --- | --- | --- |
| Focus after completion, Undo pause, keyboard path, 10 s window | Claude I-1 / brief 1 | **Resolved** | `TaskList.tsx:137-139` moves focus to the next checkbox, then the previous one, then quick-add, before the optimistic removal. `Notices.tsx:245-293` pauses the timer on hover or focus and resumes with the remaining time. Undo renders right after `<main>` in DOM order. Duration is 10000 ms (`TaskList.tsx:146`). Tests: "moves focus to the next checkbox…" and "pauses the ten-second Undo countdown…". |
| shadcn/ui, modal mobile detail, `aria-controls` | Claude I-2 / brief 2 | **Resolved** | Uses Button, Input, Textarea, NativeSelect, Checkbox (Radix) and Sheet (Radix Dialog with `aria-modal`, focus trap and Escape). `.workspace` is made `inert` while the modal is open (`TaskList.tsx:40-47`). The menu button has `aria-controls="workspace-sidebar"` (`Workspace.tsx:44`). The old bespoke CSS is gone; the remaining layout rules sit in `@layer components` on the tokens. Sonner was optional and is not used; the custom live-region notices are documented in the report. |
| Read-only subtask/checklist checkboxes need names | Gemini I-1 / brief 3 | **Resolved** | `Detail.tsx:137,148` use `aria-label` on disabled Radix checkboxes. |
| Completing or deleting closes only the selected, no-longer-open task | Claude m-3, Gemini I-2 / brief 4 | **Resolved** | `replace()` deselects only when that task is no longer visible (`TaskList.tsx:85`), and `remove()` uses a functional `select` (`:168`). Tests cover an unrelated draft, a recurring task that advances, and a delete that finishes after a new selection. |
| Detail stays mounted; only the form is keyed; focus restored on close only; Escape scoped | Gemini I-3, Claude m-9 / brief 5 | **Resolved** | `<Detail>` is no longer keyed (`TaskList.tsx:263`), and the form is keyed by `id:version` (`Detail.tsx:79`). The heading gets focus only when `task.id` changes (`:64-66`). Escape is handled by `onKeyDown` on the desktop `<aside>` (`:211-213`) and by Radix on mobile. Row focus is restored only when the panel closes and focus is on `<body>` (`TaskList.tsx:48-54`). Test: "scopes Escape to details and returns focus…". |
| `:root { color-scheme: light }` | Gemini I-4 / brief 6 | **Resolved** | `index.css:9`, with `.dark { color-scheme: dark }` at `:33`. |
| Error notices: Dismiss, auto-dismiss, persistent live region, `role=alert` | Gemini I-5, Claude m-6 / brief 7 | **Resolved** | `Notices.tsx:319-330` always renders `role="status"` and `role="alert"` containers and swaps only their content. Errors get a localized Dismiss button and a 10 s timeout. On mobile the regions are portalled into the sheet so they are not inert. Test: "announces errors in a persistent alert…". |
| 404 on conflict refresh removes the row and closes the detail | Gemini I-6 / brief 8 | **Resolved** | `TaskList.tsx:103-110`. Test: "removes the selected task when its conflict refresh returns not found". |
| Touch targets ≥ 24 px | both / brief 9 | **Resolved** | The checkbox is `size-6` (`TaskList.tsx:217`). Delete has `min-h-6 min-w-6` on top of the default `h-9` Button. |
| Dates/times via Intl; recurrence as an ICU label | Claude m-4 / brief 10 | **Resolved** | `Temporal.PlainDate/PlainTime…toLocaleString(i18n.language, …)` (`TaskList.tsx:235`, `Detail.tsx:168`). `detail.repeats` replaces the raw RRULE. The Temporal polyfill is loaded on demand in `ensure-temporal.ts`. |
| Quick-add not `disabled` while in flight | Claude m-5 / brief 11 | **Resolved** | `readOnly` plus `aria-busy` (`TaskList.tsx:201-202`). The report says Playwright checked that focus is kept during a delayed create. |
| Map `id_conflict` and 400 codes; release `pendingCreate` on definitive rejection | Claude m-10, Gemini m-1 / brief 12 | **Resolved** | `api/tasks.ts` parses the body for every status. `TaskList.tsx:126-127` clears the pending create on 4xx except 408, and an uncertain result (network/5xx) keeps the original ID and body. Parametrized test at `Workspace.test.tsx:155,434`. |
| One `h1`, labelled landmarks, `aria-current` on the selected row | Claude m-9, Gemini m-2 / brief 13 | **Resolved** | The brand is a `<p>`. The sidebar `aria-label` and `nav aria-labelledby` are set (`Workspace.tsx:55,63`). The row has `aria-current` (`TaskList.tsx:228`). |
| `App.test.tsx` lists mock | Gemini m-4 / brief 14 | **Resolved** | `/api/v1/lists` now returns `{ lists: [] }`. |
| Report: fix-round section and deferred items | Claude m-8, m-11 / brief 15 | **Resolved** | The "Fix round 1" section records the 10 s Undo window, defers the "Complete subtasks too?" prompt to T4b, and lists the remaining Gemini m-3 polish. |
| Screenshots regenerated | brief | **Resolved** | All three files in `design/shots/impl/` were updated. |

## 2. New findings (delta only)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Activating Undo or Restore drops keyboard focus to `<body>`** — `apps/web/src/TaskList.tsx:149` and `:174`
   - **Problem:** Both undo handlers call `notify(undefined)` first. That unmounts the focused Undo button, and nothing moves focus afterwards; the close-restore effect only reacts to `active`. A keyboard or screen-reader user who uses Undo ends up at the top of the document, not on the restored task.
   - **Fix:** After a successful `replace(...)` in each undo/restore action, focus the restored task with `document.getElementById('complete-' + task.id)?.focus()`. On failure, focus quick-add. Add one `toHaveFocus` assertion to the existing Undo test.

2. **Read-only checkbox names are announced twice** — `apps/web/src/Detail.tsx:136-139` and `:147-149`
   - **Problem:** `aria-label={r.title}` repeats the visible text right next to it, so screen readers read the title twice.
   - **Fix:** Put the text in a `<span id=…>` and use `aria-labelledby`, or wrap the checkbox and text in a `<label>`. This is cosmetic only and is not an axe failure.

3. **Optional: a shortcut to Undo** — `apps/web/src/Notices.tsx`
   - **Problem:** Undo is reachable as the brief requires (right after the list, with the timer paused on focus). In a long list, though, a keyboard user has to tab past two stops per row to get there.
   - **Fix:** A `Ctrl/Cmd+Z` handler while an undoable notice is shown would remove that friction. This is a suggestion, not a requirement.

## What I verified

- **Commits and history:** read `git log origin/main..HEAD`, then read every changed source file in full at HEAD. These were `TaskList.tsx`, `Detail.tsx`, `Notices.tsx`, `Workspace.tsx`, `components/ui/{sheet,checkbox,native-select}.tsx` and `ensure-temporal.ts`, plus the diffs of `api/tasks.ts`, `en.json`, `index.css`, `main.tsx`, `test-setup.ts`, `package.json`, `nix/package.nix` and the report.
- **Event and effect ordering:**
  - Focus moves after the `run` lock check, so double-clicks don't steal focus.
  - Layout-effect cleanup removes `inert` in the mutation phase, before the focus-restore effect runs in the layout phase.
  - The `remaining`-reset effect runs before the timer effect in the same commit, so the pause/resume arithmetic is correct.
  - Draft and focus handling across the mobile breakpoint is driven by the form's ref-cleanup snapshot, keyed by `id:version`.
- **Dependencies:**
  - `temporal-polyfill` in web is pinned to `1.0.9`, the same version as `packages/core`.
  - The Radix packages are pinned exactly.
  - `pnpmDeps` was updated with the lockfile.
- **Tests:** `pnpm --filter @brinketask/web exec vitest run` inside `nix develop` → **Test Files 3 passed, Tests 29 passed**. Regression tests exist for focus after completion, Undo pause, unrelated drafts, a delete that finishes after a new selection, Escape and focus restoration, a recurring task that advances, a 404 on conflict refresh, error alert and dismissal, and the mapped 409/400 codes.
- **Evidence file:** read `.review-evidence.md`. The quality check passed and the hygiene greps are clean. Per policy I did not re-run nix, smoke, e2e or the full suite.
- **Working tree:** `git status` shows only the untracked `.review-evidence.md`; no tracked files were modified.

VERDICT: APPROVE
