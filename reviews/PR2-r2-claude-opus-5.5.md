# Review round 2 of PR #2 by Claude Opus 5.5

## Summary

Fix round 1 addresses every round-1 finding and all five arbitration decisions, and the evidence checks out:

- **Tests:** 176/176 pass on Node 26.12.1 (native Temporal) and on stock Node 24.22.3 (guarded polyfill).
- **Typecheck:** clean.
- **Eval:** reproduces the recorded matrix exactly under both `TZ=UTC` and `TZ=Europe/Madrid`. The two headline `rrule-temporal` failures still hold: the DST-gap drop, and Feb/Apr skipped with `RSCALE=GREGORIAN;SKIP=BACKWARD;BYMONTHDAY=31`.

I found no regressions. The new findings are minor edge cases and wording gaps to settle before the engine goes into `packages/core`.

## Status of previous findings and brief items

| Item | Status | Evidence |
|---|---|---|
| **Decision 1**: RFC 7529 `RSCALE`/`SKIP`, clamp only with `SKIP=BACKWARD`, preset helper, VERDICT wording | Resolved | `rrule.ts:301-324`; `monthDaysByMonthDay` `rrule.ts:697-729`. Probes: `SKIP=BACKWARD;BYMONTHDAY=31` from 2028-01-31 gives `01-31, 02-29, 03-31, 04-30, 05-31`. Without SKIP it gives `01-31, 03-31, 05-31, 07-31`. `30,31` with BACKWARD dedups to Feb 28. Implicit Feb 29 yearly: BACKWARD gives `2029-02-28…`, OMIT gives leap years only. `RSCALE=HEBREW`, `SKIP=FORWARD` and `SKIP` without `RSCALE` are all rejected. `buildEditorRRule({preset:'monthly_on_day',day:31})` gives `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31`. The "zero migration" claim has been replaced (`VERDICT.md:101`). |
| **Decision 2**: completion mode limited to plain intervals; `date + INTERVAL×unit`; moving backwards is intended | Resolved | `recurrence.ts:161-170` and `:297-324`. `FREQ=WEEKLY;BYDAY=MO` with completion gives `RecurrenceValidationError`. `BYSETPOS` is rejected earlier by the parser. A daily task due 2026-12-20 completed 2026-12-11 gives `2026-12-12`, `civilDayDelta -8`, with an explicit test. |
| **Decision 3**: civil day of completion in the profile zone | Resolved | `recurrence.ts:301-303`; the pinned New York test now asserts `2026-01-14T09:00-05:00`. |
| **Decision 4**: timed "N days before" uses civil-day arithmetic | Resolved (edge case remains, see M1) | `recurrence.ts:427-430`. Madrid tests cover both transitions plus gap/overlap landing and exact 90-minute offsets. Probe: 1 day before 2026-03-30 09:00 gives `07:00Z` (09:00+02:00). |
| **Decision 5**: Node ≥ 26 target, guarded polyfill as the only fallback, `--harmony-temporal` dropped | Resolved | `VERDICT.md:26,52`; `DECISIONS.md` new section; `src/ensure-temporal.ts`. |
| GPT-I1: UNTIL-bounded series end instead of throwing | Resolved for UNTIL | `iterateCivilDates` takes `until` (`rrule.ts:773-775`, `:796`, `:881`, `:932-951`). The regression rule `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;UNTIL=20260228` gives `{status:'ended',reason:'until',occurrenceCount:1}`. COUNT-bounded rules that never match still throw (see M2). |
| GPT-I2: yearly `BYMONTHDAY` without `BYMONTH` | Resolved | `rrule.ts:918-923`. From 2026-01-01 the next date is `2026-02-01`. |
| GPT-I3 / Claude-M1: negative `BYMONTHDAY` | Resolved | `rrule.ts:182`: `-2`, `-0` and `-31` are rejected with `RRuleParseError`. `FREQ=MONTHLY;BYMONTHDAY=31;COUNT=3` from Jan 31, completed Apr 1, gives `2026-05-31` with `occurrenceCount 2`, so the missing Feb/Apr dates consume no COUNT. |
| Claude-M2: bounds in the parser, horizon cap, typed error | Resolved | `INTERVAL=1000`, `COUNT=10001`, `COUNT=99999999999` and `UNTIL=22010101` are all rejected. `FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU` from 2027 now raises `RecurrenceExhaustedError` instead of `RangeError`. |
| Claude-M3: non-`RangeError` errors re-thrown | Resolved | `rrule.ts:238-245`, plus a test. |
| Claude-M4: zone for the civil day of completion | Resolved | Covered by Decision 3. |
| Claude-M5: timed days-before semantics | Resolved | Covered by Decision 4. |
| Claude-M6: `--harmony-temporal` | Resolved | Covered by Decision 5. |
| Claude-M7 / GPT-minor: jkbrzt DST rows; `TZ=UTC` and `TZ=Europe/Madrid` matrix | Resolved | The eval prints `NOT COMPARABLE` with the floating-UTC values. `VERDICT.md:73-87` records both TZ runs, and I reproduced both. |
| GPT-minor: fixed-offset zones | Resolved | `+01:00` and `Z` are rejected; `UTC`, `Europe/Madrid` and `America/New_York` are accepted (`recurrence.ts:117-153`). |
| GPT-minor: bootstrap in eval and Vitest, honest "native" label | Resolved | `vitest.config.ts` `setupFiles`, `test/setup-temporal.ts`. On Node 24 the eval prints `Temporal=polyfill` and labels the comparison "Runtime Temporal (polyfill)". |
| Brief: REPORT "Fix round 1" table and DECISIONS section | Resolved | Both are present, map each item to files and test names, and contain no absolute paths. |

