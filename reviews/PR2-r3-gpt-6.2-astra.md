# Review round 3 of PR #2 by GPT-6

**One important finding remains.** The new yearly interval cap works for create/update validation, but `nextOccurrence` applies it to stored rules before it can return an ended result. The suite passes because it now expects the exact round-2 regression inputs to throw.

## Findings

**IMPORTANT — Previously accepted yearly rules can still fail on complete or skip.** `spikes/recurrence/src/recurrence.ts:287` calls the parser with the new cap from `spikes/recurrence/src/rrule.ts:366`. Starting on `2026-02-01` with zero consumed positions, I reproduced `RRuleParseError` for `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2` in due mode and `FREQ=YEARLY;INTERVAL=300;COUNT=5` in both modes. The brief requires `ended/count` with one consumed position. The test at `spikes/recurrence/test/recurrence.test.ts:752` explicitly expects rejection. Keep the 200-year cap for new and edited rules. Give completion a parsing path for previously valid stored intervals through 999, then apply the existing count, cutoff, and horizon logic. Test the literal stored strings through `nextOccurrence`.

**MINOR — A negative horizon silently ends a valid series.** `spikes/recurrence/src/recurrence.ts:286` accepts the new public `horizonYears` option without validation. With `FREQ=DAILY` and `{ horizonYears: -1 }`, both repeat modes returned `ended/exhausted` with one consumed position. A caller could persist that result as a genuine series end. Validate the option as a non-negative safe integer before consuming a position, and use the same check in the exported search helpers. Add a regression asserting a validation error in both modes.

## Round 2 findings and fix brief

| Brief item and previous findings | Status and evidence |
|---|---|
| 1 · GPT 1 / Claude M2 · exhaustion, interval cap, create/update helper | **Partially resolved.** In-range searches end with `count` or `exhausted`, and preview retains the typed error. `assertHasOccurrence` rejects the four-year February fifth-Sunday rule anchored in 2027. The parser enforces yearly `1..200`, and the verdict distinguishes create/update errors from completion outcomes. The literal 300- and 400-year completion regressions remain open as described above. |
| 2 · GPT 2 · implicit editor presets | **Resolved.** Monthly and yearly presets emit `RSCALE=GREGORIAN;SKIP=BACKWARD` without anchor metadata. Public-API tests advance January 31 to February 28 and February 29, 2028 to February 28, 2029. |
| 3 · Claude M1 · timed reminder when the due time falls in a gap | **Resolved.** The reminder resolves the earlier civil date at the original wall time, then subtracts remaining minutes. Madrid March 29 at 02:30 with a 1,440-minute offset yields March 28 at `01:30Z`. The 1,470-minute test yields `01:00Z`. `DECISIONS.md` records that order. |
| 4 · Claude M3 · zone identifiers | **Resolved.** Tests confirm `europe/madrid` becomes `Europe/Madrid`, pinned results carry the corrected casing, and both signs of `Etc/GMT±N` are rejected, including zero and mixed-case inputs. |
| 5 · GPT 3 / Claude M4 · completion allowlist and month arithmetic | **Resolved.** Parsing records explicit part presence. Completion rejects `WKST=MO`, `WKST=SU`, `RSCALE`, `SKIP`, and `BY*`. The decision and verdict document constrained month arithmetic for plain intervals, including January 31 plus one month yielding February 28. |
| 6 · GPT 4 · Temporal source label | **Resolved.** Node 26 reported `native`. Stock Node 24 and Node 24 with `--import=temporal-polyfill/global` both reported `polyfill`. The classifier test also covers an unknown pre-existing implementation. |
| 7 · GPT 5 · interoperability claim | **Resolved.** `spikes/recurrence/VERDICT.md` §4 limits the claim to missing month-day handling and explains that timed calendar export must translate the inclusive civil `UNTIL` for its `DTSTART`. |
| Decision record, report, and commit structure | **Delivered, with one inaccurate completion claim.** The four Conventional Commits update the engine, tests, verdict, decisions, and the report’s seven-item traceability table. The report discloses the substituted in-range tests, but its statement that all seven items were addressed needs correction alongside item 1. |

## Round 1 findings and brief decisions

| Previous finding or decision | Status and evidence |
|---|---|
| Claude I1 / decision 2 · completion-based intervals | **Resolved.** Selector-bearing rules are rejected. Plain intervals advance from the civil completion date, including the tested early completion that moves a December 20 due date to December 12. |
| Claude I2 / decision 1 · stored clamping semantics | **Resolved.** Due-based iteration omits missing days by default and clamps under `SKIP=BACKWARD`. The preset and export fixes above close the remaining round-2 gaps. |
| GPT I1 · bounded series with an empty final period | **Partially resolved.** In-range `UNTIL` and `COUNT` cases end with the appropriate reason. The previously accepted 400-year `UNTIL` example also encounters the stricter parser before cutoff evaluation. The important finding covers the shared cause. |
| GPT I2 · yearly `BYMONTHDAY` without `BYMONTH` | **Resolved.** The yearly iterator expands all twelve months. The public-API regression advances January 1 to February 1. |
| GPT I3 / Claude M1 · negative month days | **Resolved.** The parser permits `-1` and rejects unsupported negative indices. Tests cover omitted dates consuming no `COUNT` positions. |
| Claude M2 · parser bounds and unbounded searches | **Resolved for the original search defect.** Interval, count, and cutoff bounds are enforced. Unsatisfiable preview searches produce `RecurrenceExhaustedError`. Stored-rule completion is covered separately above. |
| Claude M3 · misleading `UNTIL` error | **Resolved.** The parser handles calendar `RangeError` and propagates other exceptions. The injected-error regression passes. |
| Claude M4 / decision 3 · pinned completion zone | **Resolved.** The pinned-task test takes the completion day in the profile zone and schedules January 14 at 09:00 in New York. |
| Claude M5 / decision 4 · civil-day reminders | **Resolved.** Whole days use civil arithmetic and remaining minutes use elapsed time. Tests cover both DST transitions and the due-time gap. |
| Claude M6 / decision 5 / GPT bootstrap finding | **Resolved.** The verdict targets Node 26 with guarded polyfill fallback. Tests and evals ran on stock Node 24 without an experimental flag or manual preload. |
| Claude M7 / GPT environment-dependent matrix | **Resolved.** All four runtime/zone evals labeled the floating-UTC library’s DST rows `NOT COMPARABLE`. |
| GPT fixed-offset validation | **Resolved.** The tested validator rejects numeric offsets and `Z`, accepts `UTC` and regional names, and now also rejects the specified fixed-offset aliases. |
| Round-1 report and decisions | **Delivered.** The report retains the fix table and test references, and `DECISIONS.md` records all five earlier decisions. |

## Verification

- Reviewed the four commits in `180bdf7..230b53e` against the prior reviews, fix brief, task brief, and governing documents. `git diff --check` passed for the round and for `origin/main...HEAD`.
- `pnpm install --frozen-lockfile` succeeded. `pnpm typecheck` passed on Node `26.12.1` and `24.22.3`. `pnpm test` passed **202/202 on each runtime**.
- `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval` passed all five proposed-engine cases on both runtimes. `rrule-temporal` skipped short months for explicit day 31 and dropped the spring-gap occurrence in both Madrid and New York. All four parity checks agreed.
- Built the public engine entry point as minified ESM with Rolldown. The spike has no package build script. Independent public-API probes reproduced both findings.
- All commands finished in the foreground. No exit 139 occurred. The checkout remained clean, with no commit or push.

VERDICT: CHANGES_REQUESTED