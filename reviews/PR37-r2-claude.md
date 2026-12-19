# Review round 2 of PR #37 by Claude Opus 5.5

## Scope

This round covers the changes since the last review commit (`01c7ddb`): `e491b9b` (fix), `81dafd1` (tests) and `ac18174` (REPORT and screenshots). I did not re-review unchanged code from round 1.

## Status of previous findings and brief items

| # | Source | Item | Status | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Gemini I-1 / brief 1 | Report stays on stale data after a time-zone save | ✅ Resolved | `Workspace.tsx:385` passes `taskRevision` to `Settings`, which passes it to `NotificationReport`. `Workspace.tsx:57/66` bumps it after the PATCH commits and after the 409 reload. `NotificationReport.tsx:35` builds `requestKey = zone:days:revision:attempt` and uses it as the `key` of `ReportResults`, so any change remounts it in the loading state. `days` lives in the parent, so the selected range survives. The outer key is now only `profile.id` (`Settings.tsx:191`). The Workspace regression test shows the post-commit request goes out (4th read) with range 7 kept, and the Asia/Tokyo result renders. |
| 2 | Gemini I-2, Claude m-3/m-4 / brief 2 | Missing tests | ✅ Resolved | New tests cover: a 401 calls `onExpired` once and shows no alert; a deferred first fetch is aborted on range change (`signal.aborted` asserted) and its late response is not rendered; the Settings disclosure toggles `aria-expanded`/`aria-controls`/`hidden` and the open panel refetches on a revision bump (`Workspace.test.tsx`); axe runs on Settings with the report expanded in both themes (`accessibility.test.tsx:94-97`). |
| 3 | Claude m-1 / brief 3 | Loading text reused `session.loading` | ✅ Resolved | New `report.loading` key ("Loading report…"), used at `NotificationReport.tsx:123`. |
| 4 | Claude m-2 / brief 4 | Focus lost after "Try again" | ✅ Resolved | `onRetry` focuses the range select before bumping `attempt` (`NotificationReport.tsx:57-60`). A test asserts focus is on the select both during loading and after the result arrives. |
| 5 | Gemini m-3 / brief 5 | Raw `<select>` | ✅ Resolved | Now uses `NativeSelect` with a forwarded `ref`; the retry focus test proves the ref reaches the `<select>`. |
| 6 | Gemini m-4 / brief 6 | Counts not locale-formatted | ✅ Resolved | `Intl.NumberFormat(i18n.language)` formats the `<dd>` values and table cells. `report.days` is now `{count, number}`. Tests assert "1,234" in both places. |
| 7 | Gemini m-5 / brief 7 | Focus ring and `aria-controls` | ✅ Resolved | The scroll region has `focus-visible:ring-[3px] ring-ring/50` (`NotificationReport.tsx:180`). The button has `aria-controls="notification-report"`, which points at a container that is always mounted and uses `hidden` (`Settings.tsx:182,188`), so the reference is never dangling. |
| — | Claude m-5 | "Today" fixed when the effect runs | ✅ Effectively resolved | `taskRevision` also bumps on `visibilitychange` (`Workspace.tsx:92-95`), so returning to the tab remounts the results and recomputes `to`. |
| — | Claude m-6 | Pass and fail messages formatted differently | Not addressed (it was optional) | Still acceptable. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **A report request still goes out while the time-zone PATCH is in flight, and its result can render briefly.**
   - **Where:** `apps/web/src/NotificationReport.tsx:35`, together with `Workspace.tsx:50`.
   - **What happens:** The optimistic `setProfile` changes `profile.timeZone`, which changes `requestKey` and starts a GET before the PATCH commits. The Workspace test's reads confirm this: the third request goes out before the commit. If that GET resolves before the PATCH, the panel briefly shows the old-zone report. It is labelled honestly (for example "(UTC)"), and the post-commit refetch replaces it. Nothing stays stale, so this is only a flicker plus a wasted request.
   - **Fix (optional):** Pass Workspace's `saving` flag down and skip or hold the request while it is true. Alternatively, leave `profile.timeZone` out of `requestKey` and rely only on `revision`, since the server always buckets by its committed `users.time_zone`.

2. **Unrelated refreshes remount the report.**
   - **Where:** `apps/web/src/NotificationReport.tsx:53`.
   - **What happens:** `revision` also bumps on `visibilitychange` and on service-worker `notification-action` messages. Each bump swaps the table for "Loading report…". If keyboard focus was inside the scroll region, it falls back to `<body>`, and horizontal scroll position is lost.
   - **Fix (optional):** Keep the previous report visible during background refreshes (for example, mark it with `aria-busy` instead of unmounting it). Show the loading state only when the zone, range or attempt changes.

## What I verified

- Read `git diff 01c7ddb HEAD` for all source, test, i18n and REPORT changes, plus the fix brief, both r1 reviews and `.review-evidence.md` (quality check PASS, leak greps clean).
- Checked how `taskRevision` is produced in `Workspace.tsx`: it bumps after the PATCH commits, after the 409 reload, on `visibilitychange` and on SW messages. Confirmed that the `ReportResults` effect dependencies and `requestKey` are consistent, so aborting on unmount covers every key change.
- `nix develop -c pnpm exec vitest run src/NotificationReport.test.tsx src/Settings.test.tsx src/i18n/catalog.test.ts`: 3 files, 23 tests passed.
- `vitest run src/Workspace.test.tsx -t "refreshes the open report"`: 1 test passed.
- `git diff --check 01c7ddb HEAD`: clean. The three commits use Conventional Commit messages in English. No tracked files were modified.

VERDICT: APPROVE
