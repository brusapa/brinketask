# Review round 2 of PR #26 by Claude Opus 5.5

## Scope

I reviewed the delta `73a81c6..200c04e`: five fix commits, plus tests and the report update. Previous findings are judged against `reviews/PR26-r1-claude.md`, `reviews/PR26-r1-gemini.md` and the round-1 fix brief. Unchanged code from round 1 was not re-reviewed.

## Status of previous findings and brief items

| Item | Status | Evidence |
| --- | --- | --- |
| Brief 1: background refresh unmounts the list and drops focus (Claude I-1 = Gemini I-1) | **Resolved** | `TaskList.tsx:427` now renders the list whenever `loadedRevision !== undefined && !loadFailed`. `aria-busy={refreshing}` is on each `<ul>` (`:449`). Completed rows are removed from `groups` straight away (`removeFromGroups`, `:259-267`, `:274`). Tests `keeps focus on the neighbour while Today refreshes after completion` (also asserts `aria-busy` true→false) and `keeps a focused list checkbox on a visibility refresh`. |
| Brief 2: Completed remounts on every revision (Claude I-2) | **Resolved** | `Workspace.tsx:249` passes `revision` instead of `key`. In `Completed.tsx:24`, `firstPageRevision` is `undefined` once a cursor exists, so revision changes don't refetch after paging. Page-1 refreshes happen in the background, keeping items and focus. Test `refreshes only unpaged completion history and restarts after invalid_cursor` covers focus kept, in-place update, older entry kept after Load more, and the `invalid_cursor` restart. |
| Brief 3: Detail move arms `moveFocus` in a smart view (Gemini I-2 = Claude m-2) | **Resolved** | `TaskList.tsx:580` has the `!view &&` guard. Test `returns focus to the moved task when closing details in Today`. |
| Brief 4: sidebar list/tag mutations must invalidate tasks after the org reload (Gemini I-3) | **Resolved** | `OrganizationNav.tsx:99-112`: `refresh()` awaits `reload()` and only then calls `tasksChanged()`. The flag covers list edit/delete and tag delete (`:121-124`). A failed reload keeps a `'tasks'` pending state, so Retry still invalidates. Tests `reloads Today after deleting a list from the sidebar` and `switches away from a deleted tag without reading its tasks again`. |
| Brief 5: stale `selected`; undo 409 re-inserts the task (Gemini I-4) | **Resolved** | `TaskList.tsx:153` clears `selected` unless it is still in the rows or is the linked task (`linkedId` is recomputed after the re-fetch). The undo catch calls `invalidate()` in views (`:288-289`), and the optimistic re-insert is skipped in views (`:284`). Tests `clears selection when the task leaves Today and later returns` and `refetches Today after cannot_undo …`. |
| Brief 6 / Claude m-1: tag-view 404 recovery | **Resolved** | `TaskList.tsx:161-168` calls `reloadOrganization()` on tag `not_found`. Test `reloads organization and falls back to Inbox when a tag view returns not_found`. |
| Claude m-4: per-user sort key | **Resolved** | `TaskList.tsx:63`. Tests check both the profile-scoped key and isolation from another profile's key (`Workspace.test.tsx:1401`, `:1441`). |
| Claude m-5: successful reload clears error notices | **Resolved, but it causes a regression** | `TaskList.tsx:154`. See IMPORTANT 1 below. |
| Gemini m-3: `setLoadFailed(false)` in the sort `onChange` | **Resolved** | `TaskList.tsx:381`. Test `shows loading during a sort retry …`. |
| Gemini m-2: `<time dateTime>` | **Resolved** | `TaskList.tsx:501-506`. The Madrid/en-GB test asserts `datetime` for pinned, floating and all-day tasks. |
| Gemini m-1: one live region per view | **Resolved** | There is a single `role="status"` per view (`:418-426`, `sr-only` once a view has loaded). Per-section "Nothing planned" is now a plain `<p>` (`:516`). |
| Claude m-7: placeholder origin in the browser check | **Resolved** | `check-smart-lists.mjs` now uses `https://app.example.com`, and the `networkInterfaces` import is gone. |
| Claude m-8: import order and stray blank lines | **Resolved** | `TaskList.tsx`, `Workspace.tsx` and `OrganizationNav.tsx` imports are reordered, and the blank lines are removed. |
| Brief 7: Madrid/en-GB formatting test; SW `deps.changed` tests | **Resolved** | `madridProfile()` is used for `dueLabel` (Today) and `instantLabel` (Completed). `sw/logic.test.ts` checks `changed` was called once for handled/already_handled/stale and zero times otherwise, and zero times for a body click (opened or failed). |
| Other round-1 items (Claude m-3 and m-6 beyond the brief subset; Gemini m-4 remainder) | Deferred to issue #17 by the brief | Not re-raised. |

