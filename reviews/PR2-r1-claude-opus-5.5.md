# Review of PR #2 by Claude Opus 5.5

## Summary

This PR evaluates `rrule-temporal@2.3.1`, `rrule@2.8.1` and a hand-written engine. It recommends a small RRULE subset engine built on Temporal (parse civil dates first, then resolve the zone), with `temporal-polyfill` loaded only when Temporal is missing.

**Both headline claims against `rrule-temporal@2.3.1` hold up in my own runs:**
- **DST gap:** it drops the occurrence that falls in the spring-forward gap. `src-*.js` `resolveGeneratedTime` returns `null` when the wall-clock time gets shifted.
- **Day 31:** with an explicit `BYMONTHDAY=31` it skips February and April, even with `RSCALE=GREGORIAN;SKIP=BACKWARD`. RFC 7529 §4.1 applies the "invalid day" SKIP right after BYMONTHDAY expansion, so this looks like a library bug and not just a different reading of the spec.

The implicit form (day taken from DTSTART, no BYMONTHDAY) does work, as the verdict admits. The recommendation is sound, the suite is well built and uses a fixed clock, and all 100 tests pass on Node 26 natively and on Node 24 with `temporal-polyfill/global`.

Two problems need fixing before this shape goes into `packages/core`:
- **`repeat_from=completion` with BYDAY/BYMONTHDAY is broken.** An early completion leaves the task on the same date, and INTERVAL is ignored. The VERDICT says the opposite.
- **The stored RRULE strings are not standard.** The verdict says they "remain standard RFC 5545" strings, but the engine gives them different meanings (day-31 clamping) and rejects the standard way to say it (`RSCALE`/`SKIP`).

## BLOCKING

None.

## IMPORTANT

### I1. `repeat_from=completion` plus BYDAY/BYMONTHDAY: completing does not advance the task, and INTERVAL is ignored
- **Where:** `spikes/recurrence/src/recurrence.ts:202-224`; the claim is in `spikes/recurrence/VERDICT.md:200`.
- **Cause:** The generator is anchored at `completionDate` with `after: completionDate`, so it returns the first matching date after the completion day, whatever the current due date is.
- **Reproduced:**
  - `FREQ=WEEKLY;BYDAY=MO`, due Mon 2026-12-14, completed Fri 2026-12-11. Result: `dueDate 2026-12-14`, `civilDayDelta 0`. The completion is logged and the task stays on the same date.
  - Same with `FREQ=MONTHLY;BYMONTHDAY=15`, due 2026-12-15, completed 2026-12-11. Result: `2026-12-15`, delta 0.
  - `FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15`, completed 2026-12-10. Result: `2026-12-15`, only 5 days later, so INTERVAL had no effect.
  - Related: `FREQ=DAILY` due 2026-12-20, completed 2026-12-11. Result: `2026-12-12` (`civilDayDelta -8`), so the task moves backwards. The spec allows this ("from the civil day of completion"), but it should be a deliberate decision with a test.
- **Fix:** Choose one and test it:
  - (a) Reject `repeat_from=completion` combined with `BYDAY`/`BYMONTHDAY`/`BYMONTH` at validation time. The VERDICT already calls completion mode "primarily meaningful" for plain intervals.
  - (b) Start the search at `completionDate + INTERVAL × FREQ-unit`, then take the first rule match on or after that date, and require `nextDate > max(completionDate, task.dueDate)`.
- Either way, correct VERDICT.md:200 and add the cases above to the `repeat_from=completion` table.

