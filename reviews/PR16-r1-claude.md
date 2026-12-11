# Review of PR #16 by Claude Opus 5.5

## Summary

The PR delivers the T4a web shell. It has an OIDC auth gate, a typed API client that parses responses with the shared Zod schemas, a sidebar with lists, quick-add, a detail panel, complete/undo with optimistic rollback, delete/restore, a persisted theme switch, an ICU catalog, tests and screenshots. Most of the core logic is careful and correct:

- **Idempotent create:** a synchronous ref lock blocks double submits, and an uncertain create is retried with the same UUIDv7 and the exact same body, as `docs/api.md` requires.
- **Version conflicts:** a conflict refetches the task and shows a non-blocking notice.
- **Session expiry:** a 401 anywhere returns to the sign-in screen.
- **Same-origin writes:** writes never set `Origin` by hand.
- **Delete/restore:** delete sends the version in the JSON body (the server accepts this), and restore uses the deleted version.
- **Tests:** they assert exact request counts and bodies.

Two acceptance-relevant problems remain:

1. Completing a task with the keyboard drops focus to `<body>`, so the 6-second Undo is effectively unreachable by keyboard.
2. The UI does not use shadcn/ui, which `DECISIONS.md` and `design/ui-decisions.md` require. It uses native controls with hand-written CSS, so the mobile detail "sheet" is not a modal dialog. The report does not mention this deviation.

There are also several smaller i18n, a11y and UX issues.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Completing a task with the keyboard loses focus, so Undo is unreachable in time** — `apps/web/src/TaskList.tsx:100-104` (optimistic removal), `apps/web/src/TaskList.tsx:203-210` (toast)
   - **Problem:** `complete()` removes the row that holds the focused checkbox, so focus falls to `<body>`. I confirmed this with a throwaway test: after Space/click on the checkbox, `document.activeElement === document.body`.
   - The Undo button is the last element in the DOM, after the sidebar, list and detail panel. The toast closes after 6 s with no pause on focus or hover, so a keyboard or screen-reader user cannot realistically reach it in time.
   - This breaks the brief's "Keyboard accessible" requirement (deliverable 5) and SPEC §5.8 (full keyboard navigation, WCAG 2.2 AA, including 2.2.1 Timing Adjustable).
   - **Fix:**
     - After completing, move focus to the next row's checkbox (or the previous one, or quick-add if the list is empty).
     - Pause the toast timer while the toast has focus or hover.
     - Add a keyboard path to Undo, for example a focusable toast that is announced, or `Ctrl+Z`.
     - Add a test asserting where focus goes after completion.

2. **shadcn/ui is not used, and the mobile detail panel is not a dialog** — `apps/web/src/Workspace.tsx`, `apps/web/src/TaskList.tsx`, `apps/web/src/Detail.tsx`, `apps/web/src/index.css` (new `.workspace`/`.detail`/`.notice` rules)
   - **Problem:** `DECISIONS.md:90`, `SPEC-MVP.md:19` and `design/ui-decisions.md:15` say the web UI is built "with React + shadcn/ui on semantic design tokens". The brief points to the existing shadcn `components/ui`.
   - The PR adds no shadcn components. It uses native `button`/`input`/`select`/`checkbox` plus about 200 lines of global bespoke CSS.
   - Practical a11y consequences:
     - On mobile (`index.css` `@media (max-width: 760px) .detail { position: fixed; inset: 0 }`), the detail panel is a plain `<aside>` covering the screen. There is no `role="dialog"`/`aria-modal`, no focus trap, and the list behind it stays in the tab order and the accessibility tree.
     - The mobile menu button has no `aria-controls` (`apps/web/src/Workspace.tsx:39`).
   - `tasks/P1-T4a-web-shell.REPORT.md` lists no deviation here.
   - **Fix:** Use the shadcn primitives: `Button`, `Input`, `Textarea`, `Select`, `Checkbox`, `Sheet` (a dialog with focus trap on mobile) and `Sonner`/toast for notices. Alternatively, record an explicit, justified deviation in the report and get it accepted. In either case, make the mobile detail a modal dialog: `role="dialog"`, `aria-modal`, and `inert` on the background.

### MINOR

3. **Completing any task closes the open detail panel of a different task and discards unsaved edits** — `apps/web/src/TaskList.tsx:104`
   - `select(undefined)` runs no matter which task was completed. I reproduced it: open task A, edit its title, tick task B's checkbox. A's panel closes and the edit is lost.
   - **Fix:** `select((s) => (s === task.id ? undefined : s))`. Apply the same change in `remove()` at line 125.

4. **Dates, times and recurrence are shown as raw machine strings, not with `Intl`** — `apps/web/src/TaskList.tsx:180` (`row.dueDate`), `apps/web/src/Detail.tsx:127` (`task.rrule`), `apps/web/src/Detail.tsx:137` (`r.atTime`)
   - SPEC §5.8 says "dates and numbers with `Intl`". The screenshots show `2026-12-15`, and an RRULE would appear as `FREQ=WEEKLY;BYDAY=MO`. The brief asks for recurrence shown "as text".
   - **Fix:** Format civil dates with `Temporal.PlainDate.from(d).toLocaleString(i18n.language, …)` and times likewise. Until T4b, show recurrence through an ICU message, at least a generic "Repeats" label, not the raw rule.

