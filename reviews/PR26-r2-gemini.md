# Review round 2 of PR #26 by Gemini

## 1. Status of Previous Findings and Fix-Round-1 Brief Items

### Fix-Round-1 Brief Items

| Brief Item | Status | Evidence |
| --- | --- | --- |
| 1. Preserve rendered list and focus across background refreshes | **Resolved** | `apps/web/src/TaskList.tsx:70-72,90,427,449` keeps the list mounted whenever `loadedRevision !== undefined && !loadFailed`, exposes refresh state via `aria-busy={refreshing}`, disables mutations via `busy = writing || refreshing`, and removes completed/deleted rows optimistically from `groups` (`TaskList.tsx:259-267,274,352`). Verified in `apps/web/src/Workspace.test.tsx:1592-1640`. |
| 2. Keep paginated Completed view on background refresh | **Resolved** | `apps/web/src/Workspace.tsx:248-258` replaces `key={taskRevision}` with a `revision` prop. `apps/web/src/Completed.tsx:24-25,37,61,91` derives `firstPageRevision = cursor === undefined ? revision : undefined`, refreshing page 1 in the background only while unpaged and keeping loaded pages intact after `Load more`. Verified in `apps/web/src/Workspace.test.tsx:1465-1535`. |
| 3. Do not arm `moveFocus` in smart views | **Resolved** | `apps/web/src/TaskList.tsx:580` guards with `if (!view && moved.listId !== list.id)`. Verified in `apps/web/src/Workspace.test.tsx:1642-1663`. |
| 4. Invalidate smart views/Completed after org reload settles | **Resolved** | `apps/web/src/OrganizationNav.tsx:99-125,144` and `apps/web/src/Workspace.tsx:28,178-180` call `tasksChanged()` after `await reload()` for list edits/deletes and tag deletes (preserving `needsReload === 'tasks'` across retry if `reload()` fails). Verified in `apps/web/src/OrganizationNav.test.tsx:154-160` and `apps/web/src/Workspace.test.tsx:1752-1811`. |
| 5. Clear stale `selected` on refetch and invalidate on smart-view `cannot_undo` | **Resolved (with new regression)** | `apps/web/src/TaskList.tsx:138-153` clears `selected` unless it stays in `tasks` or matches `linkedId`; `TaskList.tsx:284,288-289` skips optimistic `replace(task)` and calls `invalidate()` instead of `replace(result.task)` on `undo` failure when `view` is set. Verified in `apps/web/src/Workspace.test.tsx:1159-1177,1665-1721`. However, the `cannot_undo` error alert is now wiped by the resulting refetch (see New Findings — IMPORTANT 1). |
| 6. Accepted minor fixes (tag 404, profile-scoped sort, clear only error notices, `setLoadFailed(false)` on sort change, `<time dateTime>`, single `role="status"`, fixed origin in check script, import/blank-line nits) | **Mostly resolved (1 regression)** | Tag-view 404 calls `reloadOrganization()` (`TaskList.tsx:161-168`, `Workspace.test.tsx:1813-1834`); sort key uses `profile.id` (`TaskList.tsx:63`, `Workspace.test.tsx:1401-1402,1427,1440-1441`); `setLoadFailed(false)` added on sort change (`TaskList.tsx:381`, `Workspace.test.tsx:1723-1743`); `<time dateTime>` uses `dueAt` or `dueDate + 'T' + dueTime` (`TaskList.tsx:501-508`, `Workspace.test.tsx:1846-1864`); single persistent `role="status"` with plain `<p>` per empty section (`TaskList.tsx:418-426,516`, `Workspace.test.tsx:1433`); fixed `https://app.example.com` origin (`dev/testenv/check-smart-lists.mjs:53`); import order and blank line cleaned (`OrganizationNav.tsx:1-26,385-391`, `TaskList.tsx:1-25`, `Workspace.tsx:1-15`). Clearing any `current?.error` notice in `TaskList.tsx:154` introduces IMPORTANT 1 below. |
| 7. Accepted test subset (`Europe/Madrid` + `en-GB` formatting, SW `deps.changed` positive/negative controls) | **Resolved** | `apps/web/src/Workspace.test.tsx:1488,1502,1836-1864` verifies `instantLabel` and `dueLabel` for pinned, floating, and all-day dates in `Europe/Madrid` / `en-GB`. `apps/web/src/sw/logic.test.ts:60,93-95,103-115` verifies `deps.changed` is called once for `handled`/`already_handled`/`stale` and zero times for `needs_app`, `401`, network/JSON failures, and body clicks. |