### I2. The engine's RRULE meanings differ from RFC 5545/7529, but the VERDICT says the strings are interchangeable
- **Where:** `spikes/recurrence/VERDICT.md:99` ("stored `rrule` strings remain standard RFC 5545 strings … zero database migration"); `spikes/recurrence/src/rrule.ts:391-397` (clamping); `spikes/recurrence/src/rrule.ts:229-243` (rejects `RSCALE`/`SKIP`).
- **Why it matters:** Under RFC 5545 (§3.3.10), `FREQ=MONTHLY;BYMONTHDAY=31` skips short months. This engine clamps them to the last day. Any later `.ics` export, a library swap, or an external consumer would read the stored data differently (that is exactly the `rrule-temporal` output above).
- **Fix:** Record a decision in DECISIONS.md and pick one:
  - (a) Store the day-31 rule in its interoperable form, `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31`. Have the parser accept exactly `RSCALE=GREGORIAN` with `SKIP=BACKWARD` (or `OMIT`), and clamp only when `SKIP=BACKWARD` is present.
  - (b) Declare an explicit "BrinkeTask RRULE dialect", document the translation needed on export (e.g. `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`), and remove the "zero migration" sentence.

## MINOR

### M1. Negative BYMONTHDAY values clamp to day 1
- **Where:** `spikes/recurrence/src/rrule.ts:394-397`.
- `BYMONTHDAY=-31` gives the 1st of every month. `BYMONTHDAY=-30,-29` starting 2026-02-01 gives `2026-02-01, 2026-03-02, …`: both February values collapse into Feb 1 and one occurrence is lost.
- **Fix:** The MVP only needs "last day", so allow only `-1`, or skip impossible negative days per RFC. Add tests.

### M2. Rules that never match, or have huge bounds, fail with a raw `RangeError`
- **Where:** `spikes/recurrence/src/rrule.ts:423-537`, `spikes/recurrence/src/recurrence.ts:279`.
- `FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU` from 2027 never matches (every year in the series is a non-leap year). It scans until Temporal's date limit and throws `RangeError: Date is not within ISO date time limits` after about 70 ms per call. The `maxPeriods` cap is never reached.
- `INTERVAL=999999999` throws the same error, and the parser accepts `COUNT=99999999999`.
- **Fix:** Enforce bounds inside `parseRRule` itself (INTERVAL, COUNT, UNTIL year), not only in future Zod schemas. Add a calendar-horizon cap (e.g. anchor + 200 years) that raises a typed `RecurrenceExhaustedError`; the server should map that to a 400 or a series end.

### M3. A catch-all hides real errors as "invalid UNTIL"
- **Where:** `spikes/recurrence/src/rrule.ts:188-192`.
- When Temporal was missing (Node 24, polyfill not loaded in the vitest workers), the test failed with `UNTIL is not a valid calendar date: "20261231"` instead of the real `ReferenceError`.
- **Fix:** Re-throw anything that isn't a `RangeError`.

### M4. Which zone defines the "civil day of completion" for pinned tasks is not decided
- **Where:** `spikes/recurrence/src/recurrence.ts:203-205`, plus the test "pinned America/New_York task …" in `spikes/recurrence/test/recurrence.test.ts`.
- The engine uses the pinned zone. SPEC §5.3 says civil-day logic uses the profile's zone. In the test case the two choices differ by a day (Jan 13 vs Jan 14).
- **Fix:** Record the choice in DECISIONS.md.

### M5. Timed "N days before" reminders don't match a literal reading of SPEC §5.5
- **Where:** `spikes/recurrence/src/recurrence.ts:291-302`, `spikes/recurrence/VERDICT.md:201`.
- SPEC §5.5 says "'N days before' = N civil days before, at that wall-clock time". The engine stores `offset_minutes = 1440` and subtracts exact minutes, so across a DST change the reminder fires one wall-clock hour off.
- The brief allows this and the VERDICT points out the gap, but it isn't resolved.
- **Fix:** Either add a decision entry confirming exact-minute semantics for timed tasks, or add a days-before unit for timed reminders.

### M6. The polyfill plan offers `--harmony-temporal` as a server option
- **Where:** `spikes/recurrence/VERDICT.md:52`.
- On Node 24.24.0 the flag does enable Temporal, but it is an experimental V8 flag, and Node rejects it in `NODE_OPTIONS` ("--harmony-temporal is not allowed in NODE_OPTIONS"), so child processes and workers won't inherit it.
- **Fix:** Recommend pinning Node ≥ 26, or the guarded `temporal-polyfill/global` import only, and drop the flag option.

