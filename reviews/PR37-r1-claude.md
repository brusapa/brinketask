# Review of PR #37 by Claude Opus 5.5

## Summary

This PR adds a collapsible **Report** disclosure under Settings → Notifications. The new `NotificationReport` component calls `GET /api/v1/notifications/report` and has:

- a 7/14/30-day range selector (14 by default);
- an inclusive civil-day range computed in the profile time zone;
- counters grouped by unit (reminder jobs, provider deliveries, applied actions);
- p50/p95/max latency, with "No samples" when a value is `null`;
- a text pass/fail verdict on the 100% "under 60 s" target, taken from the server's `slaMet`. When `eligibleCount === 0` it shows a separate "no eligible" message;
- a daily table inside a keyboard-focusable scroll region, with a `<caption>` and scoped row and column headers.

Loading, error-with-retry and empty states are all present, and dates follow the profile `dateFormat`.

The code matches the T13a API contract in `docs/api.md`:

- The response is validated with `notificationReportResponseSchema`.
- The UI labels jobs and deliveries separately, so a multi-device `accepted > scheduled` reads correctly.
- `slaMet === null` is handled.

The previous request is aborted when the range changes, and responses that arrive after the abort are dropped. `Settings` remounts the report when the profile id or time zone changes, so no data from another profile or zone survives. All i18n strings are in the catalog, and the dynamic `report.${key}` domain is registered in `catalog.test.ts`. Heading order (h2 → h3 → h4) and interactive target sizes are fine: the button is `h-9` and the select is about 34 px tall, both above the 24 px minimum.

I found no blocking or important problems, only the minor polish items below.

## Acceptance criteria (brief P1-T13b)

| Criterion | Status |
| --- | --- |
| Range selector 7/14/30 | ✅ Covered by a test that checks the `from`/`to` query sent for 14, 7 and 30 days |
| Counters: scheduled, accepted, failed, gone, expired, cancelled, clicked, actioned by action | ✅ Also shows `expiredDeliveries` |
| Latency p50/p95/max | ✅ |
| "Accepted within 60 s" with a clear pass/fail against the 100% target | ✅ Text verdict; exact counts on fail (deliberate, to avoid a rounded "100%") |
| Daily series as an accessible table | ✅ |
| Empty and error states | ✅ |
| Dates follow profile preferences (T9b) | ✅ Uses `dateLabel(…, profile.dateFormat)` and a profile-zone "today" |
| jsdom tests: fixture, empty, error, clean axe audit | ✅ |
| i18n strings in the catalog | ✅ |
| REPORT file with light and dark screenshots | ✅ I looked at the light screenshot; it matches the fixture |

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **The loading text is wrong for this context.**
   - **Where:** `apps/web/src/NotificationReport.tsx:92` reuses `session.loading`, which reads "Connecting to the server…".
   - **Impact:** That message is meant for session bootstrap. Showing it while a report loads, or after a range change, is misleading; the "401 expires" scratch test below shows it is the live status text.
   - **Fix:** Add a `report.loading` key (for example "Loading report…") and use it.

2. **Keyboard focus is lost after "Try again".**
   - **Where:** `apps/web/src/NotificationReport.tsx:96-104`. Clicking the button sets the report to `undefined`, which unmounts the button.
   - **Impact:** Focus falls back to `<body>`. I confirmed this with a scratch test: after the retry, `document.activeElement` is `BODY`. Keyboard and screen-reader users lose their place.
   - **Fix:** Move focus to a stable element before clearing the state, such as the range `<select>` (via a ref) or a `tabIndex={-1}` heading or status region. Another option is to keep the button mounted but disabled while the retry runs.

3. **The 401 → `onExpired` path has no test.**
   - **Where:** `apps/web/src/NotificationReport.test.tsx:14-30`. `mount()` returns the `expired` mock, but no test asserts it.
   - **Impact:** The behaviour works today (my scratch test saw exactly one call), but nothing guards it against regressions.
   - **Fix:** Add a test that returns `401` and asserts `expired` was called once and no error alert is shown.

4. **No test covers a late response after a range change.**
   - **Where:** `apps/web/src/NotificationReport.tsx:33-52`.
   - **Impact:** The code is correct: my scratch test resolved the first request after switching to 7 days, and its data was not rendered. But "no stale state" is a stated focus of this task and none of the shipped tests exercise it.
   - **Fix:** Add a test with a deferred first fetch, change the range, resolve the first fetch, and assert it was not rendered.

5. **"Today" is fixed when the effect runs.**
   - **Where:** `apps/web/src/NotificationReport.tsx:34`.
   - **Impact:** If the panel stays open past local midnight, the window still ends at the previous day until the range changes or the user retries. This is low impact.
   - **Fix (optional):** Omit `to` for the default case and let the server resolve "today" (the API already does this), or recompute "today" when the tab becomes visible again.

6. **The pass and fail messages are formatted differently.**
   - **Where:** `apps/web/src/i18n/locales/en.json:286`. `report.fail` has no share, while `report.pass` shows a percentage.
   - **Impact:** This was intentional (it avoids "99.6%" being rounded to "100%"), but the two verdicts look different, and the verdict is plain text with no visual emphasis.
   - **Fix (optional):** Show the share in the fail message too, using a `maximumFractionDigits` skeleton or a floor so a miss never rounds up to 100%. Consider a non-colour-only cue, such as a bold "Fail" with an icon that has text.

## What I verified

- `git diff origin/main...HEAD`: read every changed source, test and i18n file, plus the REPORT file, the task brief and the `/notifications/report` section of `docs/api.md`.
- `.review-evidence.md`: the orchestrator ran the `quality` check, which passed, and `git diff --check`, which was clean. Per the verification policy, I did not repeat the full suite or the flake checks.
- `nix develop -c pnpm exec vitest run src/NotificationReport.test.tsx src/Settings.test.tsx src/i18n/catalog.test.ts` in `apps/web`: 3 files, 21 tests passed.
- A temporary scratch test (written, run, then deleted; the working tree is clean apart from the existing untracked evidence file):
  - **401 response:** `onExpired` was called once. The visible status text was "Connecting to the server…" (minor 1).
  - **Range change with a deferred first response:** the late data was not rendered and the error state from the second request showed instead, so the abort guard works.
  - **After clicking "Try again":** `document.activeElement` was `BODY` (minor 2).
- Checked that `onExpired` is stable (`useCallback` in `App.tsx`), so the effect does not refetch on unrelated re-renders.
- Checked `Button` sizes (`h-9`), heading hierarchy, and the table's caption and `scope` attributes.
- Viewed `tasks/screenshots/notification-report-light.png`. It matches the fixture: "Fail · 14 of 16 eligible", grouped counters, and the daily table in DD/MM/YYYY format.

VERDICT: APPROVE