## New findings

### BLOCKING

None.

### IMPORTANT

1. **A successful refetch now wipes the error notices of failed actions in smart views, so the user never sees them.**
   - **Where:** `apps/web/src/TaskList.tsx:154` (`notify((current) => (current?.error ? undefined : current))`), together with `run()` at `:212`/`:229`, and the undo catch at `:288`.
   - **Cause:** In a smart view, several failure paths call `invalidate()` and then `report(error)`:
     - `not_found` on a mutation;
     - `version_conflict` and missing-target refreshes;
     - undo `409 cannot_undo` (brief item 5 adds `invalidate()` there).
     
     The refetch resolves a moment later and its success handler clears any notice with `error: true`. The same thing happens to any action-error notice in any view on the next `visibilitychange` or SW message.
   - **Effect:** The user clicks Undo and the row stays gone. The "This completion can no longer be undone." alert disappears within milliseconds, probably before a screen reader announces it. The same happens to "This item is no longer available.", the conflict text and `org.missingTarget`. The new `cannot_undo` test doesn't catch this because it never asserts the notice.
   - **Proof:** I made a throwaway copy of `Workspace.test.tsx` (deleted afterwards). In `refetches Today after cannot_undo …` I added `expect(screen.getByText('This completion can no longer be undone.')).toBeInTheDocument()` after the refetch. It **fails**: the element is not found.
   - **Fix:**
     - Clear only the notice that the failed *load* produced. For example, tag it: `notify({ …, error: true, load: true })` in the load `.catch`, then `notify((n) => (n?.load ? undefined : n))` on success. Alternatively, keep a `loadError` ref.
     - Extend the `cannot_undo` test, and add a smart-view `not_found` mutation test, both asserting that the error text is still shown after the refetch settles.

### MINOR

1. **A list deleted elsewhere doesn't refresh the active smart view.**
   - **Where:** `apps/web/src/OrganizationNav.tsx:133`.
   - **Effect:** If a list delete (or edit) fails with `not_found` or `version_conflict`, the path calls `refresh(msg)` without `affectsTasks`. When the list was already deleted in another tab, its tasks can stay in Today/Completed until the next tab switch.
   - **Fix:** Pass the same `affectsTasks` expression on this path.
2. **Double fetch when deleting the active tag.**
   - **Where:** `apps/web/src/OrganizationNav.tsx:103`.
   - **Effect:** After deleting the active tag, `Workspace` remounts `TaskList` for Inbox, which loads at revision N. Then `tasksChanged()` bumps the revision, so Inbox is fetched twice and the first request is discarded. This is harmless, but it is an extra request.
   - **Fix (optional):** Skip `tasksChanged()` when the reload already caused a view switch, or accept the extra request.
3. **A background refresh error on Completed page 1 replaces "Load more" with an alert.**
   - **Where:** `apps/web/src/Completed.tsx:53`, `:114`.
   - **Effect:** The alert's Retry button resets the loaded items. That's acceptable before paging (only page 1 is loaded then), but the message gives no hint that it came from a background refresh.
   - **Fix (optional):** Show background-refresh failures as a non-destructive notice.

## What I verified

- Read `git diff 73a81c6..HEAD` in full for `Completed.tsx`, `TaskList.tsx`, `OrganizationNav.tsx`, `Workspace.tsx`, `check-smart-lists.mjs`, and the new or changed tests in `Workspace.test.tsx`, `OrganizationNav.test.tsx` and `sw/logic.test.ts`. I also read the surrounding unchanged `TaskList.tsx` (`run`, `replace`, focus effects) and `Workspace.tsx` (view keying, refresh listeners) to judge how they interact.
- Checked `docs/api.md`: deleting a folder only ungroups its lists, so not invalidating tasks on folder changes is correct.
- Throwaway repro (above) using `nix develop -c pnpm exec vitest run` on an untracked copy of the test file, which I then removed. It confirms IMPORTANT 1.
- `git diff --check 73a81c6..HEAD`: clean. A grep of the delta for `file://`, `/home/` and private IPs found nothing. The working tree is unchanged apart from the pre-existing untracked evidence file.
- Following the verification policy, I did not run the full suite, smoke, e2e or `nix flake check`. `.review-evidence.md` reports the Nix `quality` check as PASS for head `200c04e`.

VERDICT: CHANGES_REQUESTED
