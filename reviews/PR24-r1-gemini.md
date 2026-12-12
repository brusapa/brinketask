# Review of PR #24 by Gemini 4 Neon

## Summary

PR #24 (`p1/organization-ui`) implements the P1-T6 organization UI cleanly within the web client without altering server or core packages: a typed organization API client (`apps/web/src/api/org.ts`) reusing `@brinketask/core` schemas, sidebar hierarchy with Inbox/folders/unfiled lists/tags (`apps/web/src/OrganizationNav.tsx`), versioned create/edit/delete dialogs with consequence copy and Inbox immutability, task move and tag editing in `apps/web/src/Detail.tsx` and `apps/web/src/TaskList.tsx`, native drag-and-drop plus Move up/down fractional reordering, English ICU catalog entries (`apps/web/src/i18n/locales/en.json`), unit tests, a Playwright verification script, and synthetic captures.

The core happy paths, schema reuse, Inbox protection, fractional key generation, and diff size budget are solid. However, there are four important correctness and accessibility defects around cross-component state sync (stale task versions after tag deletion, stale organization lists/tags after `404` task mutations), keyboard/focus handling in the `<details>` action menu and dialog recovery, and retry-ID handling on `409 id_conflict` that should be fixed before merge.

---

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Deleting a tag in the sidebar leaves loaded tasks with stale `version`, causing spurious `409 version_conflict` errors**
   - **Location:** `apps/web/src/Workspace.tsx:149-164`, `apps/web/src/Workspace.tsx:216-225`, `apps/web/src/OrganizationNav.tsx:65-77`, `apps/web/src/OrganizationNav.tsx:103`
   - **Details:** On the server (`apps/server/src/org/service.ts:799-804`, `docs/api.md:53`), `DELETE /api/v1/tags/:id` removes `task_tags` links and increments `tasks.version` on every affected non-deleted task and subtask. When a user deletes a tag from `OrganizationNav`, `Workspace` updates `org` (`setOrg`), but `<TaskList key={active.id} ...>` does not reload the active list's tasks. Every loaded task that carried the deleted tag keeps its stale `version` and `tagIds`, so the user's next edit, move, completion, or deletion in the same tab immediately fails with `409 version_conflict`.
   - **Fix:** Notify `Workspace` when a tag is deleted (e.g., pass an `onTasksStale` callback or a `taskRevision` counter incremented on tag deletion to `TaskList`) so `TaskList` refetches `api.tasks(list.id)` in place without losing the current view. Add a regression test in `apps/web/src/Workspace.test.tsx`.

2. **`404 not_found` on task move or tag save refreshes the task but leaves deleted lists/tags stale in the UI**
   - **Location:** `apps/web/src/TaskList.tsx:121-135`, `apps/web/src/TaskList.tsx:387-419`, `apps/web/src/Workspace.tsx:216-225`
   - **Details:** When moving a task to a list deleted in another tab, or saving a task with a tag deleted in another tab, `PATCH /api/v1/tasks/:id` returns `404 not_found`. `TaskList.run()` (with `refreshMissing = true`) calls `api.get(id)`, which succeeds because the task still exists, and announces `"This item is no longer available."`—but it never reloads `org`. The deleted list stays in the sidebar and "Move to list" select, and the deleted tag stays in the sidebar and tag checkboxes until a full page reload, causing repeated `404` failures if selected again.
   - **Fix:** Pass a `refreshOrganization` callback from `Workspace` to `TaskList` and invoke it whenever `refreshMissing && e.kind === 'not_found'` and `api.get(id)` succeeds (confirming the missing resource is a referenced list or tag rather than the task itself). Verify this recovery in `apps/web/src/Workspace.test.tsx`.

3. **Floating `<details>` options menu lacks `Escape`/outside-click/blur dismissal, and keyboard "Move up"/"Move down" drops focus on DOM reorder**
   - **Location:** `apps/web/src/OrganizationNav.tsx:253-294`
   - **Details:** Two SPEC §5.8 / WCAG 2.2 AA accessibility issues in the item action menu:
     1. `<details className="relative" name="organization-options">` renders an `absolute right-0 z-10` floating menu over subsequent sidebar items with no `Escape` key handler and no outside-click or `focusout` dismissal. Pressing `Escape`, clicking elsewhere on the page, or tabbing past the menu leaves the floating popover stuck open obscuring neighboring sidebar rows.
     2. In the "Move up" / "Move down" `onClick` handler (`OrganizationNav.tsx:282-287`), `menu.querySelector('summary')?.focus()` executes *before* `reorder()` synchronously updates `org` via `changed(...)`. When React moves the focused row's `<div>` via `parentNode.insertBefore`, browsers apply the HTML focus-fixup rule and reset `document.activeElement` to `document.body`, breaking consecutive keyboard-only reordering.
   - **Fix:** Dismiss the open `<details>` on `Escape` (returning focus to its `<summary>`), outside pointer-down, and `onBlur` when `!e.currentTarget.contains(e.relatedTarget)` (or use a Radix `DropdownMenu` primitive). For keyboard reorder, store the moved item's ID in a ref and restore focus to its `<summary>` in a `useLayoutEffect` *after* the reordered list commits. Add unit tests for `Escape` dismissal and post-reorder focus retention.

