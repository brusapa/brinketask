# Review of PR #37 by Gemini

## Summary

This PR adds the **Settings → Notifications → Report** UI (`NotificationReport.tsx`) wired into `Settings.tsx` and `Workspace.tsx`, backed by the T13a `GET /api/v1/notifications/report` endpoint and `notificationReportResponseSchema`.

Overall, the domain modeling and API alignment are strong:
- Job-level counters (`scheduled`, `expired`, `cancelled`, `clicked`, `actioned`), delivery-level counters (`accepted`, `failed`, `gone`, `expiredDeliveries`), action breakdowns (`actionedByAction`), latency percentiles (`p50Ms`, `p95Ms`, `maxMs`), the 60 s / 100% SLA verdict (`slaMet`, `within60sCount`, `eligibleCount`, `within60sShare`), and the daily series match the T13a response contract (`packages/core/src/push-schemas.ts`, `apps/server/src/push/report.ts`, `docs/api.md`).
- Inclusive civil-day ranges (`7`, `14`, `30` days) use `Temporal.Now.plainDateISO(profile.timeZone)` and civil-date subtraction (no `Date` calendar math), and rendered dates respect `profile.dateFormat`.
- Missed SLA targets display exact `within / eligible` counts rather than a rounded percentage that could falsely show `100%`, empty periods distinguish zero activity from scheduled reminders with zero eligible outcomes, and the Report section remains accessible even when push is unsupported or VAPID is unconfigured.
- All user-visible strings are in `apps/web/src/i18n/locales/en.json`, verified by `catalog.test.ts` (including `reportMetrics`), and both light and dark screenshots look clean and readable.

Two **IMPORTANT** issues prevent approval right now: a real stale-state race when changing time zone in Settings while the report is open, and missing automated test coverage for stale-response cancellation, `401` handling, and Settings-to-Report integration.

## Findings

### BLOCKING

None.

### IMPORTANT

1. **Stale notification report after changing time zone in Settings (optimistic `PATCH /api/v1/me` race)**
   - **Where:** `apps/web/src/Workspace.tsx:49-56`, `apps/web/src/Workspace.tsx:382-389`, `apps/web/src/Settings.tsx:185-191`, `apps/web/src/NotificationReport.tsx:31-50`
   - **Issue:** `<Preferences>` and `<NotificationReport>` are mounted together on the Settings screen. When the user changes their time zone in Preferences (or clicks **Switch** in `ZoneNotice`), `Workspace.save()` optimistically updates `profile` (`setProfile({ ...profile, ...patch })` at `Workspace.tsx:50`) *before* `PATCH /api/v1/me` completes on the server. Because `Settings.tsx:187` keys `NotificationReport` on `profile.id + ':' + profile.timeZone`, `NotificationReport` immediately remounts and fires `GET /api/v1/notifications/report` concurrently with the in-flight `PATCH /api/v1/me`. On the server, `GET /api/v1/notifications/report` reads `users.time_zone`; if it runs before `PATCH /api/v1/me` commits (which also takes `FOR UPDATE` on `users` and recomputes/expires pending `reminder_jobs`), it returns data bucketed in the **old** time zone (`report.range.timeZone` = old zone). When `PATCH /api/v1/me` then finishes and calls `setProfile(updated)` + `setTaskRevision(n => n + 1)`, `profile.timeZone` already matches the optimistic value and `Settings` does not receive `taskRevision` (unlike `TaskList` and `Completed`). Neither `Settings`'s `key` nor `NotificationReport`'s `useEffect` dependencies change, so the report stays permanently stuck displaying the old time zone and pre-update data. Additionally, `NotificationReport` itself does not clear `report` when `profile.timeZone` changes without a parent `key` remount (it only clears `report` in the `<select>` and Retry handlers).
   - **Concrete fix:**
     - Pass `revision={taskRevision}` (matching `TaskList` and `Completed`) — and ideally `profile.version` or a committed `timeZone` / `saving` guard so no racing `GET` is even sent while `PATCH /api/v1/me` is in flight — from `Workspace.tsx` through `Settings.tsx` to `NotificationReport.tsx`. Bumping `revision` on `PATCH /api/v1/me` commit (and on 409 conflict reload, `visibilitychange`, and `notification-action` SW messages) guarantees a post-commit fetch.
     - In `NotificationReport.tsx`, store `{ key, value }` in state keyed by the active request identity (e.g. `` `${profile.timeZone}:${days}:${revision}:${attempt}` ``) and derive `const report = state?.key === requestKey ? state.value : undefined`. That immediately transitions to the loading state on any range, time-zone, revision, or retry change without calling `setState` inside `useEffect`, without requiring a parent `key` remount, and while preserving the user's selected `days` range across refreshes.

