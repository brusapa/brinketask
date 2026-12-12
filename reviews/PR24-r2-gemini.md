# Review round 2 of PR #24 by Gemini 4 Neon

## Summary

Reviewed the round-1 fix delta (`f65c57c..HEAD`, 9 commits `e84dc57` through `d4a3e0f`) against every round-1 finding (Claude and Gemini) and every item in the fix brief. All seven brief items—including all five round-1 `IMPORTANT` findings—are resolved cleanly with targeted regression tests and exact request-count assertions, and the `react-hooks/refs` follow-up (`113562a`) moves ref mutation cleanly out of render helpers. No blocking or important regressions were introduced; two minor polish observations in the new delta are noted below.

---

## Status of previous findings and fix brief items

### Fix brief items

| Brief item | Linked R1 findings | Status | Evidence |
| --- | --- | --- | --- |
| 1. Move to list confirmation, `<optgroup>`, `moveFocus` guard | Claude I-1, Claude m-5 (optgroup), Gemini m-3 (`moveFocus`) | **Resolved** | `apps/web/src/Detail.tsx:24-72, 235-244` extracts `MoveToList` with local `chosen` state, `<optgroup label={folder.name}>`, and an explicit `Move` button (`org.confirmMove`) disabled while `busy \|\| destination === listId`. `apps/web/src/TaskList.tsx:424-428` guards `moveFocus.current` with `if (moved.listId !== list.id)`. Verified by `apps/web/src/Workspace.test.tsx:1178-1211` (0 requests on select change, 1 PATCH on click, `<optgroup>` containment), `Workspace.test.tsx:1229-1240` (no-op move leaves ordinary close focus intact), and `dev/testenv/check-organization.mjs:126-128`. |
| 2. Tag delete task version refresh | Gemini I-1 | **Resolved** | `apps/web/src/Workspace.tsx:27, 152, 222` wires `taskRevision` + `tagDeleted` between `OrganizationNav` and `TaskList`. `apps/web/src/OrganizationNav.tsx:134-138` triggers `tagDeleted()` after `DELETE /api/v1/tags/:id`. `apps/web/src/TaskList.tsx:45-47, 58, 92-124, 139` blocks mutations while `refreshing` and refetches `api.tasks(list.id)` (plus `api.get(linked.id)` for deep-linked tasks not in `tasks`). Verified by `apps/web/src/Workspace.test.tsx:1242-1286` (follow-up edit sends `version: 2`, no `409`, exact reads/mutations). |
| 3. `404` target recovery for move & tags | Claude m-3, Gemini I-2 | **Resolved** | `apps/web/src/Workspace.tsx:221` passes `reloadOrganization` to `TaskList`. `apps/web/src/TaskList.tsx:134-163, 433, 452` reloads organization data when `move` or a `tagIds` `save` hits `404` while `api.get(id)` still succeeds, and displays `t('org.missingTarget')` (`"That list or tag no longer exists."`, `apps/web/src/i18n/locales/en.json:201`). Verified for both `move` and `tag` with exact read/mutation sequences in `apps/web/src/Workspace.test.tsx:1288-1343`. |
| 4. Options menu dismissal & post-reorder focus | Claude m-2, Gemini I-3 | **Resolved** | `apps/web/src/OrganizationNav.tsx:81-88, 298-306` dismisses open `<details>` menus on capture-phase outside `pointerdown`, `Escape` (returning focus to `<summary>`), and `onBlur` leaving the menu. `apps/web/src/OrganizationNav.tsx:42-53, 80, 192, 309, 339-345` uses `useReorderFocus(org)` (`useRef` + `useLayoutEffect([org])`) to restore focus to the moved row's `<summary>` after DOM reorder commits. Verified in `apps/web/src/OrganizationNav.test.tsx:208-253` (Escape, pointer-down, blur, `Move up` and `Move down` focus) and in Chromium via `dev/testenv/check-organization.mjs:132-135`. |
| 5. Dialog retry ID clearing & reload-before-close | Gemini I-4 | **Resolved** | `apps/web/src/OrganizationNav.tsx:118-119` clears `pending` on any non-408 4xx `ApiError` (`e.status >= 400 && e.status < 500 && e.status !== 408`). `apps/web/src/OrganizationNav.tsx:122-125` awaits `reload(...)` before calling `edit(undefined)` on `version_conflict`/`not_found` so removed triggers are disconnected before `onCloseAutoFocus` runs. Verified in `apps/web/src/OrganizationNav.test.tsx:255-305` (`409 id_conflict`, `400 invalid_name`, `408 timeout`, and `404`/`409` reload-before-close focus fallback). |
| 6. Preserve uncached tag IDs on save | Claude m-4 | **Resolved** | `apps/web/src/Detail.tsx:181-184` computes `patch.tagIds = [...tagIds, ...task.tagIds.filter((id) => !visible.includes(id))]`. Verified in `apps/web/src/Workspace.test.tsx:1345-1359` (1 PATCH carrying `[eventId, unknown]`, 0 extra reads). |
| 7. Cheap minors bundle | Claude m-1, m-5; Gemini m-1, m-2, m-3 | **Resolved** | `org.noColor` / `org.noFolder` added (`en.json:185-186`, `OrganizationNav.tsx:453, 473`; `OrganizationNav.test.tsx:116-119`); shadcn `<Checkbox>` used for task tags with `tagDraft` state (`Detail.tsx:113-114, 210-226`; `Workspace.test.tsx:1361-1380`); `variant="destructive"` on delete confirm (`OrganizationNav.tsx:498`; `OrganizationNav.test.tsx:111-114`); delete dialogs bind consequence text via `DialogDescription` (`dialog.tsx:6`, `OrganizationNav.tsx:405, 431-433`; `OrganizationNav.test.tsx:108-110`); Inbox pinned first with ASCII `<`/`>` comparison in `OrganizationNav.tsx:38-40, 185-191` and `dev/testenv/check-organization.mjs:49, 83, 91-96, 137-138` (`OrganizationNav.test.tsx:307-329`); `notify('')` clears previous error before Retry (`OrganizationNav.tsx:389`; `OrganizationNav.test.tsx:331-353`). |