4. **`409 id_conflict` leaves `pending` create ID poisoned across retries, and `404` edit/delete closes the dialog before reload**
   - **Location:** `apps/web/src/OrganizationNav.tsx:58`, `apps/web/src/OrganizationNav.tsx:78-99`, `apps/web/src/OrganizationNav.tsx:120-129`
   - **Details:**
     1. If a create retry receives `409 id_conflict` (for example, the initial request timed out after committing and the row was deleted elsewhere before retry), `mutate()` displays `errors.failed` inline without clearing `pending`. Because `pending.fingerprint === fingerprint` remains true, every subsequent submit resends the same burned UUIDv7 and fails with `409 id_conflict` indefinitely until the dialog is closed or the draft changes (contrast `apps/web/src/TaskList.tsx:155`, which clears `pendingCreate` on non-408 4xx responses).
     2. In the `version_conflict`/`not_found` catch branch (`OrganizationNav.tsx:91-93`), `edit(undefined)` runs *before* `await reload(...)` (reversed compared to lines 85-86). On `404 not_found` for an edited or deleted item, `DialogContent` unmounts while the stale row is still in the DOM, so `onCloseAutoFocus` focuses `editor.trigger` (`isConnected === true`); when `reload()` resolves and unmounts that row, focus is stranded on `document.body` instead of falling back to `#add-${editor.kind}`.
   - **Fix:** Clear `setPending(undefined)` in `mutate()` on `409 id_conflict` (or any non-408 4xx error), and `await reload(...)` *before* calling `edit(undefined)` in the `version_conflict`/`not_found` branch. Add unit tests covering both paths in `apps/web/src/OrganizationNav.test.tsx`.

### MINOR

1. **Detail tags use raw `<input type="checkbox">` instead of shadcn `<Checkbox />`, and labels outside `<form>` lack spacing**
   - **Location:** `apps/web/src/Detail.tsx:158-168`, `apps/web/src/Detail.tsx:177-193`, `apps/web/src/OrganizationNav.tsx:374-419`
   - **Details:** `Detail.tsx` imports `@/components/ui/checkbox` and uses it for subtasks and checklist items, but renders raw `<input type="checkbox">` for tags, causing visual and focus-ring inconsistency (visible in `design/shots/impl/organization-desktop-light.png` and `organization-desktop-dark.png`). Additionally, `Move to list` (`Detail.tsx:178`, `<label className="mt-4 block">`) sits outside `<form>` and dialog `<label>`s (`OrganizationNav.tsx:374-419`) sit inside a body-portaled dialog, so `.detail form label` (`grid gap-1.5 text-sm font-medium text-muted-foreground`) does not apply; in the screenshots, `"Move to list"` touches the `<NativeSelect>` border directly. Also `aria-label` on `NativeSelect` duplicates the enclosing `<label>` text in `Detail.tsx:181` and `OrganizationNav.tsx:387,407`.
   - **Fix:** Use shadcn `<Checkbox />` for task tags (retaining `min-h-6` target size), apply `grid gap-1.5 text-sm font-medium text-muted-foreground` to the `Move to list` and dialog labels, and drop redundant `aria-label` attributes where `<label>` wraps the select.

