# Review round 4 of PR #2 by GPT-6 Codex

The literal stored-rule regressions now pass. One important issue remains in create/update validation. The same 300-year rule is rejected or accepted depending on which documented input form the caller passes to `assertHasOccurrence`.

## New findings

**IMPORTANT — The parsed-object overload bypasses the create/update interval cap.** `spikes/recurrence/src/rrule.ts:1082` strictly parses string inputs but trusts a `ParsedRRule` object. From `2026-02-01`, I reproduced an `RRuleParseError` for `assertHasOccurrence('FREQ=YEARLY;INTERVAL=300;COUNT=5', anchor)`. Passing the result of `parseRRule` in stored mode for that same string made `assertHasOccurrence` return successfully. The anchor itself satisfies the occurrence search, so the search cannot enforce the interval cap. Apply the strict per-frequency interval check to parsed inputs before searching. Add a regression for both input forms and retain the passing stored-completion tests.

**MINOR — A valid positive horizon can still produce a raw Temporal error.** `spikes/recurrence/src/rrule.ts:867` and `spikes/recurrence/src/recurrence.ts:368` add the full horizon to a date. I reproduced a `RangeError` on the first iterator step for `FREQ=DAILY` from `2026-02-01` with `horizonYears: 1000000`, even though the anchor is an immediate match. Bound the computed horizon end to Temporal’s representable date range, or reject an unrepresentable horizon with `RecurrenceValidationError` before searching. Cover both search and completion.

## Round 3 findings and fix brief

| Item | Status and evidence |
|---|---|
| 1. Stored intervals and strict create/update validation | **Partially resolved.** The literal 400-year fifth-Monday rule ends with `count` in due mode. The literal 300-year rule ends with `count` in both modes. Each consumes one position. The default parser retains the 200-year cap, and `DECISIONS.md` records the stored-rule policy. The parsed-object create/update bypass remains open. See `spikes/recurrence/test/recurrence.test.ts:765` and `:784`. |
| 2. Invalid horizons | **Resolved for the reported inputs.** `validateHorizonYears` rejects zero, negatives, fractions, non-finite values and unsafe integers. Both completion modes validate before consuming a position. Both exported search helpers validate at entry. Regressions pass at `spikes/recurrence/test/recurrence.test.ts:844` and `spikes/recurrence/test/rrule.test.ts:317`. The representable-date issue above concerns an accepted integer. |
| 3. Zone identifiers | **Resolved.** `DECISIONS.md:125` and `spikes/recurrence/VERDICT.md:238` specify case normalization, explain that `US/Eastern` stays `US/Eastern`, and defer primary-ID resolution and the listed UTC aliases to `packages/core`. |
| 4. Native Temporal classification | **Resolved.** `spikes/recurrence/VERDICT.md:53` calls the classification a heuristic and gives bound polyfill wrappers as a concrete false positive. |
| 5. Required rule-part presence | **Resolved.** `spikes/recurrence/src/rrule.ts:93` requires `presentParts`. The parser and editor construction paths supply it, the completion validator reads it unconditionally, and typecheck passes. |
| Documentation, report and commits | **Delivered.** The two Conventional Commits update the engine, tests, verdict, decision record and report. The report includes the requested round-3 item/change/test table and runtime evidence. Its create/update claim needs the parsed-object qualification above. |

## Round 2 findings and brief

| Previous finding or brief item | Status and evidence |
|---|---|
| GPT 1 / Claude M2 — exhaustion, yearly cap and create/update search | **Stored completion resolved.** The exact bounded rules now end cleanly. Unbounded completion can return `ended/exhausted`, and preview retains the typed exhaustion error. The strict create/update helper remains partially resolved as described above. |
| GPT 2 — implicit editor presets | **Resolved.** Monthly and yearly presets emit `SKIP=BACKWARD` without anchor metadata. Public-API tests advance January 31 to February 28 and leap day to February 28 the following year. |
| Claude M1 — reminder for a due time inside a DST gap | **Resolved.** The engine resolves the earlier civil date at the original wall time before subtracting remaining minutes. Madrid’s March 29 02:30 case yields March 28 `01:30Z` at 1,440 minutes and `01:00Z` at 1,470 minutes. |
| Claude M3 — zone casing and fixed-offset aliases | **Resolved.** Validation returns `Europe/Madrid` for lowercase input, propagates that casing to pinned results and rejects both signs of `Etc/GMT±N`. |
| GPT 3 / Claude M4 — completion allowlist and month arithmetic | **Resolved.** Explicit `WKST`, `RSCALE`, `SKIP` and `BY*` parts are rejected in completion mode, including explicit defaults. The decision and verdict document constrained plain-interval arithmetic, including January 31 plus one month. |
| GPT 4 — preloaded polyfill label | **Resolved.** The classifier recognizes the known polyfill and distinguishes unknown pre-existing implementations. The verdict now documents the heuristic’s limit. |
| GPT 5 — calendar interoperability | **Resolved.** The verdict limits the stored-rule interoperability claim to missing month days and explains the translation required for a timed calendar export with an inclusive civil `UNTIL`. |
| Decision record and report | **Delivered.** The seven-item round-2 table remains in the report. Round 3 added the literal stored-rule tests that the earlier substitutes did not exercise. |

