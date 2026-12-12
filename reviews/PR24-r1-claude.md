# Review of PR #24 by Claude Opus 5.5

## Summary

This PR adds the organization UI. The sidebar shows Inbox, then collapsible folders, then lists without a folder, then tags. Folders, lists and tags each get create, edit and delete dialogs. The task detail gains a "Move to list" control and tag checkboxes. Lists and folders can be reordered with "Move up"/"Move down" items in an options menu and with native drag and drop. A new `api/org.ts` client reuses the core schemas and DTO types.

The implementation is compact and stays inside the web client. It follows the brief closely:
- **Create retries:** the client-generated UUIDv7 is reused while the draft body is unchanged.
- **Versions:** PATCH and DELETE send `version`. A `409 version_conflict` or a `404` reloads all three collections and shows a notice. If that reload fails, a "Try again" button appears.
- **Tag name conflicts:** `tag_name_conflict` shows an inline field error with `aria-invalid`.
- **Inbox:** it has no options menu, is not draggable and is never among the reorder siblings, so `inbox_immutable` cannot be triggered from the UI.
- **Reorder:** it computes `generateKeyBetween` from the neighbours with the moved row left out, updates the order optimistically and rolls back on error.
- **Tags in the task detail:** `tagIds` is sent only when the selection changed.
- **Focus:** dialogs use the shadcn/Radix `Dialog`, and `onCloseAutoFocus` returns focus to the trigger. If the trigger is gone, focus goes to the matching create button. After a move, focus goes to the next row or the list heading, which now has `tabIndex=-1`.

There is one IMPORTANT accessibility problem: the "Move to list" control saves on every `change` event. A few MINOR issues follow.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **"Move to list" saves on every `change` event (WCAG 3.2.2 On Input; SPEC §5.8 keyboard use)** — `apps/web/src/Detail.tsx:184`
   `onChange={(e) => move(e.target.value)}` sends a PATCH as soon as the select value changes. In Chromium and Firefox on Windows and Linux, pressing the arrow keys on a closed native `<select>` changes its value and fires `change` on each key press. A keyboard user who arrows through the options to find a destination therefore moves the task to the first list they pass. The task then leaves the current list and the detail panel closes. Any unsaved edits in the detail form (title, description, priority, tags, schedule) are also discarded without warning, because the move does not go through the form.
   **Fix:** keep the select only as a chooser and add an explicit "Move" button that calls `move(selectedId)`. Disable the button while the chosen value equals `task.listId`. Alternatively, use a menu of buttons, one per list. Add a test showing that changing the select alone sends no request. Consider either blocking the move while the form has unsaved changes or asking the user to save first.

### MINOR

1. **"None" options reuse a priority string** — `apps/web/src/OrganizationNav.tsx:391` and `:411`
   The "no color" and "no folder" options use `t('priority.p0')`. They show "None" today, but they will be translated wrongly once the priority wording changes or a locale needs a different word. **Fix:** add `org.noColor` and `org.noFolder` keys to `en.json`.

2. **The hand-built `<details>` options menu does not behave like a menu** — `apps/web/src/OrganizationNav.tsx:254-293`
   Escape and clicking outside do not close it, and it has no arrow-key navigation. The `name="organization-options"` attribute only stops two menus being open at once. Choosing "Edit" or "Delete" does return focus correctly. Avoiding a new dependency is reasonable, since only the dialog and checkbox Radix packages are installed. **Fix:** close the menu on Escape (move focus back to the `summary`) and on `focusout` outside the menu. Alternatively, add the shadcn `DropdownMenu` and update the `pnpmDeps` hash in `nix/package.nix`.

3. **Stale sidebar data after a task-level 404** — `apps/web/src/TaskList.tsx:121-131` together with `Detail.tsx:126-133`
   A destination list or tag may have been deleted elsewhere. Moving the task to that list, or saving with that tag, returns 404. The task is then re-fetched and the user sees "This item is no longer available." That message is misleading because the task still exists. The deleted list or tag also stays in the sidebar, the move select and the tag checkboxes, so the user can repeat the same failing action. **Fix:** on a `not_found` from these two paths, also reload the organization data (pass a `reload` callback down from `Workspace`) and show a message such as "That list or tag no longer exists."

