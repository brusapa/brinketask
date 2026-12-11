# Review of PR #2 by GPT-6

Both headline claims are confirmed for `rrule-temporal@2.3.1`. It drops the spring-forward occurrence in both tested zones and skips short months for explicit `BYMONTHDAY=31` even with `SKIP=BACKWARD`. I support generating civil dates first and resolving wall-clock times with Temporal afterward. The spike passes all 100 tests, but its parser accepts rules that the engine expands incorrectly, and a finite series can throw during completion. Those gaps need fixing before adopting the proposed engine in `packages/core`.

## Blocking

None.

## Important

- **An `UNTIL`-bounded series can throw instead of ending.** `spikes/recurrence/src/recurrence.ts:235` checks `UNTIL` only after the generator yields a date. Starting on `2026-02-01`, I tried `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;UNTIL=20260228`. February 2026 has no fifth Monday, and the 400-year interval repeats that calendar. Completing the task produced `Temporal error: Date is not within ISO date time limits.` The correct result is `ended` with reason `until` and one consumed position. Pass the inclusive upper bound into period iteration, stop when the next period starts beyond it, and handle exhaustion in both repeat modes. Add a regression for a final period with no match.
- **Yearly `BYMONTHDAY` silently loses occurrences.** `spikes/recurrence/src/rrule.ts:515` defaults to the anchor month even when `BYMONTHDAY` is present. From `2026-01-01`, the first subsequent date for `FREQ=YEARLY;BYMONTHDAY=1` was `2027-01-01`. The selector expands to the first of each month, so `2026-02-01` is due next. This also changes which dates consume `COUNT`. Expand across all twelve months for this combination, or reject it explicitly if it falls outside the intended subset. Test the accepted behavior through `nextOccurrence`.
- **Negative month days create phantom occurrences.** `spikes/recurrence/src/rrule.ts:397` clamps an out-of-range negative index to day 1. From `2026-01-01`, `FREQ=MONTHLY;BYMONTHDAY=-31` yielded `2026-02-01`. February has no 31st day from the end, so the next match is `2026-03-01`. Skip negative indices that resolve below 1, keep the specified positive day-31 clamp, and add a `COUNT` regression so a nonexistent position cannot end the series early.

## Minor

- **The spike entry points assume native Temporal.** `spikes/recurrence/src/eval-candidates.ts:31` fails on stock Node `v24.24.0` with `ReferenceError: Temporal is not defined`. The proposed `/global` bootstrap works, and all 100 tests passed on that runtime with the shim preloaded. Wire the guarded bootstrap into the eval and Vitest setup, or document the preload commands. Label the parity comparison “native” only when the baseline actually uses native Temporal.
- **The candidate matrix depends on the environment.** `spikes/recurrence/VERDICT.md:78` records a New York spring-forward failure for `rrule@2.8.1`. With `TZ=UTC`, the same eval returned `2026-03-08T07:30:00.000Z` and marked it `PASS`. The host-zone dependency is real, but a reader cannot reproduce the matrix reliably with the documented command. Run the comparison under explicit `TZ=UTC` and `TZ=Europe/Madrid` settings and record both results. The two headline `rrule-temporal` failures reproduced under both settings.
- **The proposed IANA-zone validator accepts fixed offsets.** `spikes/recurrence/VERDICT.md:198` recommends `toZonedDateTimeISO(tz)` to reject non-IANA input. Passing `+01:00` succeeded and returned `timeZoneId` equal to `+01:00`. Such a stored offset cannot follow a pinned region’s DST changes. Reject offset identifiers at the validation boundary, then validate the named identifier with Temporal. Cover `+01:00`, `UTC`, and `Europe/Madrid`.

## What I verified

I inspected `git diff origin/main...HEAD`, the task brief, REPORT, VERDICT, and the governing project documents. From `spikes/recurrence`, `pnpm install --frozen-lockfile` succeeded, `pnpm typecheck` exited zero, and `pnpm test` passed **100/100 tests across two files** on Node `v26.12.1`. `git diff --check origin/main...HEAD` passed, and the tracked checkout remained clean.

`pnpm eval` produced these results with the locked dependencies:

| Case | `rrule-temporal@2.3.1` | Proposed engine |
|---|---|---|
| Explicit `BYMONTHDAY=31`, starting Jan 31, 2026 | Jan 31, Mar 31, May 31, Jul 31 | Jan 31, Feb 28, Mar 31, Apr 30 |
| Madrid spring gap, Mar 29 at 02:30 | Second occurrence **Mar 30 `00:30Z`** | **Mar 29 `01:30Z`**, 03:30 local |
| New York spring gap, Mar 8 at 02:30 | Second occurrence **Mar 9 `06:30Z`** | **Mar 8 `07:30Z`**, 03:30 local |
| Madrid fall overlap, Oct 25 at 02:30 | `00:30Z`, first instant | `00:30Z`, first instant |
| Timed daily rule through `UNTIL=20260303` | Three occurrences, including Mar 3 | Advanced to Mar 3 inclusively |

Independent Node probes confirmed that the library’s **implicit** monthly day with `RSCALE=GREGORIAN;SKIP=BACKWARD` does clamp, as does its `BYMONTHDAY=28,29,30,31;BYSETPOS=-1` workaround. The proposed parser explicitly rejects `BYSETPOS`. Its ordinal `BYDAY` forms cover the brief’s Nth and last named weekday, so general `BYSETPOS` support is outside the stated MVP requirement.

The fixed-clock suite covers daily, selected-weekday weekly, ordinal monthly and yearly intervals, leap-year clamping, overdue `COUNT` consumption, all-day versus timed cutoffs, completion-based repeat preserving wall time, floating and pinned zones, and both reminder forms. The native and polyfill evals both returned `2026-03-29T01:00:00Z` for the Madrid gap reminder. On Node 24, `typeof Temporal` was `undefined` by default and `object` with `--harmony-temporal`. Preloading `temporal-polyfill/global` also passed the full suite. I did not independently remeasure bundle sizes or run browsers.

VERDICT: CHANGES_REQUESTED