## BLOCKING

None.

## IMPORTANT

None.

## MINOR

### M1. A timed "N days before" reminder fires one hour late when the due time is in a DST gap
- **Where:** `spikes/recurrence/src/recurrence.ts:422-430`.
- **What happens:** The code subtracts days from the already-resolved `ZonedDateTime`. If the due wall-clock time was itself shifted by the gap, that shift carries into the previous day.
- **Reproduced:** due 2026-03-29 02:30 `Europe/Madrid` (resolves to 03:30+02:00), `offsetMinutes 1440`. Result: `2026-03-28T02:30:00Z`, which is 03:30+01:00. SPEC §5.5 ("N civil days before, at that wall-clock time") gives 02:30+01:00 = `01:30Z`.
- **Fix:** Build the day-shifted target from the civil parts: `resolveWallClock(occurrence.dueDate.subtract({days}), occurrence.dueTime, zone)`, then subtract `rest` minutes from that instant. Add this case to the reminder table, and adjust the DECISIONS wording ("on the resolved zoned wall-clock") to match.

### M2. Rules the parser accepts can make completion fail permanently
- **Where:**
  - `spikes/recurrence/src/rrule.ts:28,31`: `MAX_RRULE_INTERVAL = 999` against a 200-year horizon.
  - `spikes/recurrence/src/recurrence.ts:316-321` and `:398`.
  - `spikes/recurrence/VERDICT.md:221`: says the server maps `RecurrenceExhaustedError` to 400.
- **Reproduced:**
  - `FREQ=YEARLY;INTERVAL=300;COUNT=5` in due mode throws `RecurrenceExhaustedError`, and so does `FREQ=YEARLY;INTERVAL=300` in completion mode.
  - `…BYDAY=5SU` (no bound) from 2027 throws the same error.
- **Consequences:**
  - These strings parse and could be stored, but each later complete or skip would return 400, so the task can never be completed.
  - For a COUNT-bounded rule, RFC 5545 just ends the set, yet the engine throws instead of returning `ended`. This only partly meets the brief's "UNTIL/COUNT-bounded … must END" item.
- **Fix:**
  - Cap INTERVAL × FREQ unit at the horizon (for example YEARLY INTERVAL ≤ 200).
  - In `packages/core`, add a create/update-time check that the series yields at least one occurrence within the horizon.
  - Specify in VERDICT that on completion, exhaustion ends the series (a new reason such as `'exhausted'`, or `'count'` when COUNT is set) instead of returning 400.

### M3. `validateIanaTimeZone` returns the input unchanged instead of the canonical id
- **Where:** `spikes/recurrence/src/recurrence.ts:152`.
- **What happens:** `"utc"` returns `"utc"` and `"europe/madrid"` returns `"europe/madrid"`. If the result is persisted, `tasks.time_zone` / `users.time_zone` can hold mixed-case duplicates of the same zone.
- **Fix:** Return `resolved.timeZoneId`, and add a case-folding test.
- **Note:** `Etc/GMT+5` (a fixed offset under an IANA name) is still accepted. Record whether that is intended.

### M4. Completion mode clamps month-end days whatever SKIP says, which DECISIONS doesn't mention
- **Where:** `spikes/recurrence/src/recurrence.ts:216-227` (`PlainDate.add`, `overflow: 'constrain'`); DECISIONS "Recurrence engine" bullet 1.
- **Reproduced:** `FREQ=MONTHLY` (no `SKIP`) in completion mode, completed 2026-01-31, gives `2026-02-28`. Bullet 1 says clamping happens "only when `SKIP=BACKWARD` is present".
- **Behaviour vs. wording:** The behaviour is reasonable, since TickTick-style "N months after completion" can't be expressed as an RRULE anyway. The decision text is what's inaccurate.
- **Fix:** Add a sentence to DECISIONS and VERDICT: completion mode uses Temporal `constrain` month arithmetic, so SKIP is not consulted.

## What I verified

| Command / check | Result |
|---|---|
| `git log 07c2ba4..HEAD`, `git diff --stat` | 4 commits, 12 files. Reviewed all source, test setup, VERDICT, REPORT and DECISIONS changes. |
| `pnpm install --frozen-lockfile` (in `spikes/recurrence`, pnpm 12.9.0) | OK |
| `pnpm typecheck` | exit 0 |
| `pnpm test`, Node 26.12.1 (native) | **176/176 passed** (2 files) |
| `pnpm test`, Node 24.22.3 (`typeof Temporal === 'undefined'`; guarded polyfill via setupFiles) | **176/176 passed** |
| `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval`, Node 26 | Match `VERDICT.md:73-87` and the REPORT exactly. Header shows `Temporal=native`. |
| `TZ=UTC pnpm eval`, Node 24 | Runs. Header shows `Temporal=polyfill`; parity `identical = true`. |
| Scratch probes of the engine (outside the repo) | Every case quoted in the status table and in M1–M4. |
| `git diff --check origin/main...HEAD` | clean |
| Working tree after review | clean, no tracked files modified |

No Node segfaults occurred.

VERDICT: APPROVE
