# Review round 4 of PR #2 by Claude Opus 5.5

## Summary

Fix round 3 has two commits: `dc01268` (code) and `771abae` (docs). Together they implement all five brief items and resolve the open findings from both round-3 reviews.

- **Stored-rule leniency:** a new `mode: 'stored'` parse path is used only by `nextOccurrence`. The literal 300-year and 400-year regressions now end the series through `nextOccurrence` instead of throwing. Create and update validation still use the 200-year cap.
- **`horizonYears`:** now validated eagerly in all three entry points.
- **Docs:** the zone-id and Temporal-classifier wording is now accurate.
- **`presentParts`:** now required.

Results:
- **Typecheck:** clean.
- **Tests:** 205/205 pass on Node 26.12.1 (native Temporal) and on Node 24.22.3 (polyfill).
- **Evals:** they reproduce the recorded matrix.

I found no regressions. Two new minor points are listed below; neither blocks the spike.

## Status of previous findings and brief items

| Item | Status | Evidence |
|---|---|---|
| **Brief 1 / GPT r3 IMPORTANT**: stored rules with an interval above the strict cap must end through `nextOccurrence` | **Resolved** | See the breakdown below this table. |
| **Brief 2 / GPT r3 MINOR**: validate `horizonYears` | **Resolved** | See the breakdown below this table. |
| **Brief 3 / Claude r3 M1**: zone ids are case-normalized and links are not resolved; resolution deferred | **Resolved** | The JSDoc at `recurrence.ts:139-148` and `resolveEffectiveZone` are updated. DECISIONS ("Regional IANA time zones (case-normalized; link resolution deferred)") and VERDICT (matrix row and integration note) now say "case-normalized, not link-resolved". They record link → primary-id resolution and the mapping of `Etc/UTC`/`GMT`/`UCT`/`Universal`/`Etc/GMT0` to `UTC` as a `packages/core` follow-up. Nothing was implemented, as the brief required. The test at `recurrence.test.ts:1221-1222` pins `US/Eastern` and `us/eastern` → `US/Eastern`. |
| **Brief 4 / Claude r3 M2**: soften the "native only when…" sentence | **Resolved** | `VERDICT.md:53` now says "heuristically" and names the `.bind()`-wrapper false positive. There is no code change, as the brief allowed. |
| **Brief 5 / Claude r3 nit**: `presentParts` required | **Resolved** | See the breakdown below this table. |
| Brief: DECISIONS section, VERDICT, REPORT "Fix round 3" table | **Resolved** | See the breakdown below this table. |
| Round-1 and round-2 findings | **Still resolved** | The suite still covers them (205 tests, a superset of round 3's 202). The eval output is unchanged: the hand-written engine passes all five scored cases, and `rrule-temporal` and `rrule` produce the same FAIL and NOT COMPARABLE rows under both `TZ` settings. |

**Brief 1 breakdown:**
- **Stored parse path:** `rrule.ts:313,394` uses `MAX_RRULE_INTERVAL` (999) for every FREQ when `mode === 'stored'`. `recurrence.ts:292` is the only caller that passes `{ mode: 'stored' }` (checked with grep).
- **Literal regressions, from my probes and the tests at `recurrence.test.ts:758-842`:**
  - `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2` from 2026-02-01, due mode: `ended/count`, `occurrenceCount 1`.
  - `FREQ=YEARLY;INTERVAL=300;COUNT=5`: `ended/count` in both modes.
  - Unbounded `INTERVAL=300`: `ended/exhausted` in both modes.
  - `…INTERVAL=400…;UNTIL=20260228`: `ended/until`.
- **Strict path unchanged:** default `parseRRule` and `assertHasOccurrence` still reject 300 and 400 (`rrule.test.ts:84-85`, `recurrence.test.ts:817-823`).
- **Still throws `RRuleParseError`:** malformed syntax and `INTERVAL=1000`.
- **Extra probes, all `ended/exhausted` with no throw:**
  - `YEARLY;INTERVAL=999` in both modes.
  - `YEARLY;INTERVAL=999;BYMONTH=2;BYDAY=5MO`.
  - A pinned timed `YEARLY;INTERVAL=250`.
- **`MONTHLY;INTERVAL=999`:** correctly gives `2109-05-01`.
- **Documentation:** the principle is in DECISIONS and in the VERDICT integration notes.

**Brief 2 breakdown:**
- `validateHorizonYears` (`rrule.ts:296-303`) rejects:
  - `0`, `-1`, `1.5`, `NaN`, `Infinity` and `MAX_SAFE_INTEGER+1`.
  - The string `'5'`, which I probed.
- It is called:
  - before the COUNT early return in `nextOccurrence` (`recurrence.ts:291`);
  - eagerly in `iterateCivilDates`, which is now a plain function wrapping `iterateCivilDatesImpl`, so the error is thrown at call time rather than on the first `next()`;
  - in `assertHasOccurrence` (`rrule.ts:1081`).
- Tests cover both modes, including `COUNT=1` (`recurrence.test.ts:844-873`, `rrule.test.ts:317-346`).

**Brief 5 breakdown:**
- The field is now required at `rrule.ts:93`.
- The optional guard was removed in `validateRepeatFromRule`.
- `buildEditorRRule` builds `presentParts` through `derivePresentParts`. The presets still round-trip: `yearly` → `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY`, and `weekly` → `FREQ=WEEKLY`.
- Typecheck is clean.

**Docs breakdown:**
- **DECISIONS:** the "Recurrence engine (P0-S1 review)" bullets are updated.
- **VERDICT:**
  - The API sketch shows `ParseRRuleMode`/`ParseRRuleOptions` and the required `presentParts`.
  - Counts are 205.
  - The bundle size is updated to 18.6 kB.
- **REPORT:**
  - The Fix round 3 table maps each item to its change and named tests.
  - The Fix round 2 intro no longer claims that all items were completed.
- **Hygiene:** no absolute paths, `file://` links, emails or IPs in the added lines.

## BLOCKING

None.

## IMPORTANT

None.

## MINOR

### M1. A very large `horizonYears` passes validation, then fails with a raw Temporal `RangeError`
- **Where:** `spikes/recurrence/src/rrule.ts:296-303`, used by `recurrence.ts:291` and `rrule.ts:851,1081`.
- **What happens:** `{ horizonYears: 300000 }` is a positive safe integer, so it is accepted. Then `anchor.add({ years })` throws `RangeError: Date is not within ISO date time limits`, in both `nextOccurrence` modes and in `iterateCivilDates`. It should be a `RecurrenceValidationError`.
- **Impact:** low. This is an internal option, not stored or user data.
- **Fix:** add an upper bound, for example `horizonYears <= 1000` (any value well inside Temporal's ±275760-year range), and add one more case to the existing invalid-horizon tests.

### M2. `assertHasOccurrence` does not re-check the strict interval cap when given a pre-parsed rule
- **Where:** `spikes/recurrence/src/rrule.ts:1082`.
- **What happens:** `assertHasOccurrence(parseRRule('FREQ=YEARLY;INTERVAL=400', { mode: 'stored' }), 2026-01-01)` returns without error, because the anchor itself is an occurrence. Create/update validation therefore depends on the caller passing a string or a strictly parsed rule.
- **Fix:** do one of these in `packages/core`:
  - in `assertHasOccurrence`, enforce `rule.interval <= MAX_RRULE_INTERVAL_BY_FREQ[rule.freq]` (throwing `RRuleParseError`) even for `ParsedRRule` input; or
  - document that it must receive a string or a default-mode parse result.
- **Note:** `parseRRule` with an unknown `mode` falls back to strict, which is the safe default.

## What I verified

| Command / check | Result |
|---|---|
| `git log ecf69d8..HEAD` and the full diff of `src/`, `test/`, DECISIONS, VERDICT and REPORT | 2 Conventional Commits, 8 files. Reviewed against both round-3 reviews and the fix brief. |
| `pnpm install --frozen-lockfile` (pnpm 12.15.0) | OK |
| `pnpm typecheck`, Node 26.12.1 | exit 0 |
| `pnpm test`, Node 26.12.1 (native) | **205/205 passed** (2 files) |
| `pnpm test`, Node 24.22.3 (`nix shell nixpkgs#nodejs_24`) | **205/205 passed** |
| `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval`, Node 26 | Exit 0, `Temporal=native`, `identical = true`, matrix unchanged from VERDICT and REPORT |
| `node src/eval-candidates.ts`, Node 24 | `Temporal=polyfill`, `identical = true` |
| Scratch public-API probes, run from a temp dir outside the repo and then deleted | Every case cited above: the literal 300/400 regressions, INTERVAL 999 in YEARLY and MONTHLY, `UNTIL` with a large interval, pinned timed `INTERVAL=250`, invalid and huge `horizonYears`, stored-parsed `assertHasOccurrence`, unknown `mode`, preset round-trips, `presentParts`. |
| `git diff --check origin/main...HEAD` | clean |
| Added lines grepped for absolute paths, `file://`, emails and IPs | none |
| Working tree after review | clean; no tracked files modified |

No Node segfaults occurred.

VERDICT: APPROVE
