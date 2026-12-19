# Review of PR #46 by Claude Opus 5.5

## Summary

The PR replaces the read-only subtask and checklist sections in the detail panel with an editable `TaskParts` component. With it you can add, rename, complete, delete with Undo and open subtasks, and add, edit, toggle, delete with Undo and reorder checklist items by drag, `Alt+↑/↓` or the menu. It also adds an optional `taskVersion` to checklist PATCH on the server, plus jsdom and E2E coverage. Most of it is solid:

- Version-conflict handling covers every checklist mutation, and the server check sits under the existing task lock.
- Optimistic rollback has tests for both a 409 and a 500.
- Keyboard moves keep focus on the moved item.
- Every new string is in the catalog.
- The repeat control is hidden for subtasks.

There is one real problem. Reopening a completed subtask after the client's 55-second undo window calls `POST /api/v1/tasks/:id/reopen`, and that endpoint does not exist on this branch or on `origin/main`. The 404 then goes through the generic `not_found` handler in `run()`, which closes the parent's detail panel and removes the parent from the list. I reproduced this in jsdom. The REPORT marks the requirement "Done with T19a", but the head being reviewed ships a broken and harmful path.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Reopening a subtask calls an endpoint that doesn't exist on this branch** — `apps/web/src/TaskParts.tsx:197`, `apps/web/src/api/tasks.ts:150`
   - **What's wrong:** Outside the undo window, unchecking a completed child calls `api.reopen()`, which posts to `/tasks/:id/reopen`. `apps/server/src/tasks/routes.ts` has no such route (only complete, skip, undo and restore), so the catch-all at `apps/server/src/app.ts:169` answers `404 {error:"not_found"}`.
   - **When it happens:** The brief requires "complete/reopen with the checkbox". On this head that works only within 55 s of completing the child in the same tab. It never works after a reload or for a child completed elsewhere.
   - **Docs:** The REPORT row "Complete or reopen a child after navigation or reload … Done with T19a" admits the dependency. The jsdom test (`Workspace.test.tsx:2553`) mocks a successful reopen, so CI can't catch it. The E2E flow only unchecks within the undo window.
   - **Fix (either one):** (a) make this PR depend on T19a: merge T19a first, rebase, and state the merge order in the PR description; or (b) until the endpoint exists, disable unchecking a completed child when no recent completion is recorded, and mark the coverage row "Partial".

2. **A 404 on a child or checklist action hides the parent task** — `apps/web/src/TaskList.tsx:750` (`run(..., active.id)` inside `changeParts`), together with `apps/web/src/TaskList.tsx:292-296`
   - **What's wrong:** `changeParts` passes the parent's ID to `run()`. Any `not_found` from a child request is then treated as "the parent is gone": the parent row is filtered out of `rows` and the panel is deselected.
   - **When it happens:** The missing reopen route above, and a subtask deleted in another tab and then completed, renamed or deleted here. That last case isn't covered by `taskVersion`, because subtask writes send the child's version, not the parent's.
   - **Reproduction:** I ran a temporary copy of `Workspace.test.tsx` with one extra test: a completed child, its checkbox clicked, and the mutation answering 404. The alert showed "no longer available", the `Title` field (the detail panel) was gone, and the parent title no longer appeared anywhere.
   - **Fix:** Run part actions with `refreshMissing: 'task'`, or catch `not_found` inside `changeParts` and do `replace(await api.get(active.id))` plus an error notice, so only the missing child disappears. Add a jsdom test for "child deleted elsewhere → parent stays open and is refreshed".

### MINOR

1. **Drag handle is a 16 px target** — `apps/web/src/TaskParts.tsx:356-369`
   - The draggable `<span>` is only as large as the 16 px grip icon. WCAG 2.5.8's "equivalent control" exception covers it, since the Move up/down buttons and `Alt+Arrow` exist, and the a11y audit passes.
   - **Fix:** Give the handle `size-6` with a centred grip, as the prototype does, for easier pointer use.

2. **Undo of a checklist delete reuses the old `sortKey`** — `apps/web/src/TaskParts.tsx:428-433`
   - If someone inserts or reorders items between the delete and the Undo, the restored item can share a `sortKey` with a sibling, which makes the order unstable.
   - **Fix:** Omit `sortKey` on a conflict, or recompute it between the current neighbours.

3. **The client's 55 s undo window is a hidden constant** — `apps/web/src/TaskParts.tsx:184`
   - It shadows the server's `UNDO_WINDOW_SECONDS = 60` (`apps/server/src/tasks/clock.ts:7`).
   - **Fix:** Export the window from `packages/core` (or add a comment linking the two) so they can't drift apart.

4. **Checklist menu is a bare `<details>`/`<summary>` without menu semantics** — `apps/web/src/TaskParts.tsx:383-440`
   - It works with the keyboard and Escape is handled, but it doesn't follow the shadcn `DropdownMenu` pattern used elsewhere (no arrow-key roving and no `role="menu"`).
   - **Fix:** Consider switching to `DropdownMenu` for consistency with the coming P1-T19b context menu.

### Spec coverage check

I checked the REPORT table against SPEC-MVP §5.2, §5.4 and the prototype items:

- **§5.2:** Fields, one subtask level, the "Complete subtasks too?" prompt, the checklist, soft delete with a 10 s Undo, and the 409 "This task changed elsewhere" message (catalog string updated) are covered.
- **§5.4:** No child repeat control (`Schedule.tsx:205`, asserted in E2E). Reset on advance is server-side and already existed.
- **Deferred items:** Sidebar drag (P1-T18) and prototype items 4/6 (P1-T19b) are deferred openly, with the tracking brief and issue named. I don't consider that silent.
- **Wrong status:** The only row that is wrong for this head is the reopen row (IMPORTANT 1).
- **§5.7:** Not touched; search over checklist text already existed.

## What I verified

- `git diff origin/main...HEAD` and the full read of `TaskParts.tsx`, plus the `TaskList.tsx`, `Detail.tsx`, `api/tasks.ts`, server, schema, docs, i18n and E2E changes.
- Checked `apps/server/src/tasks/routes.ts` for a reopen route: there is none. Checked the API catch-all at `app.ts:169`, which returns a JSON `not_found` 404, and confirmed the client maps that to `ApiError('not_found')`.
- Checked the server undo window: `UNDO_WINDOW_SECONDS = 60`.
- `nix develop -c pnpm install --frozen-lockfile`: OK.
- `pnpm exec vitest run src/Workspace.test.tsx src/i18n/catalog.test.ts` in `apps/web`: 2 files, 139 tests passed.
- Temporary repro, an untracked copy of `Workspace.test.tsx` plus one test that I deleted afterwards. Child reopen answering 404 leads to the alert "no longer available", the detail panel closed, and the parent title gone from the DOM. The test passed, confirming the bug.
- `git diff --check origin/main...HEAD`: clean. Grepped the diff for absolute home paths, `file://`, private IPs and emails: no hits.
- Not run, per the verification policy: the full suite, nix flake check, smoke, e2e and the test pod. `.review-evidence.md` records quality-check PASS.

VERDICT: CHANGES_REQUESTED