### M7. The `rrule` (jkbrzt) DST checks are scored against the wrong value
- **Where:** `spikes/recurrence/src/eval-candidates.ts:121`, `:166`, `:211`.
- `rrule` returns local times packed into UTC fields by design, so comparing its output to true UTC instants is not a fair test.
- This doesn't change the conclusion: `rrule` is already ruled out because it uses `Date`.
- **Fix:** Label these rows as "not comparable", or convert the output before scoring.

## What I verified

| Command | Result |
|---|---|
| `pnpm install --frozen-lockfile` (in `spikes/recurrence`) | OK, lockfile up to date |
| `pnpm typecheck` | exit 0 |
| `pnpm test` (Node 26.12.1, native Temporal) | **100/100 passed** |
| `pnpm eval` | Reproduces the report exactly: `rrule-temporal` FAIL on Day 31 (`2026-01-31,03-31,05-31,07-31`) and on Madrid/NY spring-forward (Mar 29 / Mar 8 dropped); PASS on fall-back and inclusive UNTIL. Hand-written engine: PASS on all five rows. |
| My own `rrule-temporal` probe | Implicit day-31 with `RSCALE=GREGORIAN;SKIP=BACKWARD` → `01-31, 02-28, 03-31, 04-30` (PASS). Explicit `BYMONTHDAY=31` with and without RSCALE → Feb and Apr skipped (**claim confirmed**). `BYMONTHDAY=28,29,30,31;BYSETPOS=-1` → PASS. Daily 02:30 Madrid from 03-28 → `03-28, 03-30, 03-31`; NY from 03-07 → `03-07, 03-09, 03-10` (**claim confirmed**). Madrid fall-back → `02:30+02:00` (first instant). |
| Source check of the `rrule-temporal` bundle | The ~183 kB chunk inlines its own copy of the polyfill. `resolveGeneratedTime` discards wall-clock times that get shifted (the cause of the DST drop). |
| RFC 7529 §4.1 | Applies the "invalid day" SKIP right after BYMONTHDAY, which supports calling the explicit `BYMONTHDAY=31` behaviour a library bug. |
| Node 24.24.0 | `typeof Temporal` → `undefined`; with `--harmony-temporal` → `object`, and `2026-03-29T02:30[Europe/Madrid]` → `03:30+02:00`. VERDICT matrix confirmed. |
| Full suite on Node 24 + `NODE_OPTIONS=--import=temporal-polyfill/global` | **100/100 passed**, so the polyfill path matches native across the whole suite, not just the four parity scenarios. |
| Same with `--import` on the command line only | The test workers had no Temporal; this exposed the misleading UNTIL error (M3). |
| My own probes of the hand-written engine | Leap-year day-31 chain `2028-01-31 → 02-29 → 03-31 → 04-30 → 05-31` (no drift). Yearly from Feb 29 → `2029-02-28 … 2032-02-29`. DTSTART not on the rule's days is counted as position 1 under COUNT. An occurrence whose instant equals completion time is skipped (strictly future). The completion-mode, negative-BYMONTHDAY and unsatisfiable-rule results are the ones quoted in I1, M1 and M2. |
| Brief acceptance criteria | Every listed case has table tests with a fixed `completedAt` and no `Temporal.Now`/`Date` in `src/`: patterns + interval, day 31, overdue jump with COUNT consumption, completion mode, COUNT/UNTIL, floating vs pinned, Madrid and New_York DST in both directions, reminders. The VERDICT has the required candidate, licence, size, support-matrix and API-shape sections. |

No Node segfaults happened during these runs. No tracked files were changed; scratch scripts were kept outside the repo or deleted.

VERDICT: CHANGES_REQUESTED