### Per-Finding Disposition (Round 1 Reviews)

- **Claude IMPORTANT 1 / Gemini IMPORTANT 1** (background refresh unmounts list and drops focus): **Resolved** (`TaskList.tsx:70-72,90,259-267,274,352,427,449`; `Workspace.test.tsx:1592-1640`).
- **Claude IMPORTANT 2** (Completed remounts and loses pagination on `taskRevision`): **Resolved** (`Workspace.tsx:248-258`; `Completed.tsx:24-25,37,61,91`; `Workspace.test.tsx:1465-1535`).
- **Gemini IMPORTANT 2 / Claude MINOR 2** (Detail move in smart view arms `moveFocus`): **Resolved** (`TaskList.tsx:580`; `Workspace.test.tsx:1642-1663`).
- **Gemini IMPORTANT 3** (sidebar list/tag changes leave views stale or trigger tag 404): **Resolved** (`OrganizationNav.tsx:99-125,144`; `Workspace.tsx:28,178-180`; `OrganizationNav.test.tsx:154-160`; `Workspace.test.tsx:1752-1811`).
- **Gemini IMPORTANT 4** (stale `selected` and `409 cannot_undo` re-insertion in smart views): **Resolved** for selection and row membership (`TaskList.tsx:138-153,284,288-289`; `Workspace.test.tsx:1159-1177,1665-1721`), with a regression on the `cannot_undo` error notice tracked below.
- **Claude MINOR 1** (tag-view 404 reloads organization): **Resolved** (`TaskList.tsx:161-168`; `Workspace.tsx:28,270`; `Workspace.test.tsx:1813-1834`).
- **Claude MINOR 3** (Completed Load more `aria-disabled` / entry-open error notice): **Deferred to issue #17** per fix brief.
- **Claude MINOR 4** (user-scoped sort key): **Resolved** (`TaskList.tsx:63`; `Workspace.test.tsx:1401-1402,1427,1440-1441`).
- **Claude MINOR 5** (successful reload clears prior error notice): **Regressed** — clears load errors (`TaskList.tsx:154`; `Workspace.test.tsx:1723-1743`), but also wipes mutation error alerts triggered alongside `invalidate()` (see IMPORTANT 1 below).
- **Claude MINOR 6 / Gemini MINOR 4** (test gaps): **Accepted subset resolved** (`Workspace.test.tsx:1488,1502,1592-1864`, `sw/logic.test.ts:60,93-115`); remaining items **deferred to issue #17** per fix brief.
- **Claude MINOR 7** (`check-smart-lists.mjs` origin): **Resolved** (`dev/testenv/check-smart-lists.mjs:53`).
- **Claude MINOR 8** (import order and blank line): **Resolved** (`OrganizationNav.tsx`, `TaskList.tsx`, `Workspace.tsx`); optional "Due today" label **deferred** per fix brief.
- **Gemini MINOR 1** (single persistent `role="status"` per view): **Resolved** (`TaskList.tsx:418-426,516`; `Workspace.test.tsx:1433`).
- **Gemini MINOR 2** (`<time dateTime>` for timed/pinned tasks): **Resolved** (`TaskList.tsx:501-508`; `Workspace.test.tsx:1846-1864`).
- **Gemini MINOR 3** (`setLoadFailed(false)` on sort change): **Resolved** (`TaskList.tsx:381`; `Workspace.test.tsx:1723-1743`).

---

## 2. New Findings (Changes Since `73a81c6`)

### BLOCKING

None.

### IMPORTANT