2. **Missing test coverage for stale-response suppression, `401` session expiry, and Settings-to-Report integration**
   - **Where:** `apps/web/src/NotificationReport.test.tsx:14-119`, `apps/web/src/Settings.test.tsx:46-310`, `apps/web/src/accessibility.test.tsx:31-38`
   - **Issue:**
     - `NotificationReport.test.tsx:15,29` constructs and returns `expired = vi.fn()` from `mount()`, but no test triggers a `401` response or asserts `onExpired` is called.
     - No test verifies request cancellation / stale-response suppression or immediate loading-state reset when changing the range selector while a prior request is still pending (e.g. a slow 14-day response resolving after switching to 30 days must not overwrite the 30-day report).
     - `Settings.test.tsx` was only updated for the `profile` prop signature; no test exercises the **Settings → Notifications → Report** disclosure button (`aria-expanded`, opening/closing the report, or verifying the report remains available when push is unconfigured or `PushManager` is unsupported). Similarly, `accessibility.test.tsx` only audits `Settings` with the report collapsed, while `NotificationReport.test.tsx` mounts `NotificationReport` bare inside `<main>` without `h1`–`h3`, leaving the real `h1` → `h2` → `h3` → `h4` heading hierarchy inside Settings unaudited in automated tests.
     - No test covers changing time zone while the report is open (regression test for Finding 1).
   - **Concrete fix:**
     - Add tests in `NotificationReport.test.tsx` covering: (a) `401` calling `onExpired` once without rendering the error alert; (b) out-of-order range changes verifying the previous request's `AbortSignal` is aborted, the loading indicator is shown immediately, and a late resolution from the previous range does not overwrite the active range.
     - Add a test in `Settings.test.tsx` (and/or `Workspace.test.tsx`) that clicks **Report**, asserts `aria-expanded` toggles and report content renders (including when push is unconfigured/unsupported), runs `axe` on `Settings` with the report expanded, and verifies that saving a new time zone refreshes the open report after `PATCH /api/v1/me` commits.

### MINOR

3. **Use shared `NativeSelect` instead of a raw `<select>` for the range selector**
   - **Where:** `apps/web/src/NotificationReport.tsx:74-88`
   - **Issue:** Every other select in `apps/web/src/` (`Preferences.tsx`, `Schedule.tsx`, `Detail.tsx`, `OrganizationNav.tsx`, `TaskList.tsx`) uses `NativeSelect` (`apps/web/src/components/ui/native-select.tsx`), which guarantees an explicit `h-9` (36 px, well above the 24 px WCAG 2.2 target size), consistent `focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50` focus styling, dark-mode input tokens, and consistent padding/chevron. `NotificationReport.tsx:76` uses a raw `<select className="rounded-md border bg-background px-2 py-1">`, which lacks the shared focus ring and looks visibly cramped in both screenshots compared to the selects in Preferences.
   - **Concrete fix:** Replace the raw `<select>` with `<NativeSelect>` from `./components/ui/native-select`.

4. **Format metric and table counts with `Intl.NumberFormat` per `SPEC-MVP.md` §5.8**
   - **Where:** `apps/web/src/NotificationReport.tsx:62`, `apps/web/src/NotificationReport.tsx:125-141`, `apps/web/src/NotificationReport.tsx:179-181`, `apps/web/src/i18n/locales/en.json:281`
   - **Issue:** Latency values (`report.ms`) and SLA counts (`report.pass` / `report.fail`) format numbers via ICU `{..., number}` (e.g. `1,200 ms`), whereas job/delivery/action counters in `<dd>` and daily table `<td>` cells render raw JS numbers without `Intl.NumberFormat` (so `1200` renders ungrouped next to `1,200 of 1,250 eligible`), contrary to `SPEC-MVP.md` §5.8 ("dates and numbers with `Intl`"). `report.days` in `en.json:281` also uses `{count}` rather than `{count, number}`.
   - **Concrete fix:** Format integer counts in `<dd>` and `<td>` with `new Intl.NumberFormat(profile.locale)` (or `i18n.language`) and change `report.days` to `"Last {count, number} days"`.

5. **Match app focus-ring styling on the scrollable table region and add `aria-controls` on the disclosure button**
   - **Where:** `apps/web/src/NotificationReport.tsx:154-159`, `apps/web/src/Settings.tsx:176-184`
   - **Issue:** The keyboard-focusable table container (`div[role="region"][tabIndex={0}]`) relies on the browser default focus outline rather than the app's `focus-visible` ring styling, and the Report disclosure button omits `aria-controls` when expanded.
   - **Concrete fix:** Add `rounded-md focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50` to the scrollable region, and add `id="notification-report"` to the report container with `aria-controls={reportOpen ? 'notification-report' : undefined}` on the Report button.

## What I Verified

- Reviewed `.review-evidence.md` (quality check pass and leak-check evidence on `bc65d88`), `tasks/P1-T13b-notification-report-ui.md`, `tasks/P1-T13b-notification-report-ui.REPORT.md`, `SPEC-MVP.md`, `docs/api.md`, `docs/CONVENTIONS.md`, `packages/core/src/push-schemas.ts`, `apps/server/src/push/report.ts`, `apps/server/src/push/routes.ts`, all changed files in `git diff origin/main...HEAD`, and both screenshots (`tasks/screenshots/notification-report-light.png` and `notification-report-dark.png`).
- `git diff --check origin/main...HEAD` — exited `0` (clean).
- `git log --format="%h %s%n%b" origin/main..HEAD` — 5 clean Conventional Commits in English.
- Leakage grep across `git diff origin/main...HEAD -- . ':!tasks/screenshots/*'` for `file://`, home paths, RFC 1918/internal IPs, and personal emails — `0` matches.
- `nix develop --command pnpm --filter @brinketask/web exec vitest run src/NotificationReport.test.tsx src/Settings.test.tsx src/i18n/catalog.test.ts` — `3` test files passed, `21` tests passed (`Settings.test.tsx`: 16, `NotificationReport.test.tsx`: 4, `catalog.test.ts`: 1).
- `git status --short` — clean (no tracked files modified).

VERDICT: CHANGES_REQUESTED
