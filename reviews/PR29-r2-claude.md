# Review round 2 of PR #29 by Claude Opus 5.5

## Scope

- **Baseline:** `1339dc6` (the r1 review commit). Reviewed `1339dc6..b97a9e3`: four commits touching `Search.tsx`, `Search.test.tsx`, `Workspace.tsx`, `Workspace.test.tsx`, `en.json` and the task report.
- **Not re-reviewed:** code that has not changed since round 1.

## Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| r1-1 / brief 1 | `/` blocked on layouts that need Shift | ✅ Resolved | `Workspace.tsx:79-86`: `shiftKey` removed from the guard; Alt, Ctrl and Meta kept. The test now loops over `altKey`, `ctrlKey` and `metaKey` only, and opens search with `{ key: '/', shiftKey: true }` (`Workspace.test.tsx:1824,1838`). |
| r1-2 / brief 2 | A revision bump wipes the results and the focus | ✅ Resolved | See the detail below the table. |
| r1-3 / brief 3 | Live region recreated on every keystroke | ✅ Resolved | One persistent `<p role="status">` in `Search` (`Search.tsx:41-47`). `Results` pushes its text up with `announce` (`:92-94`). The test checks that the same node shows the hint, "Connecting…", the empty message and the hint again (`Search.test.tsx:36,51,67-70`). |
| r1-4 / brief 4 | `/` opens search on top of other dialogs | ✅ Resolved | Guard `!search && document.querySelector('[role="dialog"][data-state="open"]')` (`Workspace.tsx:85`), with `search` added to the effect dependencies. New test: the subtask completion prompt keeps `/` and keeps focus (`Workspace.test.tsx:1848-1857`). |
| r1-5 / brief 5 | Validation errors shown as a retryable failure | ✅ Resolved | `invalid_query` maps to the new `search.invalid` message; `query_too_long` maps to `search.long` (`Search.tsx:87-89,134`). Neither shows Retry (`:192`). NUL characters are stripped in `onChange` (`:38`), which matches the core schema's `\0` refine. The `it.each` test covers both codes, checks that no Retry button is shown, and checks that the request URL has no NUL characters. |
| r1-6 | Escape with a desktop `Detail` panel open | ⏸ Deferred | Deferred by the brief and recorded in the report. |

Detail for r1-2 (revision bump):

- `Results` is now keyed by `q` only (`Search.tsx:49`).
- A revision bump re-runs the effect without a debounce, because `request.revision !== revision` (`:140-142`).
- It refetches `loadedPages` pages from the start with fresh cursors (`:99-111`).
- The old page stays rendered with `aria-busy={loading}` (`:82,160`).
- The focused `search-task-*` button is captured and restored after a keyed reorder (`:114-118,149-154`).
- The new test covers all of this: two loaded pages, the second refetch page held back, the request sequence, `aria-busy`, the row count while loading, the reordered rows and the preserved focus (`Search.test.tsx:120-160`).

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Every background refresh announces "Connecting to the server…"** (`apps/web/src/Search.tsx:86`, `:92-94`).
   - **Problem:** results now stay visible during a revision refetch, but `message` still switches to `t('session.loading')` and back to `''`. `taskRevision` goes up on every tab return (`visibilitychange`), every notification action and every mutation, so screen-reader users hear "Connecting to the server…" each time.
   - **Context:** the session-level wording is odd for a search refresh. That wording was already there before this round. The repeated announcement on background refreshes is new in this round.
   - **Fix:** only announce loading when no page is shown yet, e.g. `if (loading && !page) message = t('search.loading')`. Let `aria-busy` cover background refreshes. Optionally add a search-specific "Searching…" string.

2. **`/` inside a dialog nested in search is swallowed** (`apps/web/src/Workspace.tsx:85`).
   - **Problem:** when search is open, the guard is skipped entirely. With the subtask completion prompt open over search, `/` on its Cancel button calls `preventDefault()` and `openSearch()`.
   - **Effect, confirmed with a scratch test (deleted):** `defaultPrevented` is `true`, and focus stays on the prompt's button because Radix's top focus scope sends focus back. So it does no harm beyond eating the key.
   - **Context:** this follows the brief's wording ("unless search itself is open").
   - **Fix (optional):** skip when an open dialog other than the one containing `#search-query` exists, for example `[...document.querySelectorAll('[role="dialog"][data-state="open"]')].some((d) => !d.contains(document.getElementById('search-query')))`.

3. **Focus is restored only for title buttons, not for the completion checkboxes** (`apps/web/src/Search.tsx:115-117`).
   - **Problem:** the capture checks `active.id.startsWith('search-task-')`. A focused `search-complete-*` checkbox (also an `HTMLButtonElement`) that is moved by a keyed reorder is not restored.
   - **Fix:** match `/^search-(task|complete)-/`. Note that the checkbox is also disabled while `busy`, which was already the case before this round.

## Regression review of the new code

- **State machine:** `loading` is derived from `outcome.revision/request` identity, so stale outcomes can't hide a pending reload. Each effect run creates its own `AbortController`. Any change to `q`, `revision` or `request` aborts the in-flight chain, including partway through a multi-page refetch. Stale responses are dropped by the `signal.aborted` checks.
- **Load more:**
  - `appendCursor` is used only while `request.revision === revision`, so a revision bump after "Load more" correctly turns into a full refetch, not a stale append.
  - `loadedPages` is incremented only after a successful append.
  - If a load-more is aborted by a revision bump, the click is dropped and the user has to click again. That is acceptable.
- **`invalid_cursor`:** recovery is still guarded by `cursor &&`. During a multi-page refetch, `cursor` is the freshly returned cursor, so recovery still restarts at page 1 with `reset: true`. While that reset request is current, the reset notice is combined with the loading or empty message.
- **Error paths:** Retry is shown only for `failed`; Load more is hidden on any error; a 401 still calls `expired()`. A failed revision refetch keeps the old page visible together with Retry, which is reasonable.
- **Status region:** the hint and over-limit messages come from `Search`. The other messages come from `Results` through a stable `setMessage`. After `Results` unmounts, a stale `message` is never shown, because the `!q` and over-limit branches take priority and a remount announces "Connecting…" in its first effect.
- **i18n and hygiene:**
  - The new `search.invalid` string is in `en.json`.
  - The report records the round-1 fixes and the deferral of finding 6.
  - `git diff --check 1339dc6..HEAD` is clean.
  - Grep of the diff for private paths, IPs and `file://`: no matches.

## What I verified

- Read `git diff 1339dc6..HEAD` in full, plus the complete current `Search.tsx` and the shortcut and search-dialog sections of `Workspace.tsx`. Checked them against the round-1 review, the fix brief, and `packages/core/src/search-schemas.ts` (NUL refine and error codes).
- Ran `pnpm install --frozen-lockfile --offline` (inside `nix develop`), then `pnpm exec vitest run src/Search.test.tsx` in `apps/web`: 5/5 passed.
- Ran a scratch reproduction: a temporary copy of `Workspace.test.tsx` with one added test (open search → complete a parent result → press `/` on the prompt's Cancel). Result: `defaultPrevented: true`, focus stays on a button in the prompt (minor finding 2). The file was deleted, and `git status` shows only the untracked evidence file.
- Not run, per the verification policy: the full suite, `nix flake check`, the test pod, smoke and e2e. `.review-evidence.md` reports that the `quality` check passes on `b97a9e3`.

VERDICT: APPROVE
