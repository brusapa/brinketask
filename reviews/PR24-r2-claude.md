# Review round 2 of PR #24 by Claude Opus 5.5

## Scope

I reviewed the changes since the round 1 reviews commit (`f65c57c docs: add PR 24 round 1 reviews`) up to `d4a3e0f`. That is 9 commits: `e84dc57`, `bb296bc`, `745f506`, `44315b6`, `a4fc5cf`, `5032a93`, `102d77b`, `113562a` and `d4a3e0f`. I did not re-review unchanged code from round 1.

## Status of previous findings and brief items

| Source | Item | Status | Evidence |
| --- | --- | --- | --- |
| Claude I-1 / brief 1 | "Move to list" sent a PATCH on `change` | **Resolved** | The new `MoveToList` component (`Detail.tsx:24-72`) holds the chosen list in local state, so changing the select only updates the choice. It has an explicit "Move" button (`org.confirmMove`), disabled while `destination === listId` or busy. The test changes the select, asserts `mutations` was called 0 times and no reads happened, then clicks Move and asserts exactly one PATCH `{version:1, listId}`. The Chromium script asserts `writes.length === 3` before clicking Move. |
| Claude m-5 (optgroup) / brief 1 | Lists in folders could not be told apart | **Resolved** | `<optgroup label={folder.name}>`, with lists outside folders first (`Detail.tsx:52-57`). The test checks that the `Projects` group contains `Roadmap`. |
| Gemini m-3 / brief 1 | `moveFocus.current` was set even when the task stayed in the list | **Resolved** | Now guarded by `if (moved.listId !== list.id)` (`TaskList.tsx:424`). New test: "keeps ordinary close focus when a move response leaves the task in this list". |
| Gemini I-1 / brief 2 | Task versions stale after deleting a tag | **Resolved** | `OrganizationNav` calls `tagDeleted()` after a successful tag DELETE. `Workspace` bumps `taskRevision`, and `TaskList` refetches in place (deps include `revision`, and writes are blocked while `refreshing`). The regression test deletes the tag, edits the task, and asserts the PATCH carries `version: 2` with exact reads and mutations. |
| Claude m-3, Gemini I-2 / brief 3 | 404 on move or tag save left the deleted list or tag in the UI | **Resolved** | `run(..., 'organization')` handles the case where the task still exists: it calls `reloadOrganization()` and shows the new `org.missingTarget` message (`TaskList.tsx:151-161`). Tag saves use this path only when `body.tagIds` is present. The tests cover both the move and the tag case, with the exact read sequence `[task, lists, folders, tags]` and one PATCH. |
| Claude m-2, Gemini I-3 / brief 4 | Options menu did not dismiss; reorder lost focus | **Resolved** (one MINOR follow-up below) | The menu now closes on Escape (focus goes back to the summary), on pointer-down outside it (capture listener on `document`) and on blur. `useReorderFocus` restores focus in a `useLayoutEffect` keyed on `org`, using a stable summary `id`. The unit tests cover Escape, pointer-down outside, blur, and Move up/down focus. Real-browser evidence: the Chromium script asserts `options` is focused after "Move up". |
| Gemini I-4 / brief 5 | Create ID reused after `id_conflict`; dialog closed before reload | **Resolved** | `setPending(undefined)` runs on any non-408 4xx. `await reload(...)` now runs before `edit(undefined)`. Parameterised tests cover 409 `id_conflict`, 400 (new ID) and 408 (same ID). The 404/409 tests assert the dialog stays open and disabled until the reload resolves, and that focus then falls back to "Create list". |
| Claude m-4 / brief 6 | Unknown tag IDs dropped on save | **Resolved** | `patch.tagIds = [...tagIds, ...task.tagIds.filter(id => !visible.includes(id))]` (`Detail.tsx:184`). Test: "preserves uncached tag IDs when adding a visible tag". |
| Claude m-1, Gemini m-2 / brief 7 | Reused `priority.p0` string | **Resolved** | New `org.noColor` and `org.noFolder` keys in `en.json`. |
| Claude m-5, Gemini m-1 / brief 7 | Native checkbox for task tags | **Resolved** | shadcn `Checkbox` with a controlled `tagDraft` that resets on each `formKey`. A test checks that the selection survives the move to the mobile sheet. |
| Claude m-5 / brief 7 | Delete confirm button used the default variant | **Resolved** | `variant={editor.deleting ? 'destructive' : 'default'}`. |
| Gemini m-2 / brief 7 | Delete consequence not linked to the dialog | **Resolved** | Delete dialogs use `DialogDescription`, so Radix links it automatically. `aria-describedby={undefined}` is kept only for edit and create dialogs. |
| Gemini m-3 / brief 7 | Inbox not pinned; `localeCompare` in sorting | **Resolved** | `compareText` plus Inbox pinning in the optimistic sort (`OrganizationNav.tsx:183-191`) and in `check-organization.mjs`. Tests: "pins Inbox during optimistic reorder and sorts tied keys by ID", and the Chromium script asserts `lists[1].sortKey === 'Zz'`. |
| Gemini m-2 / brief 7 | Stale `notice` on "Try again" | **Resolved** | `notify('')` runs before the reload. Test: "clears the previous reload failure while retrying". |
| Others (Claude m-6, the remaining parts of Gemini m-1/m-2/m-4) | — | Deferred to issue #17 per the brief | Not counted against this round. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **A tag-delete refresh hides the task list behind "Loading…"** — `apps/web/src/TaskList.tsx:46` and `:317`
   During a tag-delete refresh, `loaded` is computed as `loadedRevision === revision`, so it is false. The `<ul>` of rows is then swapped for the "Loading…" placeholder and the quick-add field becomes read-only. Every tag deletion makes the list flash and resets its scroll position. If the refetch fails, the rows stay replaced by "Try again" while the Detail panel stays open but disabled. This is recoverable, but heavier than needed for an in-place refresh.
   **Fix:** render the rows whenever `loadedRevision !== undefined`, keeping the existing `busy`/`refreshing` write lock. Show the Loading placeholder only on the first load.