2. **i18n key reuse (`priority.p0`) and live-region announcement gaps in `OrganizationNav`**
   - **Location:** `apps/web/src/OrganizationNav.tsx:324-336`, `apps/web/src/OrganizationNav.tsx:345`, `apps/web/src/OrganizationNav.tsx:391`, `apps/web/src/OrganizationNav.tsx:411`
   - **Details:**
     - Reusing `t('priority.p0')` ("None") for empty color and empty folder options breaks grammatical gender agreement in future translations (unlike `schedule.none`, which has its own key).
     - `<p role="status">{notice}</p>` leaves `"Changes saved"` permanently displayed in the sidebar (visible in all three screenshots), announces error states via polite `role="status"` rather than `role="alert"`, and the "Try again" button (`line 329-332`) calls `reload('')` without clearing `notice` first—so a second consecutive reload failure does not change the live region text and is not re-announced to assistive technologies.
     - Delete confirmation dialogs set `aria-describedby={undefined}` instead of linking the consequence `<p>` via `aria-describedby`, so screen readers do not automatically read the destructive consequence on dialog open.
   - **Fix:** Add dedicated `org.noColor` / `org.noFolder` keys in `apps/web/src/i18n/locales/en.json`; separate status vs. alert announcements (or reuse `Notices`), clear `notice` before retry, auto-dismiss/style confirmation text, and link delete consequence copy via `aria-describedby`.

3. **Optimistic reorder sort order vs. Inbox, `localeCompare` in `check-organization.mjs`, and unguarded `moveFocus.current`**
   - **Location:** `apps/web/src/OrganizationNav.tsx:146-156`, `dev/testenv/check-organization.mjs:90`, `apps/web/src/TaskList.tsx:391-394`
   - **Details:**
     - `replace(org.lists)` in `OrganizationNav.tsx:146-156` sorts `org.lists` purely by `sortKey` without pinning `kind === 'inbox'` first, so moving a list above `'a0'` (producing `'Zz'`) briefly puts it before Inbox in `Detail`'s "Move to list" dropdown until `reload()` returns, and uses `a.id.localeCompare(b.id)` instead of byte-wise (`COLLATE "C"`) ordering.
     - `dev/testenv/check-organization.mjs:90` sorts mock `lists` with `a.sortKey.localeCompare(b.sortKey)`, which orders `'Zz'` after `'a0'` under standard locales rather than matching PostgreSQL `COLLATE "C"` ordering.
     - `TaskList.tsx:393` assigns `moveFocus.current` unconditionally before `replace(moved)`; if `moved.listId === list.id` (no-op/race), `active` stays open and `moveFocus.current` lingers until a later unrelated close of `Detail`.
   - **Fix:** Pin `kind === 'inbox'` first and use ASCII `<`/`>` comparison in both `replace()` and `check-organization.mjs`; guard `moveFocus.current` with `if (moved.listId !== list.id)`.

4. **Test coverage gaps and generic alert assertion**
   - **Location:** `apps/web/src/Workspace.test.tsx:1173`, `apps/web/src/OrganizationNav.test.tsx`
   - **Details:**
     - `Workspace.test.tsx:1173` asserts `await screen.findByRole('alert')` for both `404` and `409` move failures without verifying the specific error text (`This item is no longer available.` vs. `This task changed...`), contrary to `docs/CONVENTIONS.md` §11.
     - Neither `Workspace.test.tsx` nor `OrganizationNav.test.tsx` exercises: moving a task when a following row exists so focus lands on `'task-' + next.id` (only the last-task heading fallback is covered), hiding "Move to list" for subtasks, `OrganizationNav` reload failure + Retry button recovery (commit `2a42782`), deleting an active list falling back to Inbox, or delete-trigger focus falling back to `#add-${kind}`.
   - **Fix:** Assert the exact alert text for move `404` and `409` in `Workspace.test.tsx`, and add focused tests for next-row move focus, subtask move hiding, reload-failure retry, active-list deletion fallback, and post-delete focus return.

---

## Verification

- Reviewed `.review-evidence.md` (clean diff checks, `nix build .#checks.x86_64-linux.quality` PASS).
- Reviewed full `git diff origin/main...HEAD`, all modified/added source and test files, `dev/testenv/check-organization.mjs`, `tasks/P1-T6-organization-ui.REPORT.md`, server organization behavior (`apps/server/src/org/routes.ts`, `apps/server/src/org/service.ts`, `apps/server/src/tasks/routes.ts`), and the three synthetic screenshots under `design/shots/impl/`.
- `git diff --check origin/main...HEAD` — exited 0 (no whitespace errors).
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/OrganizationNav.test.tsx` — exited 0 (`1 passed`, `6 passed`).
- `nix develop -c pnpm --filter @brinketask/web test -- OrganizationNav.test.tsx` — exited 0 (`8 passed`, `150 passed`; note pnpm forwarded `--` to `vitest run` without filtering).
- `git status -s` — clean tracked working tree (only untracked `.review-evidence.md`).

VERDICT: CHANGES_REQUESTED
