# Review round 5 of PR #2 by GPT-6 Codex

Both round-4 findings are resolved. Create/update validation now rejects the same oversized interval through either input form, and stored tasks with that interval still complete cleanly. The requested horizon limits pass at all three public entry points. One minor date-range edge case remains.

## New finding

**MINOR — A valid horizon can overflow near Temporal’s maximum date.** At `spikes/recurrence/src/rrule.ts:870`, the iterator adds the entire horizon before checking the first candidate. I reproduced a raw `RangeError` from `assertHasOccurrence('FREQ=DAILY', Temporal.PlainDate.from('+275000-01-01'), { horizonYears: 1000 })`, even though the anchor itself satisfies the rule. `spikes/recurrence/src/recurrence.ts:368` computes the completion horizon the same way. Cap the horizon end at the last representable civil date in both places and add a regression for an immediate match near that boundary. This requires an extreme anchor year and does not affect the dates in the fix brief.

## Round 4 findings and fix brief

| Item | Status and evidence |
|---|---|
| GPT IMPORTANT / Claude M2 · Strict interval cap on parsed inputs | **Resolved.** `spikes/recurrence/src/rrule.ts:1090` checks the interval against the frequency-specific maximum before searching. From `2026-02-01`, the literal `FREQ=YEARLY;INTERVAL=300;COUNT=5` and its stored-mode parse both throw `RRuleParseError`. Tests also reject the parsed 400-year rule and accept the 200-year boundary. Stored completion of the 300-year rule still returns `ended/count` in both modes. |
| GPT MINOR / Claude M1 · Oversized `horizonYears` | **Resolved.** `spikes/recurrence/src/rrule.ts:298` enforces `1..1000`. Tests exercise `1001` and `300000` through both `nextOccurrence` modes, `iterateCivilDates`, and `assertHasOccurrence`. All raise `RecurrenceValidationError`. At `1000`, daily completion advances to February 2 in both modes and the search helpers accept the anchor. |
| Report, API documentation, commits, and runtime evidence | **Delivered.** The report’s “Fix round 4” table maps both items to implementation and tests. The decision record and verdict describe the strict helper and bounded horizon. `625bf9a` contains the code and tests, and `0ccad6d` contains the documentation. I reproduced the reported test counts and eval results. |

## Round 3 findings and fix brief

| Item | Status and evidence |
|---|---|
| GPT IMPORTANT · Previously accepted stored intervals | **Resolved.** `nextOccurrence` uses stored-mode parsing through interval 999. The literal 400-year fifth-Monday `COUNT=2` case ends with `count` after one consumed position. The 300-year `COUNT=5` case does likewise in both modes. The unbounded counterpart ends with `exhausted`, and the cutoff case ends with `until`. |
| GPT MINOR · Invalid horizon silently consumes a position | **Resolved.** Both completion modes validate the option before consuming a position. Both search helpers validate at entry. The passing tests cover zero, negatives, fractions, non-finite numbers, and unsafe integers. |
| Claude M1 · Zone casing and IANA links | **Resolved as specified.** Tests preserve `US/Eastern` while normalizing its casing. The decision record and verdict explicitly defer primary-ID resolution and UTC-alias mapping to the core port. |
| Claude M2 · Bound functions can look native | **Resolved as specified.** `spikes/recurrence/VERDICT.md:53` describes native detection as a heuristic and identifies bound wrappers as a false positive. |
| Claude nit · Optional `presentParts` | **Resolved.** `ParsedRRule` requires `presentParts`, the parser and editor supply it, and completion validation reads it directly. Strict typechecking passes. |
| Documentation and report | **Delivered.** The round-3 table records the five items, named regressions, and runtime evidence. |

## Round 2 findings and fix brief