4. **Unknown tags are dropped on save** — `apps/web/src/Detail.tsx:130`
   `visible` keeps only the tag IDs present in the cached `tags`. If a tag was created elsewhere and assigned to the task, toggling any other tag sends a `tagIds` array without it, which removes it from the task. **Fix:** keep the tag IDs the client does not know about: `patch.tagIds = [...tagIds, ...task.tagIds.filter(id => !tags.some(t => t.id === id))]`.

5. **Primitives and visual cues**
   - The tag checkboxes in `apps/web/src/Detail.tsx:160` are native `<input type="checkbox">`, even though the shadcn `Checkbox` in `components/ui/checkbox.tsx` is already used elsewhere.
   - The confirm button in the delete dialog (`OrganizationNav.tsx:436`) uses the default variant. It should use `variant="destructive"`.
   - The "Move to list" options (`Detail.tsx:186`) are a flat list. Lists with the same name in different folders cannot be told apart. Group them with `<optgroup label={folder.name}>`.

6. **Gaps in test coverage**
   - Drag and drop has no unit test; only the Chromium script exercises it.
   - The "focus lands on the next row" branch of a move is not asserted; only the list-heading case is.
   - The reorder tests use only "Move up". Add one "Move down" case and one test where the reload after a successful write fails, which leaves `needsReload` set.

## Acceptance criteria check

| # | Criterion | Status |
| --- | --- | --- |
| 1 | API client: core schemas, UUIDv7 create IDs, `version` on writes, conflict and tag-name handling, Inbox protection | Met (`api/org.ts`, `OrganizationNav.tsx:78-130`) |
| 2 | Sidebar order, `aria-current`, color dot shown next to a visible name, tags shown, no tag view yet | Met |
| 3 | Dialogs with focus trap, Escape and focus return; delete consequences stated; names trimmed to 1-100 characters via `orgNameSchema` | Met |
| 4 | Move to list, Inbox included, focus to next row or heading, 404/409 shown as a notice | Functionally met, but see IMPORTANT 1 |
| 5 | Tags via `tagIds`, sent only when changed | Met (see MINOR 4) |
| 6 | Move up/down plus drag and drop, `generateKeyBetween`, optimistic update with rollback, Inbox not movable | Met (native drag and drop, no new dependency) |
| 7 | i18n in `en.json`, labelled controls, live regions, 24 px targets, light/dark, mobile drawer | Mostly met (see MINOR 1 and 2) |
| 8 | Tests: exact request bodies and counts, conflicts, Inbox, a single PATCH from keyboard reorder with a key strictly between neighbours, dialog focus | Met (see MINOR 6) |
| 9 | Chromium check script and screenshots | Present. The script uses only synthetic data and mocked routes; I did not re-run it, per the verification policy |
| 10 | Report, including a self-review section | Present |

## What I verified

- I read the whole `git diff origin/main...HEAD`, the brief, the report, and the relevant `docs/api.md` sections on Folders, Lists, Tags and Tasks PATCH, and checked the client's request bodies and error mapping against them.
  - `tag_name_conflict` reaches the UI correctly through `ApiError.code`, even though its `kind` is `failed`.
  - Folder PATCH sends only `name`, `sortKey` and `version`.
- `nix develop -c pnpm install --frozen-lockfile --offline` succeeded.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/OrganizationNav.test.tsx src/Workspace.test.tsx` → 2 files, 96 tests passed.
- I ran a temporary, untracked focus test for "Move up"/"Move down" in jsdom; the file was deleted afterwards. Focus stayed on the menu trigger in both cases. jsdom does not fully model how focus is lost when a node moves in the DOM, so this is not conclusive and I did not raise it as a finding.
- `git diff --check origin/main...HEAD` was clean, and the diff contains no `file://` links, home-directory paths or private IP addresses. The Chromium script reads the loopback address only to build a fully mocked origin.
- On mobile, the `Detail` sheet suppresses Radix's close autofocus (`Detail.tsx:260`), so moving focus to the next row or heading after a move is not overridden.
- I did not run the full suite, the nix checks, the test pod, the smoke test, the E2E suite or the Chromium script. Per `.review-evidence.md`, the orchestrator reports that the `quality` check passes.

VERDICT: CHANGES_REQUESTED
