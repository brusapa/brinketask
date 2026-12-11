# Review of PR #9 by Claude Opus 5.5

## Summary

This PR moves the frozen spike's recurrence engine into `packages/core`. It adds reminder and date helpers, Zod input schemas, a single shared time-zone validator, and the guarded Temporal polyfill bootstrap for Node 24.

The RRULE and recurrence logic is a faithful port. A normalized diff against `spikes/recurrence/src/*.ts` shows only error-class extraction, stable error codes, formatting and the new `custom` preset. All the behaviour I probed matches DECISIONS.md:
- day-31 handling with and without `SKIP=BACKWARD`
- Feb 29 yearly rules
- COUNT positions consumed by skipped or overdue occurrences
- inclusive UNTIL
- DST gaps and overlaps
- the completion-mode allowlist
- the profile-zone civil day for completion
- N-days-before reminders keeping wall-clock time across DST

Tests pass with identical counts on Node 26 (native Temporal) and Node 24 (polyfill). The Nix package (Node 24.22.3) ships and loads the lazy polyfill chunk correctly.

Two problems introduced by the new time-zone validator stop me from approving:
1. It rewrites current IANA primary ids to deprecated CLDR names. `Asia/Kolkata` becomes `Asia/Calcutta` and `Europe/Kyiv` becomes `Europe/Kiev`. `main` did not do this.
2. It builds an `Intl.DateTimeFormat` on every call. Because the recurrence loop calls it for every candidate date, the "jump over overdue occurrences" path is about 10× slower than the spike.

## Findings

### BLOCKING

None.

### IMPORTANT

**1. `normalizeRegionTimeZone` turns IANA primary ids into deprecated names: the opposite of the decision** — `packages/core/src/time-zone.ts:46` and `:61`
- **What happens:** the function returns V8/ICU's `resolvedOptions().timeZone`. That is the CLDR canonical id, not the IANA primary id. I checked this on Node 26.12.1 and on Node 24.22.3:
  - `Asia/Kolkata` → `Asia/Calcutta`
  - `Europe/Kyiv` → `Europe/Kiev`
  - `Asia/Ho_Chi_Minh` → `Asia/Saigon`
  - `America/Argentina/Buenos_Aires` → `America/Buenos_Aires`
  - `Pacific/Kanton` → `Pacific/Enderbury`
- **Why it matters:**
  - It is a regression. The validator on `main` used `Intl.supportedValuesOf` only to fix letter case, so it kept `Asia/Kolkata`.
  - DECISIONS.md and the brief ask for "IANA link → primary-id resolution". This does the reverse for current zones.
  - The same function is used for `BRINKETASK_DEFAULT_TIME_ZONE`, `/api/v1/me` and every task's pinned zone. Stored ids therefore depend on the runtime's ICU data. ECMA-402 is moving away from CLDR canonicalization, so a future Node or browser can return a different id for the same input, and equality checks on stored zones would silently break.
- **Not covered by tests:** no test covers these renamed zones. The REPORT mentions `Europe/Kiev` and `Asia/Calcutta` as acceptable, but this effect, rewriting the current names, is not flagged for review.
- **Fix:** after resolving through `Intl`, map the known CLDR-legacy ids to their IANA primaries with a small explicit table. It should cover at least:
  - `Asia/Calcutta→Asia/Kolkata`, `Europe/Kiev→Europe/Kyiv`, `Asia/Saigon→Asia/Ho_Chi_Minh`
  - `Asia/Katmandu→Asia/Kathmandu`, `Asia/Rangoon→Asia/Yangon`
  - `America/Buenos_Aires` and the other `America/*` Argentina ids → `America/Argentina/*`
  - `Pacific/Enderbury→Pacific/Kanton`, `America/Godthab→America/Nuuk`, `Atlantic/Faeroe→Atlantic/Faroe`
  - `Pacific/Truk→Pacific/Chuuk`, `Pacific/Ponape→Pacific/Pohnpei`, `Africa/Asmera→Africa/Asmara`

  Then add table-driven tests showing that `Asia/Kolkata`, `Europe/Kyiv`, `Asia/Ho_Chi_Minh` and `America/Argentina/Buenos_Aires` come back unchanged, and that their legacy aliases map to them.

**2. About 10× performance regression against the spike when skipping overdue occurrences** — `packages/core/src/time-zone.ts:46`, called through `packages/core/src/temporal.ts:92` from `packages/core/src/recurrence.ts:276`
- **What happens:** `resolveWallClock` calls `validateIanaTimeZone` on every call. That now creates a new `Intl.DateTimeFormat` each time, about 83 µs per call (10,000 calls took 831 ms on Node 26). The timed `repeat_from=due` loop calls `resolveWallClock` once per candidate date.
- **Measured:** completing a daily 09:00 task that has been overdue since 2016 skips 3,997 positions.

  | Code | Runtime | Time |
  | --- | --- | ---: |
  | Spike | Node 26 | 48 ms |
  | This PR | Node 26 | 521 ms |
  | This PR | Node 24 + polyfill | 645 ms |

  This is synchronous work on the request path. P1-T2 will run it inside the completion transaction while holding a row lock.
- **Fix:** both of these are needed:
  - Memoize `normalizeRegionTimeZone` with a `Map` from the input to its result. The set of valid zones is bounded at roughly 600, so the cache stays small.
  - Validate the zone once at the start of `nextOccurrence`, `computeReminderFireAt` and the `dates.ts` helpers, and use an internal resolver that does not re-validate inside loops.

  Add a performance guard test, for example: 10 years overdue daily finishes in under 150 ms.

### MINOR

