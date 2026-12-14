# Review of PR #29 by Claude Opus 5.5

## Summary

The PR adds a typed, abortable search client, a search dialog that opens from the sidebar button or the `/` key, and a results view. The results view reuses `TaskList`'s completion, undo, prompt and `Detail` code. Most of the work is good:

- Requests are debounced, trimmed and aborted.
- Stale responses can't overwrite newer ones, because `Results` is keyed by the query and aborted on unmount.
- `invalid_cursor` recovery works, and the 200-character limit is enforced on the client with the core constant.
- All strings are in `en.json`.
- Moving `Detail` to `useId` form IDs is the right fix for two editors being mounted at once.
- The diff is about 406 non-test lines, within the brief's budget.

Two issues hurt the brief's keyboard and focus goals:

1. `/` never works on keyboard layouts that need Shift to type `/` (Spanish, German, French and others).
2. Any task-revision bump throws away the result list and the keyboard focus. That includes coming back to the tab, a notification action, or any mutation.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **`/` shortcut is unusable on layouts where `/` needs Shift** (`apps/web/src/Workspace.tsx:84`, and the test at `apps/web/src/Workspace.test.tsx:1824`).
   - **Problem:** the handler returns early when `event.shiftKey` is set. On Spanish and German QWERTZ `/` is Shift+7, and on French AZERTY it is Shift+`:`. Users of those layouts can never trigger SPEC-MVP §5.7 "`/` search", even though `event.key` is already `'/'`. The brief's "with modifier keys" guard is about Ctrl, Alt and Meta chords, not the Shift needed to type the character. The new test hard-codes the wrong behaviour.
   - **Fix:** remove `event.shiftKey` from the guard. Keep `altKey`, `ctrlKey` and `metaKey`, which also covers AltGr as Ctrl+Alt on Windows. Change the test to expect `{ key: '/', shiftKey: true }` to open search.

2. **Any revision bump wipes the results and drops focus to `<body>`** (`apps/web/src/Search.tsx:45`, `apps/web/src/Workspace.tsx:43-48`).
   - **Problem:** `Results` is keyed by `JSON.stringify([q, props.revision])`. `taskRevision` goes up on every `visibilitychange` to visible, on every service-worker `notification-action`, and after every mutation. Each bump remounts `Results` with `page` undefined and waits the full 250 ms debounce again. All pages loaded with "Load more" are lost, and if a result had focus it is removed from the DOM.
   - **Confirmed with a scratch test** (since deleted): after typing a query and focusing the first result, re-rendering `Search` with `revision` 0 → 1 left 0 list items, with `document.activeElement === document.body`.
   - **Impact:** a keyboard or screen-reader user who switches tabs and comes back loses both their place and their results. This goes against the brief's focus-management and "mutations refresh the result list" requirements.
   - **Fix:** key `Results` by `q` only. Treat `revision` as a refetch trigger inside the effect, with no debounce. Keep the current `page` visible (with `aria-busy`) until the new response replaces it, and refetch the pages already loaded, or at least keep focus on the same `search-task-<id>` when it is still in the new results. Add a test that a revision bump keeps the focused row.

### MINOR

3. **Live-region nodes are recreated on every keystroke** (`apps/web/src/Search.tsx:41`, `:96`).
   - **Problem:** the `role="status"` paragraph sits inside the keyed `Results` and inside a hint/results ternary. Each query change inserts a new live region that already contains "Loading…". Many screen readers don't announce content that is present when the region is inserted. Later updates in the same node (empty, error) are announced.
   - **Fix:** render one persistent `<p role="status">` in `Search` and pass the message into it, so the hint, loading, empty, error and reset messages all change text in a single region.

4. **`/` opens search on top of other modal dialogs** (`apps/web/src/Workspace.tsx:76-97`).
   - **Problem:** with the mobile `Detail` sheet, the subtask-completion prompt or an organization dialog open, and focus on a button inside it, `/` stacks the search dialog on top. From there a second `Detail` can be opened.
   - **Fix:** return early when another dialog is open. For example, skip when `!search && document.querySelector('[role="dialog"][data-state="open"]')`, which matches the menu-Escape guard pattern already used in `Workspace`.

5. **Server validation errors are shown as a retryable generic failure** (`apps/web/src/Search.tsx:71-84`).
   - **Problem:** a pasted NUL character gives a `400 invalid_query`, which shows "The request failed" with a Retry button that can never succeed.
   - **Fix:** map `invalid_query` and `query_too_long` to a non-retryable validation message. Optionally strip `\0` on the client before sending.

6. **Escape closes the whole search dialog while a `Detail` panel is open, unless focus is inside the panel** (`apps/web/src/Workspace.tsx:298-301`).
   - **Problem:** if focus is on a result row with a desktop `Detail` panel open, Escape closes the dialog rather than closing the panel first. SPEC §5.7 says "`Esc` close panel".
   - **Fix:** consider calling `event.preventDefault()` and closing the panel when a `.detail` is open in the dialog.

## Acceptance criteria check

| # | Criterion | Status |
| --- | --- | --- |
| 1 | API client: typed, parses `searchResponseSchema`, keeps `ApiError.code` | ✅ (`apps/web/src/api/search.ts`) |
| 2 | Search entry: sidebar button, `/` guarded against inputs, textareas, contenteditable and modifiers, Esc closes and restores focus | ⚠️ Works, but Shift layouts fail (#1). `aria-keyshortcuts="/"` documents the shortcut; there is no existing shortcuts help to extend. |
| 3 | Results: 250 ms debounce, abort, trim, blank ignored, 200-character limit, row fields, load more, `invalid_cursor` notice, `Detail` reuse, refresh on mutation | ✅ Functionally, but the refresh destroys state and focus (#2) |
| 4 | States: idle, loading, empty, error with retry, polite live regions | ✅, with a live-region caveat (#3) |
| 5 | a11y/i18n: `role="search"`, labelled input, list with heading, light/dark, drawer, keyboard Tab and Enter | ✅ |
| 6 | Tests: fake timers, debounce, abort/out-of-order, `/` guards, load more and `invalid_cursor`, empty/error, Esc focus return; a11y harness extended | ✅ (the Shift assertion is wrong, #1) |
| 7 | Report and screenshots | ✅ |

## What I verified

- **Diff and code reading:** read `git diff origin/main...HEAD` for `Search.tsx`, `api/search.ts`, `api/tasks.ts`, the `TaskList.tsx` search branches, `Workspace.tsx`, `Detail.tsx`, `en.json`, the tests, the a11y script and the report. Checked them against the brief, SPEC-MVP §5.7, `docs/api.md` (Search) and `packages/core/src/search-schemas.ts`. Trimming and the length limit match the server's Zod `.trim().max(200)`.
- **`nix develop -c pnpm install --frozen-lockfile`** then **`pnpm exec vitest run src/Search.test.tsx`** in `apps/web`: 2/2 passed.
- **Scratch reproduction:** a temporary `vitest` file, deleted afterwards so the working tree is clean. It showed that a revision bump leaves 0 list items with focus on `<body>` (finding #2), and that the `role="status"` node is a different element after each keystroke (finding #3).
- **`git diff --check origin/main...HEAD`:** clean.
- **Grep of the diff for `10.80.`, `/home/` and `file://`:** no matches.
- **Non-test diff size:** `git diff --shortstat` (tests, test data and PNGs excluded) gives 9 files, +406/−26.
- **Not run, per the verification policy:** the full suite, `nix flake check`, the test pod, smoke and e2e. `.review-evidence.md` reports the quality check (typecheck, lint, tests, build) passing.

VERDICT: CHANGES_REQUESTED