5. **Quick-add input is `disabled` while a request is in flight** — `apps/web/src/TaskList.tsx:159`
   - Current Chromium blurs a focused control when it becomes disabled (focus fixup). After pressing Enter, focus is likely lost, which breaks rapid sequential entry by keyboard. jsdom cannot show this; I reasoned it from browser behaviour.
   - **Fix:** Use `readOnly`/`aria-busy` instead of `disabled` (the ref lock already prevents duplicates), or refocus the input after success.

6. **Toast live region is created on demand** — `apps/web/src/TaskList.tsx:203`
   - The `role="status"` element is inserted together with its text. Several screen readers do not announce content of newly inserted live regions.
   - Errors also use `role="status"`, not `alert`.
   - **Fix:** Render a persistent, empty live-region container and change only its content. Use `role="alert"` for errors.

7. **Touch targets are below the spec's 24 px** — `apps/web/src/TaskList.tsx:170-176`, `apps/web/src/index.css` (`.task-list li`)
   - The native checkbox is about 13 px (see `design/shots/impl/mobile.png`). SPEC §5.8 asks for targets of at least 24 px. WCAG's spacing exception probably saves AA, but not the stated product rule.
   - **Fix:** Size the checkbox, or its label hit area, to at least 24×24 px.

8. **Completing a non-recurring parent with open subtasks does not show the prompt** — `apps/web/src/TaskList.tsx:98-122`
   - SPEC §5.2 requires a "Complete subtasks too?" prompt. The brief does not call for it in T4a, but the report should list it as deferred.
   - **Fix:** Note it in `tasks/P1-T4a-web-shell.REPORT.md` and in T4b/T4c, or send `completeSubtasks` after a confirm.

9. **Two `<h1>` per page, and the Escape listener is global** — `apps/web/src/Workspace.tsx:45` and `apps/web/src/TaskList.tsx:142`; `apps/web/src/Detail.tsx:27-33`
   - The sidebar brand is an `h1` alongside the list title. Escape anywhere silently discards unsaved detail edits.
   - **Fix:** Make the brand a non-heading or a `p`. Scope Escape to the panel, or warn when the form is dirty.

10. **Error mapping drops server codes for 400 and 409** — `apps/web/src/api/tasks.ts:38-46`
    - Every 400 becomes `validation` without reading the body. A 409 `id_conflict`, for example on retry after the task was deleted, becomes a generic `failed`, and the stale `pendingCreate` is reused forever.
    - **Fix:** Parse the error code for all statuses. On `id_conflict`, clear `pendingCreate.current` so the next submit mints a new id.

11. **Undo window lengths differ from SPEC** — `apps/web/src/TaskList.tsx:108`
    - SPEC §5.2 says 10 s for the Undo toast. The brief says about 6 s, and the PR follows the brief.
    - **Fix:** Note the deviation in the report or align with SPEC. The server window is 60 s.

## What I verified

- `git diff --stat origin/main...HEAD`: 14 files, +1113/−35. That is within the size budget, the server is untouched, and there are no new dependencies.
- `nix develop -c pnpm --filter @brinketask/web test`: **3 files, 15 tests passed**.
- `nix develop -c pnpm --filter @brinketask/web typecheck`: clean.
- I wrote a throwaway Vitest repro in `apps/web/src/`, ran it, then deleted it. `git status` afterwards showed only the untracked `.review-evidence.md`. It confirmed:
  - focus is on `<body>` after a checkbox completion (finding 1);
  - completing task B closes task A's detail panel and discards an unsaved title edit (finding 3).
- Read `docs/api.md` and `apps/server/src/tasks/routes.ts`:
  - `DELETE /tasks/:id` accepts `{version}` in the JSON body.
  - Create idempotency requires an identical body, and the client resends `pendingCreate` verbatim.
  - Restore requires the deleted version, and the client uses `deleted.version`.
  - Undo uses `completion.id`.
- `newTaskId()` produces `tttttttt-tttt-7xxx-[89ab]xxx-…`, which is a valid UUIDv7. The variant comes from `randomUUID`. `Date` is used only for the UUID timestamp, not for calendar logic.
- Checked the tests against the acceptance criteria in brief §7:
  - covered: quick-add with one POST and a UUIDv7, double submit, uncertain-create retry with the same body, complete plus a single undo with the returned completion id, optimistic rollback, `version_conflict` refetch, restore rejection, 401 return to sign-in, theme persistence, and the i18n key scan;
  - the 401-vs-signed-in auth gate is covered by the existing `App.test.tsx`;
  - no test checks focus or keyboard behaviour.
- Looked at `design/shots/impl/desktop-light.png`, `desktop-dark.png` and `mobile.png`. The layout matches the wireframe structure, and the dark theme works. They show raw ISO dates and small checkboxes.
- Read `.review-evidence.md`: the quality check, CI and the diff hygiene grep are reported as passing. I did not re-run nix, smoke or e2e, per the verification policy.

VERDICT: CHANGES_REQUESTED