1. **Successful background refetch immediately erases smart-view mutation error alerts (`cannot_undo`, `version_conflict`, `not_found`, `org.missingTarget`)**
   - **Location:** `apps/web/src/TaskList.tsx:154` (interacting with `TaskList.tsx:212-222`, `TaskList.tsx:229-233`, and `TaskList.tsx:288-290`)
   - **Problem:** To clear stale load errors after a retry, line 154 now runs `notify((current) => (current?.error ? undefined : current))` on *every* successful list/view fetch, regardless of whether the error notice came from a failed load or a failed mutation. In smart views (`view` set), four mutation error paths call `invalidate()` alongside reporting an error alert:
     1. `409 cannot_undo` in `undo` (`TaskList.tsx:288-290` → `report(error)` at line 233).
     2. `409 version_conflict` in `run` (`TaskList.tsx:212` → `report(error)` at line 233).
     3. `404 not_found` on a missing target list/tag or child (`TaskList.tsx:212-222`).
     4. `404 not_found` on the task itself (`TaskList.tsx:229-233`).
     Because `invalidate()` triggers a background `sections(view, sort)` fetch, as soon as that refetch resolves line 154 immediately clears the error alert before the user can read it. `Workspace.test.tsx:1683-1721` missed this because it did not assert that the `cannot_undo` alert remains visible after the refetch completes.
   - **Proof:** A targeted Vitest reproduction confirmed both `409 cannot_undo` and `409 version_conflict` in Today fail `expect(screen.getByText(...)).toBeVisible()` immediately after the `invalidate()` refetch settles (both alerts are removed from the DOM).
   - **Concrete fix:** Track load-originated error notices separately from mutation error notices so a successful fetch only clears a load error. For example, in `apps/web/src/TaskList.tsx`, add `const loadError = useRef<Notice>(undefined);`, assign and pass that notice object in the fetch `.catch` block (`TaskList.tsx:172-176`), and in `.then` (`TaskList.tsx:154`) replace the unconditional error clear with:
     ```ts
     notify((current) => (current && current === loadError.current ? undefined : current));
     loadError.current = undefined;
     ```
     Update `apps/web/src/Workspace.test.tsx:1683-1721` to assert `expect(screen.getByText('This completion can no longer be undone.')).toBeVisible()` after the refetch finishes (and add a similar check for `version_conflict` in a smart view).

### MINOR

None.

---

## 3. What I Verified

- Reviewed `.review-evidence.md` (records HEAD `200c04e`, clean `git diff --check` / leakage greps, and Nix `quality` check PASS).
- Reviewed all 7 commits since the round-1 review commit (`73a81c6..HEAD`) and read the full updated source of `apps/web/src/TaskList.tsx`, `apps/web/src/Completed.tsx`, `apps/web/src/OrganizationNav.tsx`, `apps/web/src/Workspace.tsx`, `apps/web/src/Notices.tsx`, `apps/web/src/OrganizationNav.test.tsx`, `apps/web/src/sw/logic.test.ts`, `dev/testenv/check-smart-lists.mjs`, `tasks/P1-T8-smart-lists-ui.REPORT.md`, and the updated/new tests in `apps/web/src/Workspace.test.tsx`.
- Ran targeted commands in the foreground:
  - `git log --stat 73a81c6..HEAD` and `git diff --check 73a81c6..HEAD` → 7 Conventional Commits, whitespace clean.
  - Leakage grep on `git diff 73a81c6..HEAD` for `file://`, private home paths, and RFC 1918/loopback IPs → zero matches.
  - `nix develop -c pnpm --filter @brinketask/web exec vitest run src/Workspace.test.tsx -t "refetches Today after cannot_undo"` → 1 passed (107 skipped).
  - Throwaway Vitest reproduction (deleted immediately via shell `trap`; working tree verified clean with `git status --short`) asserting that the error alerts for `409 cannot_undo` and `409 version_conflict` remain visible in Today after the `invalidate()` refetch settles → **2 failed**, confirming IMPORTANT 1.
- Following the verification policy, I did not run the full test suite, `nix flake check`, testenv pod, `smoke.sh`, or `e2e.sh`.

VERDICT: CHANGES_REQUESTED