## Round 1 findings and brief

| Previous finding or decision | Status and evidence |
|---|---|
| Claude I1 / decision 2 — completion-based intervals | **Resolved.** Plain intervals advance from the civil completion date, including early completion. Selector-bearing completion rules fail validation. |
| Claude I2 / decision 1 — stored day-clamping semantics | **Resolved.** Due-based iteration omits missing days by default. Editor rules encode clamping explicitly with `RSCALE=GREGORIAN;SKIP=BACKWARD`. |
| GPT I1 — inclusive `UNTIL` with an empty final period | **Resolved.** The literal 400-year fifth-Monday rule with `UNTIL=20260228` now reaches cutoff handling and ends with `until` after one consumed position. The regression is at `spikes/recurrence/test/recurrence.test.ts:561`. |
| GPT I2 — yearly `BYMONTHDAY` expansion | **Resolved.** Without `BYMONTH`, the iterator searches all twelve months. The public-API test advances January 1 to February 1. |
| GPT I3 / Claude M1 — phantom negative month days | **Resolved.** The supported negative selector is `-1`. The parser rejects `-31`, and omitted dates consume no `COUNT` position. |
| Claude M2 — parser bounds and impossible searches | **Resolved for the original cases.** The strict parser bounds interval, count and cutoff. Impossible default-horizon previews raise `RecurrenceExhaustedError`. The two new findings identify separate public-input paths. |
| Claude M3 — misleading `UNTIL` errors | **Resolved.** Calendar `RangeError` is handled locally, and the injected unrelated exception propagates in the regression test. |
| Claude M4 / decision 3 — pinned completion zone | **Resolved.** The completion day comes from the profile zone. The next pinned occurrence retains its scheduled New York wall time. |
| Claude M5 / decision 4 — civil-day reminders | **Resolved.** Whole days use civil arithmetic and remaining minutes use elapsed time. The suite covers both DST transitions and a due time inside the spring gap. |
| Claude M6 / GPT bootstrap finding / decision 5 — runtime support | **Resolved.** The verdict specifies Node 26 and a guarded polyfill fallback. The full suite passed on stock Node 24 without a flag or manual preload. |
| Claude M7 / GPT candidate-matrix finding — floating-UTC scoring | **Resolved.** Both requested environment runs marked the floating-UTC library’s DST rows `NOT COMPARABLE`. |
| GPT fixed-offset validation | **Resolved.** Numeric offsets and `Z` are rejected. `UTC` and regional IANA names are accepted. |
| Round-1 report and decisions | **Delivered.** The report retains its fix table and test references, and the recurrence decision record preserves all five decisions. |

## Verification

- Reviewed `ecf69d8..771abae`, the PR diff against `origin/main`, all six prior reviews, the fix brief, the governing documents and the recurrence task brief. `git diff --check` passed for both ranges.
- `pnpm install --frozen-lockfile` and `pnpm typecheck` passed in the standalone spike. `pnpm test` passed **205/205** on each of Node **26.12.1** and **24.22.3**.
- `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval` passed all five scored cases for the proposed engine on Node 26. Both runs reproduced the candidate’s explicit day-31 and spring-gap failures.
- Built the public entry point as ESM with Rolldown. The spike has no package build script. Independent public-API probes reproduced both new findings.
- All commands finished in the foreground. No exit 139 occurred. The checkout remained clean, with no commit or push.

VERDICT: CHANGES_REQUESTED