| Item | Status and evidence |
|---|---|
| GPT 1 / Claude M2 · Exhaustion, yearly cap, and create/update search | **Resolved.** Bounded stored completion ends with `count` or `until` as applicable. Unbounded completion can end with `exhausted`. Preview and create/update searches retain typed exhaustion. Strict yearly intervals stop at 200 for both helper input forms. |
| GPT 2 · Implicit monthly and yearly editor presets | **Resolved.** Both emit `RSCALE=GREGORIAN;SKIP=BACKWARD` without anchor metadata. Public-API tests cover January 31 advancing to February 28 and leap day advancing to February 28 the following year. |
| Claude M1 · Reminder one day before a due time inside a DST gap | **Resolved.** Reminder calculation starts from the original civil date and wall time. The Madrid March 29 02:30 case yields March 28 `01:30Z` at 1,440 minutes and `01:00Z` at 1,470 minutes. |
| Claude M3 · Zone casing and fixed-offset aliases | **Resolved.** Lowercase `europe/madrid` yields `Europe/Madrid`, pinned results retain that casing, and both signs of `Etc/GMT±N` are rejected. |
| GPT 3 / Claude M4 · Completion allowlist and month arithmetic | **Resolved.** Completion rejects explicit `WKST`, `RSCALE`, `SKIP`, and `BY*` parts, including explicit defaults. The decision record and verdict explain constrained month arithmetic for plain completion intervals. |
| GPT 4 · Preloaded polyfill label | **Resolved.** The classifier recognizes the known polyfill and distinguishes unknown pre-existing implementations. The verdict records the heuristic’s limit. |
| GPT 5 · Calendar interoperability | **Resolved.** The verdict scopes the missing-month-day compatibility claim and explains the translation needed to export an inclusive civil `UNTIL` on a timed task. |
| Documentation and report | **Delivered.** The round-2 report maps all seven items to changes and tests. Later regressions exercise the literal stored rules. |

## Round 1 findings and fix brief

| Item | Status and evidence |
|---|---|
| Claude I1 / decision 2 · Completion-based recurrence | **Resolved.** Plain intervals advance directly from the civil completion date, including early completion. Selector-bearing completion rules raise a validation error. |
| Claude I2 / decision 1 · Stored day-clamping semantics | **Resolved.** Due-based iteration omits missing days by default. Editor rules request backward clamping explicitly. The eval produced January 31, February 28, March 31, and April 30. |
| GPT I1 · Empty final period under inclusive `UNTIL` | **Resolved.** The stored 400-year fifth-Monday rule with `UNTIL=20260228` ends with `until` after one consumed position. |
| GPT I2 · Yearly `BYMONTHDAY` without `BYMONTH` | **Resolved.** The iterator expands all twelve months. The public-API regression advances January 1 to February 1. |
| GPT I3 / Claude M1 · Phantom negative month days | **Resolved.** The parser supports `-1` and rejects `-31`. Omitted dates consume no `COUNT` position. |
| Claude M2 · Parser bounds and impossible searches | **Resolved for the reported cases.** Strict parsing bounds interval, count, and cutoff year. An impossible fifth-Sunday search raises `RecurrenceExhaustedError` at the default horizon. |
| Claude M3 · Misleading `UNTIL` parse errors | **Resolved.** The parser catches calendar `RangeError`. The regression verifies that an unrelated injected exception propagates. |
| Claude M4 / decision 3 · Civil completion day for pinned tasks | **Resolved.** The pinned-task test takes the completion date in the profile zone and schedules January 14 at 09:00 in New York. |
| Claude M5 / decision 4 · Timed days-before reminders | **Resolved.** Whole days use civil arithmetic and remaining minutes use elapsed time. Tests cover both DST transitions. |
| Claude M6 / GPT bootstrap finding / decision 5 · Runtime support | **Resolved.** The verdict targets native Temporal on Node 26 with a guarded polyfill fallback. The full suite passed on stock Node 24 without a flag or manual preload. |
| Claude M7 / GPT candidate-matrix finding · Floating-UTC scoring | **Resolved.** Both eval runs marked the three `rrule` DST rows `NOT COMPARABLE`. The underlying floating-UTC values changed with the environment, as documented. |
| GPT zone-validation finding · Numeric offsets | **Resolved.** Validation rejects numeric offsets and `Z` and accepts `UTC` and regional IANA names. |
| Documentation and report | **Delivered.** The recurrence decision record preserves all five decisions, and the round-1 report ties them to implementation and tests. |

## Verification

| Command or check | Result |
|---|---|
| Git history and diff | Reviewed the PR against `origin/main` and the implementation, tests, and documentation in `621ce4d..0ccad6d`, starting at the round-4 review commit. |
| `pnpm install --frozen-lockfile` in `spikes/recurrence` | Passed with pnpm 12.9.0. |
| `pnpm typecheck` on Node 26.12.1 | Passed. The standalone spike configures TypeScript with `noEmit` and defines no separate build script. |
| `pnpm test` on Node 26.12.1 and stock Node 24.22.3 | **206/206 passed on each runtime**, across two test files. |
| `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval` on Node 26 | The proposed engine passed all five scored cases in both zones. `rrule-temporal` failed explicit day-31 clamping and both spring gaps. `rrule` failed day 31 and inclusive `UNTIL`. Native/polyfill reminder parity was `true` in both runs. |
| `git diff --check origin/main...HEAD` and `git status --short` | Both clean. All commands finished in the foreground. |

VERDICT: APPROVE