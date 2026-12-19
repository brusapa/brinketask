# Review round 2 of PR #37 by Gemini

## Summary

Reviewed the round 1 fix commits (`e491b9b`, `81dafd1`, `ac18174`; diff `01c7ddb..HEAD`) against both round 1 reviews (`reviews/PR37-r1-claude.md`, `reviews/PR37-r1-gemini.md`) and all items in the round 1 fix brief.

Every required brief item and every blocking/important/minor finding from round 1 is cleanly resolved, and the new diff introduces no regressions.

## Resolution of Previous Findings & Fix Brief Items

| Item / Round 1 Finding | Status | Evidence |
| --- | --- | --- |
| **Brief #1 / Gemini I-1:** Stale report after time-zone change; refetch post-commit, key state on `zone:days:revision:attempt`, preserve selected range | **Resolved** | `apps/web/src/Workspace.tsx:385` passes `revision={taskRevision}` to `<Settings>` (`Workspace.tsx:55,63` increments `taskRevision` when `PATCH /api/v1/me` commits or 409 reloads a changed time zone; lines `86-95` also bump on `visibilitychange` and `notification-action`). `apps/web/src/Settings.tsx:12,22,189-196` keys `<NotificationReport>` on `profile.id` (preserving `days`) and forwards `revision`. `apps/web/src/NotificationReport.tsx:34,51-60` computes `requestKey = `${profile.timeZone}:${days}:${revision}:${attempt}`` and keys `<ReportResults key={requestKey} ... />`, so any zone, range, revision, or retry change immediately aborts any in-flight request, clears stale data to `Loading report…`, and keeps `days` and `<NativeSelect>` mounted. |
| **Brief #2 / Gemini I-2, Claude m-3 & m-4:** Test coverage (`401`, deferred abort/late response, Settings disclosure, post-commit zone refresh, expanded Settings `axe`) | **Resolved** | `apps/web/src/NotificationReport.test.tsx:72-79` tests `401` calling `onExpired` once with no error alert; lines `81-107` use `Promise.withResolvers<Response>()` to verify the prior `AbortSignal` is aborted on range change, `Loading report…` renders immediately, and the late 14-day response does not overwrite the 7-day result. `apps/web/src/Workspace.test.tsx:2081-2143` toggles the Settings Report disclosure (`aria-expanded`, `aria-controls`, panel visibility), selects 7 days, defers `PATCH /api/v1/me` and the post-commit report fetch, verifies immediate loading and preserved 7-day range, and asserts the post-commit `Asia/Tokyo` report renders. `apps/web/src/accessibility.test.tsx:62-64,94-97` expands the Report panel in Settings and runs `axe` in both light and dark themes. |
| **Brief #3 / Claude m-1:** Use dedicated `report.loading` string instead of `session.loading` | **Resolved** | `apps/web/src/i18n/locales/en.json:282` adds `"loading": "Loading report…"`; `apps/web/src/NotificationReport.tsx:123` renders `<p role="status">{t('report.loading')}</p>`; verified by `catalog.test.ts`, `NotificationReport.test.tsx:99,150`, and `Workspace.test.tsx:2119,2129`. |
| **Brief #4 / Claude m-2:** Preserve keyboard focus after clicking "Try again" | **Resolved** | `apps/web/src/NotificationReport.tsx:31,40,56-59` attaches `rangeSelect` ref to `<NativeSelect>` (kept mounted in the parent) and calls `rangeSelect.current?.focus()` in `onRetry` before incrementing `attempt`. Verified in `apps/web/src/NotificationReport.test.tsx:147-153` both during loading and after recovery. |
| **Brief #5 / Gemini m-3:** Use shared `NativeSelect` for range selector | **Resolved** | `apps/web/src/NotificationReport.tsx:10,39-48` uses `<NativeSelect>` from `./components/ui/native-select`. Confirmed visually in both updated screenshots (`tasks/screenshots/notification-report-light.png` and `notification-report-dark.png`). |
| **Brief #6 / Gemini m-4:** Format counts with `Intl.NumberFormat` and `{count, number}` in `report.days` | **Resolved** | `apps/web/src/NotificationReport.tsx:77-78,114,209` formats numeric metrics and daily table cells with `new Intl.NumberFormat(i18n.language)`; `apps/web/src/i18n/locales/en.json:281` updates `report.days` to `"Last {count, number} days"`. Verified with `1,234` in totals and table cells in `apps/web/src/NotificationReport.test.tsx:34-58`. |
| **Brief #7 / Gemini m-5:** Focus-ring styling on scrollable table region and `aria-controls` on disclosure button | **Resolved** | `apps/web/src/NotificationReport.tsx:180-185` adds `rounded-md focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none`. `apps/web/src/Settings.tsx:182,188` adds `aria-controls="notification-report"` pointing to the always-present `<div id="notification-report" hidden={!reportOpen}>`. |
| **Claude m-5 (optional):** "Today" fixed when effect runs | **Mitigated (not in brief)** | Because `Workspace.tsx:86-93` increments `taskRevision` on `visibilitychange` when the tab becomes visible, `requestKey` changes and `ReportResults` recomputes `Temporal.Now.plainDateISO(profile.timeZone)` automatically on tab return. |
| **Claude m-6 (optional):** Pass/fail formatting parity | **Deferred (not in brief)** | Optional polish item intentionally omitted from the fix brief; exact counts on failure prevent a misleading rounded `100%`. |

## New Findings (Delta `01c7ddb..HEAD`)

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

None.

## What I Verified

- Reviewed `.review-evidence.md` (quality check pass and leak-check evidence at `ac18174`), `reviews/PR37-r1-claude.md`, `reviews/PR37-r1-gemini.md`, and the round 1 fix brief.
- Inspected all 3 new commits (`e491b9b`, `81dafd1`, `ac18174`) and the full diff `git diff 01c7ddb..HEAD`, plus full source context in `apps/web/src/NotificationReport.tsx`, `apps/web/src/Settings.tsx`, `apps/web/src/Workspace.tsx`, `apps/web/src/Preferences.tsx`, `apps/web/src/components/ui/native-select.tsx`, `apps/web/src/i18n/index.ts`, `apps/web/src/i18n/catalog.test.ts`, `apps/web/src/NotificationReport.test.tsx`, `apps/web/src/Workspace.test.tsx`, `apps/web/src/accessibility.test.tsx`, and `tasks/P1-T13b-notification-report-ui.REPORT.md`.
- Viewed both updated screenshots (`tasks/screenshots/notification-report-light.png` and `tasks/screenshots/notification-report-dark.png`) to confirm the `NativeSelect` range selector and overall layout in both themes.
- Ran `git diff --check 01c7ddb..HEAD` — clean (exit `0`).
- Ran leakage grep across `git diff 01c7ddb..HEAD -- . ':!tasks/screenshots/*'` for `file://`, home paths, RFC 1918/internal IPs, and emails — `0` matches.
- Ran targeted web unit tests (`nix develop --command pnpm --filter @brinketask/web exec vitest run src/NotificationReport.test.tsx src/Settings.test.tsx src/Workspace.test.tsx src/accessibility.test.tsx src/i18n/catalog.test.ts`) — `5` test files passed, `181` tests passed.
- Verified `git status --short` — clean working tree (only the pre-existing untracked `.review-evidence.md`).

VERDICT: APPROVE
