# Review round 2 of PR #16 by Gemini 4 Neon

Reviewed delta: commits `ffa997b..5a6c490` (15 commits since the round 1 review commit).

## Resolution of previous findings and fix brief items

| Brief item | Previous finding(s) | Status | Evidence |
| --- | --- | --- | --- |
| 1. Focus + Undo + 10 s window | Claude I-1, Claude m-11 | **Resolved** | `apps/web/src/TaskList.tsx:137-139` moves focus to the next row's checkbox, previous row's checkbox, or `#quick-add` before hiding the completed row; `apps/web/src/TaskList.tsx:146` sets the Undo window to `10000` ms (SPEC §5.2); `apps/web/src/TaskList.tsx:262` places `<Notices>` right after `<main className="task-list">` and before `<Detail>`; `apps/web/src/Notices.tsx:22-75,81-88` pauses/resumes the countdown on hover/focus and applies `focus-visible:outline-2` plus the shadcn ring. Covered by `apps/web/src/Workspace.test.tsx:205-261`. |
| 2. shadcn/ui primitives & mobile modal Sheet | Claude I-2 | **Resolved** | Added shadcn primitives in `apps/web/src/components/ui/{button,checkbox,input,native-select,sheet,textarea}.tsx` on the existing semantic tokens (pinning `@radix-ui/react-checkbox` `1.4.4` and `@radix-ui/react-dialog` `1.3.4` in `apps/web/package.json:28-29`, `pnpm-lock.yaml`, and `nix/package.nix:41`), replaced native controls across `App.tsx`, `Workspace.tsx`, `TaskList.tsx`, `Detail.tsx`, and `Notices.tsx`, and trimmed `apps/web/src/index.css` to 158 lines. Mobile details render via Radix `Sheet`/`SheetContent` (`apps/web/src/components/ui/sheet.tsx:8-23`, `apps/web/src/Detail.tsx:186-206`) with `role="dialog"`, `aria-modal="true"`, focus trap, and `background.inert = true` (`apps/web/src/TaskList.tsx:40-47`). Mobile menu button adds `aria-controls="workspace-sidebar"` (`apps/web/src/Workspace.tsx:44,54`). Remaining choices (browser date picker via `Input`, live-region `Notices` with shadcn buttons) are documented in `tasks/P1-T4a-web-shell.REPORT.md:46`. |
| 3. Accessible names on read-only checkboxes | Gemini I-1 | **Resolved** | `apps/web/src/Detail.tsx:137` (`aria-label={r.title}`) and `apps/web/src/Detail.tsx:148` (`aria-label={r.text}`) name the disabled subtask and checklist `<Checkbox>` controls. |
| 4. Preserve selection on unrelated complete/delete | Claude m-3, Gemini I-2 | **Resolved** | `apps/web/src/TaskList.tsx:83-85` clears selection only when the updated task is no longer open/visible in the list and matches `selected`; `apps/web/src/TaskList.tsx:168` applies the same guard on delete. Covered by `apps/web/src/Workspace.test.tsx:263-289,308-322` (unrelated complete, earlier delete, and advancing recurring task). |
| 5. Stable `<Detail>` mount, keyed inner form, scoped Escape & focus restore | Gemini I-3, Claude m-9 (Escape) | **Resolved** | `apps/web/src/TaskList.tsx:264` keeps `<Detail>` mounted across task switches and version updates; `apps/web/src/Detail.tsx:33,79` keys only `<form key={formKey}>` and preserves form field focus across version refreshes (and draft fields across mobile breakpoint changes) via `attachForm` (`Detail.tsx:34-63`); `Detail.tsx:64-66` focuses the heading only on `task.id` change; `Detail.tsx:211-213` scopes desktop Escape to `<aside>`; `TaskList.tsx:48-54` restores focus to the originating row (or `#quick-add` if removed) only when the panel closes and focus fell to `document.body`. Covered by `apps/web/src/Workspace.test.tsx:291-306,334-349`. |
| 6. `:root { color-scheme: light }` | Gemini I-4 | **Resolved** | `apps/web/src/index.css:9` adds `color-scheme: light;` to `:root` while preserving `.dark { color-scheme: dark; }` at line 33. |
| 7. Error notices: dismiss, auto-dismiss, persistent live regions, `role="alert"` | Gemini I-5, Claude m-6 | **Resolved** | `apps/web/src/Notices.tsx:90-111` keeps persistent `role="status"` and `role="alert"` containers (and portals into the mobile sheet's `noticeHostRef` when open so errors remain dismissible inside the modal focus trap) with a localized Dismiss button (`apps/web/src/i18n/locales/en.json:28`); `apps/web/src/TaskList.tsx:58,76` sets `error: true, duration: 10000`. Covered by `apps/web/src/Workspace.test.tsx:377-398`. |
| 8. 404 on `version_conflict` refresh removes row and closes detail | Gemini I-6 | **Resolved** | `apps/web/src/TaskList.tsx:99-111` assigns `error = refreshError`, then filters `rows` and clears `selected` when `error.kind === 'not_found'` before reporting. Covered by `apps/web/src/Workspace.test.tsx:350-361`. |
| 9. Touch targets >= 24×24 px for checkbox & Delete | Claude m-7, Gemini I-7 | **Resolved** | Row `<Checkbox>` uses `className="size-6 border-muted-foreground"` (24×24 px via `tailwind-merge`, `apps/web/src/TaskList.tsx:217`); Delete uses shadcn `<Button>` (`h-9` = 36 px) with `min-h-6 min-w-6` (`apps/web/src/Detail.tsx:175-182`). Confirmed visually in `design/shots/impl/{desktop-light,desktop-dark,mobile}.png`. |
| 10. Intl dates/times via `Temporal` & localized recurrence label | Claude m-4 | **Resolved** | `apps/web/src/ensure-temporal.ts` (loaded in `main.tsx:1` and `test-setup.ts:1`, pinning `temporal-polyfill` `1.0.9`) supplies `Temporal`; `apps/web/src/TaskList.tsx:235-237` formats `dueDate` via `Temporal.PlainDate.from(...).toLocaleString(i18n.language, { dateStyle: 'medium' })`; `apps/web/src/Detail.tsx:168-170` formats `atTime` via `Temporal.PlainTime.from(...).toLocaleString(i18n.language, { timeStyle: 'short' })`; `apps/web/src/Detail.tsx:156` + `en.json:44` render `"Repeats"` instead of raw `rrule`. |
| 11. Quick-add not `disabled` while in flight | Claude m-5 | **Resolved** | `apps/web/src/TaskList.tsx:201-202` replaces `disabled` with `readOnly={!loaded || busy}` and `aria-busy={busy}`. |
| 12. Map `id_conflict` (409) & 400 validation codes; clear `pendingCreate` on definitive rejections | Claude m-10, Gemini m-1 | **Resolved** | `apps/web/src/api/tasks.ts:11-24,48-81` parses the JSON `error` code across all statuses and maps 409 `id_conflict`/`version_conflict`/`cannot_restore`/`cannot_undo` plus 400 `invalid_title`/`title_too_long`/`description_too_long`/`invalid_priority`/`invalid_date` (fallback `'validation'`), with matching entries in `apps/web/src/i18n/locales/en.json:61-67`. `apps/web/src/TaskList.tsx:125-129` clears `pendingCreate.current` on definitive 4xx responses (`400..499` excluding `408`) while retaining it on uncertain failures. Covered by `apps/web/src/Workspace.test.tsx:154-180`. |
| 13. Single `<h1>`, labelled sidebar/nav landmarks, `aria-current` on selected row | Claude m-9 (h1), Gemini m-2 | **Resolved** | Sidebar brand is now `<p className="brand">` (`apps/web/src/Workspace.tsx:58`), leaving one `<h1>` per view (`Workspace.tsx:99,109`, `TaskList.tsx:183`, `App.tsx:72`); `<aside aria-label={t('shell.sidebar')}>` and `<nav aria-labelledby="lists-heading">` label the landmarks (`Workspace.tsx:55,62-63`); selected row exposes `aria-current={selected === row.id ? true : undefined}` (`TaskList.tsx:228`). |
| 14. Fix `App.test.tsx` `/api/v1/lists` mock | Gemini m-4 | **Resolved** | `apps/web/src/App.test.tsx:28-39` returns `{ lists: [] }` for `/api/v1/lists` in `mockSignedIn()`. |
| 15. Report "Fix round 1", deferred items, regenerated screenshots | Claude m-8, Claude m-11, Gemini m-3 | **Resolved** | `tasks/P1-T4a-web-shell.REPORT.md:40-66` adds "Fix round 1", records the 10 s Undo window, defers "Complete subtasks too?" to T4b and remaining Gemini m-3 polish (while fixing list-retry loading state in `TaskList.tsx:251-252` and priority chevron spacing via `NativeSelect`). Screenshots in `design/shots/impl/` were regenerated with synthetic data. |

---

## New findings (delta `ffa997b..5a6c490`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Undo test still waits on `.toBeEnabled()` after the checkbox moved to `aria-disabled`** — `apps/web/src/Workspace.test.tsx:197`, `apps/web/src/TaskList.tsx:221`
   - Commit `536126f` switched the completion `<Checkbox>` from HTML `disabled={busy}` to `aria-disabled={busy}` (`TaskList.tsx:221`). Because an `aria-disabled="true"` button is still enabled in the DOM, `await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled())` at `Workspace.test.tsx:197` succeeds immediately after the optimistic `replace(task)` instead of waiting for `api.undo()` to settle and reset `busy`.
   - **Fix**: Replace line 197 with `await waitFor(() => expect(screen.getByRole('checkbox')).toHaveAttribute('aria-disabled', 'false'));`.

2. **Sign-out button blends into the sidebar background** — `apps/web/src/App.tsx:55`, `apps/web/src/index.css:20,22,42,44,102`
   - `App.tsx:55` renders Sign out with `<Button variant="secondary">` (`bg-secondary`), which resolves to the exact same color as `.sidebar` (`bg-muted`) in both light and dark modes (`oklch(0.97 0 0)` / `oklch(0.269 0 0)`). As visible in `design/shots/impl/desktop-light.png` and `desktop-dark.png`, the button has no visible border or surface separation at rest.
   - **Fix**: Change `variant="secondary"` to `variant="outline"` on the Sign out `<Button>` in `apps/web/src/App.tsx:55`.

---

## What I verified

- Read `.review-evidence.md`, `reviews/PR16-r1-claude.md`, `reviews/PR16-r1-gemini.md`, the round-1 fix brief, `tasks/P1-T4a-web-shell.md`, `tasks/P1-T4a-web-shell.REPORT.md`, and `docs/CONVENTIONS.md`.
- Read every file modified in `ffa997b..5a6c490`: `apps/web/src/{App,Workspace,TaskList,Detail,Notices,ensure-temporal,main,test-setup,index.css,App.test,Workspace.test}.*`, `apps/web/src/api/tasks.ts`, `apps/web/src/components/ui/{button,checkbox,input,native-select,sheet,textarea}.tsx`, `apps/web/src/i18n/locales/en.json`, `apps/web/package.json`, and `nix/package.nix`.
- Cross-checked server/core validation error codes (`packages/core/src/{schemas,task-schemas}.ts`, `apps/server/src/tasks/`) against the codes mapped in `apps/web/src/api/tasks.ts:61-78` (`id_conflict`, `version_conflict`, `cannot_restore`, `cannot_undo`, `invalid_title`, `title_too_long`, `description_too_long`, `invalid_priority`, `invalid_date`).
- Visually inspected the regenerated screenshots `design/shots/impl/desktop-light.png`, `design/shots/impl/desktop-dark.png`, and `design/shots/impl/mobile.png` (confirming localized dates, 24×24 px checkboxes, NativeSelect chevron spacing, light/dark native date picker chrome, and synthetic data only).
- Ran targeted foreground commands (all exit 0, working tree unmodified):
  - `git diff --check ffa997b..HEAD` — clean.
  - Sensitive-string grep over `git diff ffa997b..HEAD` (excluding lockfile/PNGs) and out-of-scope diff check against `packages/`, `apps/server/`, `dev/`, `research/`, `spikes/`, and other Nix modules — no matches / empty.
  - `nix develop --command pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx src/App.test.tsx` — 2 files, 28 tests passed with no warnings.
  - Targeted Node check with `temporal-polyfill/global` confirming `Temporal.PlainDate.from('2026-12-15').toLocaleString('en', { dateStyle: 'medium' })` -> `Dec 15, 2026` and `Temporal.PlainTime.from('09:30' / '09:30:00').toLocaleString('en', { timeStyle: 'short' })` -> `9:30 AM`.

VERDICT: APPROVE
