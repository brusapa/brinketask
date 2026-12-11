# Review round 5 of PR #2 by Claude Opus 5.5

## Summary

This round adds two commits since the round-4 review commit `621ce4d`:

- `625bf9a`: the code and test changes.
- `0ccad6d`: updates to the VERDICT, DECISIONS and REPORT documents.

Together they implement both items in the round-4 fix brief:

1. **Interval cap for pre-parsed rules.** `assertHasOccurrence` now applies the strict per-frequency interval cap to `ParsedRRule` inputs as well as strings.
2. **Upper bound on `horizonYears`.** It is now limited to `1..1000` and exported as `MAX_HORIZON_YEARS`.

Stored-rule completion is unchanged: `nextOccurrence` still uses the lenient parser and still ends long-interval series cleanly instead of throwing.

Results:

- **Typecheck:** clean.
- **Tests:** 206/206 pass on Node 26.12.1 (native Temporal) and on Node 24.22.3 (polyfill).
- **Evals:** both `TZ` runs reproduce the recorded matrix.

I found no regressions. There is one new minor point, and it does not block the PR.

## Status of previous findings and brief items

| Item | Status | Evidence |
|---|---|---|
| **Brief 1 / GPT r4 IMPORTANT / Claude r4 M2**: `assertHasOccurrence` must enforce the strict interval cap for `ParsedRRule` inputs | **Resolved** | The check is at `spikes/recurrence/src/rrule.ts:1090-1099`. It enforces `1 <= interval <= MAX_RRULE_INTERVAL_BY_FREQ[freq]` and throws `RRuleParseError`. It runs on the parsed result for both input forms, before the occurrence search. My probes from 2026-02-01: see the first list below this table. |
| Brief 1: stored-mode completion tests still pass | **Resolved** | `nextOccurrence` never calls `assertHasOccurrence` (checked with grep). The stored parse path at `rrule.ts:399` is unchanged. Two existing tests still end in `ended/count` and `ended/exhausted`: the literal 300-year and 400-year regressions at `recurrence.test.ts:758-842`. A probe of `FREQ=YEARLY;INTERVAL=300` with `horizonYears: 1000` returns `next`, giving 2326-02-01 in both modes. That is the expected lenient behaviour. |
| **Brief 2 / GPT r4 MINOR / Claude r4 M1**: bound `horizonYears` to `1..1000` | **Resolved** | `validateHorizonYears` (`rrule.ts:298-305`) rejects values above `MAX_HORIZON_YEARS`, which is 1000. It runs before any Temporal arithmetic. My probes: see the second list below this table. |
| Brief: REPORT "Fix round 4" table, plus VERDICT and DECISIONS updated where the API changed | **Resolved** | **REPORT:** the table maps each item to its change and named tests, and gives evidence for Node 26 and Node 24. **DECISIONS:** the bullet on horizon bounds and create/update validation now states both rules. **VERDICT:** the API sketch and integration notes are updated, and so are the test counts (206) and the bundle size (18.8 kB / 5.6 kB). |
| Round-1 to round-3 findings, all previously resolved | **Still resolved** | They are still covered by the suite, which now has 206 tests, a superset of round 4's 205. The eval output is unchanged: the hand-written engine passes all five cases. `rrule-temporal` and `rrule` keep their FAIL and NOT COMPARABLE rows under both `TZ=UTC` and `TZ=Europe/Madrid`. |

**Brief 1 probes (all from 2026-02-01):**

- These now throw `RRuleParseError`:
  - the string `'FREQ=YEARLY;INTERVAL=300;COUNT=5'`;
  - `parseRRule(…, { mode: 'stored' })` of the same string;
  - a stored-parsed `INTERVAL=400;BYMONTH=2;BYDAY=5MO` rule;
  - hand-built objects with `interval: 0` and `interval: 1.5`.
- These are still accepted: stored-parsed `YEARLY;INTERVAL=200` and `MONTHLY;INTERVAL=999`.
- The regression tests are at `rrule.test.ts:304-330` and `recurrence.test.ts:817-827`.

**Brief 2 probes:**

- `1001` and `300000` throw `RecurrenceValidationError` from:
  - `iterateCivilDates`, at call time;
  - `nextOccurrence`, in both `due` and `completion` mode;
  - `assertHasOccurrence`.
- `1000` works in every one of those entry points.
- An impossible rule with `horizonYears: 1000` gives a typed `RecurrenceExhaustedError`, not a raw `RangeError`.
- Tests: `rrule.test.ts:345-381` and `recurrence.test.ts:847-894`.

## BLOCKING

None.

## IMPORTANT

None.

## MINOR

### M1. `assertHasOccurrence` re-checks only `interval` on a pre-parsed rule
- **Where:** `spikes/recurrence/src/rrule.ts:1090-1099`.
- **What happens:** a hand-built `ParsedRRule` is still trusted for every field except `interval`.
  - **`count: 0`:** `assertHasOccurrence({ ...parseRRule('FREQ=DAILY'), count: 0 }, 2026-02-01)` returns without error.
  - **Unknown `freq`:** if `freq` is outside `RRuleFreq`, `MAX_RRULE_INTERVAL_BY_FREQ[freq]` is `undefined`. The comparison `interval > undefined` is then `false`, so any interval passes. With `freq: 'HOURLY', interval: 5000`, the call returns without error.
- **Impact:** low. The TypeScript types already forbid these values. Rules produced by `parseRRule` in either mode always have a valid `freq` and `count`. The brief only asked for the interval cap.
- **Fix, when porting to `packages/core`:** choose one:
  - give `assertHasOccurrence` a full strict validator for `ParsedRRule` (`freq` allowlist, `count` in `1..MAX_RRULE_COUNT`, `UNTIL` year `<= MAX_RRULE_UNTIL_YEAR`, negative `BYMONTHDAY` only `-1`);
  - or, simpler, have the server always pass the raw string, and document that object input is trusted apart from `interval`.

  Also treat `maxInterval === undefined` as an error, so an unknown `freq` fails closed.
- **Cosmetic:** the two error messages differ. The string path says `INTERVAL must be in 1..200`; the object path adds `for FREQ=YEARLY`. Aligning them would help API error mapping.

## What I verified

| Command / check | Result |
|---|---|
| `git log 621ce4d..HEAD`; full diff of `src/`, `test/`, DECISIONS, VERDICT and REPORT | 2 Conventional Commits, 8 files. Reviewed against both round-4 reviews and the fix brief. |
| `pnpm install --frozen-lockfile` | OK |
| `pnpm typecheck`, Node 26.12.1 | exit 0 |
| `pnpm test`, Node 26.12.1 (native) | **206/206 passed** (2 files) |
| `pnpm test`, Node 24.22.3 (`nix shell nixpkgs#nodejs_24`) | **206/206 passed** |
| `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval`, Node 26 | Exit 0, `Temporal=native`, `identical = true`. The matrix matches VERDICT and REPORT. |
| `node src/eval-candidates.ts`, Node 24 | `Temporal=polyfill`, `identical = true` |
| Scratch public-API probe, run from a temp dir outside the repo and then deleted | Covered all the cases cited above: string vs stored-parsed 300/400/200, `MONTHLY` 999, hand-built `interval` 0/1.5, `freq`/`count` bypass, `horizonYears` 1000/1001/300000 across all entry points and both modes, impossible rule at a 1000-year horizon. |
| `git diff --check origin/main...HEAD` | clean |
| Added lines grepped for absolute paths, `file://`, emails and IPs | none |
| Working tree after review | clean; no tracked files modified |

No Node segfaults occurred.

VERDICT: APPROVE