**3. The Zod input objects are not strict** — `packages/core/src/schemas.ts:44` (and the other `z.object` calls, including the reminder schemas)
- Unknown keys are dropped silently. For example, `{kind:'offset', offsetMinutes:10, atTime:'09:00'}` and `{dateKind:'allday', dueDate:…, bogus:1}` both parse successfully.
- For API input schemas with stable error codes, `z.strictObject(..., { error: … })` would reject mixed-up reminder or date shapes instead of dropping them.

**4. The `custom` editor preset can store monthly or yearly rules without `RSCALE=GREGORIAN;SKIP=BACKWARD`** — `packages/core/src/rrule.ts:733-736`
- Monthly and yearly presets are supposed to always store `RSCALE=GREGORIAN;SKIP=BACKWARD`. With `preset.skip: 'OMIT'`, though, `custom` MONTHLY produces `FREQ=MONTHLY;BYMONTHDAY=31`.
- It also lets callers put `RSCALE=GREGORIAN;SKIP=BACKWARD` on DAILY or WEEKLY rules, where it has no effect.
- **Fix:** either force BACKWARD for MONTHLY/YEARLY and drop `skip` for the other frequencies, or record the opt-out in DECISIONS.md.

**5. Which wall-clock time "Tomorrow" snooze uses is unclear** — `packages/core/src/dates.ts:111`
- SPEC §5.5 says "tomorrow at the same wall-clock time". The implementation uses the task's `dueTime`, not the wall-clock time at which the reminder fired.
- Example: a "30 min before 09:00" reminder snoozed to Tomorrow fires at 09:00, not 08:30.
- The author already flags this for review. Bruno should confirm it, or `computeSnoozeTomorrow` should take the fired reminder's time as an input.

**6. The web app re-validates and rewrites the zone in the `/me` response** — `apps/web/src/api.ts:21` via `packages/core/src/me.ts`
- `meSchema` now runs `normalizeRegionTimeZone` in the browser.
- Response parsing should not depend on the browser's ICU. A zone the server accepted but the browser's tzdata does not know would make the whole `/me` parse throw.
- **Fix:** use a response-side schema that accepts the zone as a plain string, and keep `regionTimeZoneSchema` for inputs.

## What I verified

| Check | Result |
| --- | --- |
| `nix develop -c pnpm install --frozen-lockfile && pnpm -r typecheck` | pass |
| `pnpm -r test` (devShell, Node v24.22.3) | core 298/298; server 147 passed, 53 skipped (integration tests needing the pod); web 5/5 |
| `node node_modules/vitest/vitest.mjs run --root packages/core` (Node v26.12.1, native Temporal) | 298/298 |
| `nix shell nixpkgs#nodejs_24 -c node …vitest… --root packages/core` | 298/298 (same count) |
| `apps/server/src/ensure-temporal.test.ts` on Node 26 | 1/1 |
| `pnpm -r build`, `pnpm lint` (`eslint . && prettier --check .`) | pass. Server output is `main.js` plus a lazy `global.esm-*.js` chunk. The guarded `await import` is the first statement in the bundled `main.js`. |
| `nix build .#brinketask` and `nix flake check` | pass ("all checks passed!"; the checks were already cached) |
| Packaged Node (`nodejs-slim-24.22.3`) importing the shipped polyfill chunk | `Temporal` defined; Madrid 02:30 on 2026-03-29 resolves to `03:30+02:00` |
| Behaviour probes against `packages/core/dist` | All matched the spec (details below) |
| Spike parity | Normalized source diff of `rrule.ts` and `recurrence.ts`: no logic changes. Test titles: only the candidate-classification test and the obsolete "preserves links" test were dropped; the others were renamed or moved. |
| Core bundle with rolldown, minified, `zod` external | 26,662 B minified / 7,628 B gzipped (REPORT: 26,662 / 7,572; the gzip difference comes from the gzip setting) |
| Performance | Timings as in finding 2: spike 48 ms; this PR 521 ms on Node 26 and 645 ms on Node 24 + polyfill; `normalizeRegionTimeZone` alone 831 ms per 10,000 calls |
| `git diff --check origin/main...HEAD` | clean |
| `git grep -n "new Date\|Date\.now" packages/core/src` | no hits |
| `spikes/` | unchanged |
| Diff grep for home paths, private IPs, emails, secrets | clean |
| Working tree after review | clean; no tracked files modified |

Behaviour probe results:
- **Day 31:** with plain omit, Jan 31 → Mar 31; with BACKWARD, Jan 31 → Feb 28 → Mar 31.
- **Feb 29 yearly:** BACKWARD gives 2029-02-28; omit gives 2032-02-29.
- **COUNT and UNTIL:** COUNT is consumed by overdue positions; UNTIL is inclusive.
- **Timed `due` mode:** skips to an instant strictly after `now`.
- **DST occurrences:** the spring gap gives `03:30+02:00` and the fall overlap gives `02:30+02:00` (the first instant).
- **DST reminders:** 1 day before a 02:30 occurrence on the gap day fires at `2026-03-28T01:30Z`; 1 day plus 30 min before 09:00 across fall-back fires at 08:30 local time.
- **All-day reminder default:** 06:00 local time.
- **Completion mode:** BYDAY is rejected; Jan 31 + 1 month gives Feb 28 at 09:00; the civil day of a pinned New York task completed at 00:30 Madrid time is taken in the profile zone.
- **Zones:** fixed offsets and `Etc/GMT±N` are rejected; UTC aliases map to `UTC`; `Asia/Kolkata` becomes `Asia/Calcutta` (finding 1).

VERDICT: CHANGES_REQUESTED