2. **Blur dismissal also fires when focus goes nowhere** — `apps/web/src/OrganizationNav.tsx:304-305`
   `onBlur` closes the menu whenever `relatedTarget` is outside it, and that includes `null`. Safari, and Firefox on macOS, do not focus a `<button>` when it is clicked. So if keyboard focus is on the summary or a menu item and the user then clicks another menu item with the mouse, focus moves to nothing (`relatedTarget === null`). The menu closes on mousedown and the click never reaches the item. I could not verify this in a real WebKit browser here, so treat it as a likely edge case rather than a confirmed bug.
   **Fix:** close on blur only when `e.relatedTarget` is non-null and outside the menu (`if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))`). The capture `pointerdown` listener already handles clicks outside the menu.

## Verification

- I read `git diff f65c57c..HEAD` for every changed source, test, script and locale file, plus the new "Fix round 1" report section, and checked each item against the round 1 reviews and the fix brief.
- `nix develop -c pnpm --filter @brinketask/web exec vitest run src/OrganizationNav.test.tsx src/Workspace.test.tsx` → 2 files, 111 tests passed.
- `git diff --check f65c57c..HEAD` → clean. A grep of the delta found no `file://` links, home-directory paths or private IPs.
- I checked that `linked`, now a dependency of the `TaskList` effect, is `useState` in `Workspace`. It is stable, so the effect does not loop.
- I checked that the reorder focus restore runs after the commit that moves the DOM node (the layout effect is keyed on the `org` passed to `changed`). I also checked that a 401 during the organization reload falls through to `report()`, which then calls `onExpired`.
- As the verification policy requires, I did not run the full suite, the nix checks, the test pod, the smoke or E2E suites, or the Chromium script. Per `.review-evidence.md`, the orchestrator and the implementer report that lint, typecheck, the web tests (165/165) and the Nix quality check all pass.

VERDICT: APPROVE