### Round-1 minor items outside the fix brief (deferred to issue #17)

- **Claude m-6 / Gemini m-4 (remaining test coverage):** `Move down` focus, reload-failure retry, and exact `404`/`409` alert text assertions were added (`OrganizationNav.test.tsx:227-253, 331-353`, `Workspace.test.tsx:1206, 1327`). Drag-and-drop unit test, next-row move focus, subtask move hiding, and active-list deletion fallback were explicitly deferred by the fix brief.
- **Gemini m-1 (remaining label polish):** `Move to list` label spacing (`Detail.tsx:47`) and shadcn tag checkboxes (`Detail.tsx:212`) were fixed; dialog `<label>` spacing classes and redundant `aria-label` attributes on `NativeSelect` were deferred by the fix brief.
- **Gemini m-2 (remaining live-region polish):** Persistent `"Changes saved"` sidebar status text and splitting `role="alert"` vs. `role="status"` in `OrganizationNav` were deferred by the fix brief.

---

## New findings (delta `f65c57c..HEAD`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Keyboard reorder rollback does not re-queue focus on the moved row's `<summary>`** — `apps/web/src/OrganizationNav.tsx:192-200`
   `requestReorderFocus(focusId)` runs before the optimistic `changed(...)` call and clears `pendingId.current` after that commit, but the error rollback callback `() => changed(org)` does not call `requestReorderFocus(focusId)`. If the reorder `PATCH` fails and the DOM row is moved back to its previous position, browsers can drop focus from the `<summary>` to `document.body`.
   **Fix:** Update the rollback callback in `reorder()` to `() => { if (focusId) requestReorderFocus(focusId); changed(org); }`.

2. **Tag-deletion refresh briefly unmounts the task list for `Loading…`** — `apps/web/src/TaskList.tsx:45-47, 317-376`
   Because `loaded` is `loadedRevision === revision`, incrementing `revision` after a tag delete sets `loaded` to `false` and replaces the rendered task list in `<main>` with `<p>{t('session.loading')}</p>` until `api.tasks(list.id)` resolves, even though `rows` and `Detail` remain mounted and `busy` (`writing || refreshing`) already prevents stale mutations.
   **Fix:** Keep the task list rendered while refreshing cleanly (e.g. `{loaded || (refreshing && !loadFailed) ? (...) : loadFailed ? (...) : (...)}`), while retaining `busy = writing || refreshing` so edits wait for the refreshed versions without flashing a loading state.

---

## What I verified

- Inspected `git log --stat f65c57c..HEAD`, the full diff `git diff f65c57c..HEAD` across all modified source, test, i18n, and Chromium script files, the commit `113562a` diff, `tasks/P1-T6-organization-ui.REPORT.md`, `.review-evidence.md`, and the updated desktop light/dark screenshots (`design/shots/impl/organization-desktop-light.png`, `design/shots/impl/organization-desktop-dark.png`).
- `git diff --check origin/main...HEAD` — exited 0 (no whitespace errors); scanned `git diff f65c57c..HEAD` for `file://`, home-directory paths, and private IPs — none found.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/OrganizationNav.test.tsx src/Workspace.test.tsx` — exited 0 (`2 passed`, `111 passed`: 16 in `OrganizationNav.test.tsx`, 95 in `Workspace.test.tsx`).
- `git status -s` — clean tracked working tree (only untracked `.review-evidence.md`).
- Per verification policy, did not run the full test suite, Nix checks, test pod, smoke test, or E2E suite (orchestrator and implementer evidence in `.review-evidence.md` and `tasks/P1-T6-organization-ui.REPORT.md` report `pnpm lint`, `pnpm typecheck`, `pnpm build`, 165/165 web tests, and Nix `quality` check with 947 tests passing).

VERDICT: APPROVE
