# Review round 2 of PR #2 by GPT-6

All 176 tests pass on both Node versions. Two cases outside the suite still affect users: completing a finite series can throw, and the editor can store an implicit monthly or yearly rule that skips a required due date.

## Findings

1. **IMPORTANT — A `COUNT`-bounded series with no remaining match still throws.** `spikes/recurrence/src/recurrence.ts:332` and `spikes/recurrence/src/rrule.ts:935`. From `2026-02-01`, I completed `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2`. The result was `RecurrenceExhaustedError`. Every candidate February repeats the same Gregorian calendar, so there is no second position. The `ended/count` fallback at `recurrence.ts:389` is unreachable when the iterator throws. Detect when the rule has no remaining positions, return `ended/count` with one consumed position, and add this case beside the passing `UNTIL` regression. Keep the horizon error for searches that reach the cap without establishing exhaustion.

2. **IMPORTANT — The implicit editor presets can silently lose clamping.** `spikes/recurrence/src/rrule.ts:456` and `spikes/recurrence/src/rrule.ts:470`. The public types allow `{ preset: 'monthly' }` and `{ preset: 'yearly' }` without an anchor. I passed their output to `nextOccurrence`. A January 31 monthly task advanced to March 31, and a February 29, 2028 yearly task advanced to February 29, 2032. Both should advance to February 28 in the next period. Require the series start for these presets, or emit `SKIP=BACKWARD` unconditionally for implicit monthly and yearly editor rules. Test both presets through `nextOccurrence`.

3. **MINOR — Completion-mode validation accepts rule parts outside the decided plain-interval form.** `spikes/recurrence/src/recurrence.ts:161`. I verified that both `FREQ=WEEKLY;WKST=SU` and `RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY` pass completion-mode validation. The latter is especially misleading because completion arithmetic ignores `SKIP`. Preserve explicit rule-part presence during parsing and enforce the decision’s allowlist of `FREQ`, `INTERVAL`, `COUNT`, and `UNTIL`.

4. **MINOR — A preloaded polyfill is reported as native.** `spikes/recurrence/src/ensure-temporal.ts:6`. On Node 24, `node --import=temporal-polyfill/global src/eval-candidates.ts` printed `Temporal=native` and described its comparison as native-versus-polyfill. The presence check establishes only that Temporal was already available. Identify the known polyfill or label an unverified pre-existing implementation `pre-existing`. Add the preload command to the label check.

5. **MINOR — The interoperability claim extends beyond day clamping.** `spikes/recurrence/VERDICT.md:101`. The revised text says a standards-compliant calendar consumer reads the stored strings with “the exact same semantics.” The spike’s own matrix shows that its timed daily rule with civil `UNTIL=20260303` includes March 3, while a candidate drops that occurrence. RFC 7529 resolves the representation of missing month days. Narrow the claim to that behavior and document that a timed `.ics` export must translate the inclusive civil cutoff for its `DTSTART`.

## Round 1 findings and fix brief

| Previous finding or brief item | Status and evidence |
|---|---|
| Claude I1 · decision 2 · completion-based intervals | **Original defect resolved; brief partially resolved.** `nextOccurrence` rejects all reviewed `BY*` combinations with typed errors and advances directly from the completion date. The early-completion test moves December 20 to December 12 when completed December 11. Finding 3 covers the remaining validation gap. |
| Claude I2 · decision 1 · stored clamping semantics | **Partially resolved.** The parser defaults to `OMIT`, rejects unsupported scales and skip modes, and clamps only with `BACKWARD` during due-based iteration. The explicit day-31 preset emits the requested canonical form. Findings 2 and 5 cover the implicit presets and export wording. |
| GPT I1 · finite series with an empty final period | **`UNTIL` resolved; `COUNT` unresolved.** The exact 400-year `UNTIL=20260228` regression returned `ended/until` with one consumed position. Replacing the cutoff with `COUNT=2` reproduced finding 1. |
| GPT I2 · yearly `BYMONTHDAY` without `BYMONTH` | **Resolved.** Yearly iteration expands all twelve months. The public-API tests advance January 1 to February 1 and cover a two-year interval. |
| GPT I3 / Claude M1 · negative month days | **Resolved.** Parsing accepts `-1` and rejects `-2`, `-31`, and `-30,-29`. The `COUNT` tests confirm that omitted dates consume no positions. |
| Claude M2 · parser bounds and search horizon | **Resolved for the requested unbounded case.** The parser enforces interval `1..999`, count `1..10000`, and cutoff year `<=2200`. The unsatisfiable four-year February rule from 2027 raises typed `RecurrenceExhaustedError` at the horizon. |
| Claude M3 · misleading `UNTIL` parse errors | **Resolved.** `parseUntilCivilDate` converts only `RangeError`. The test that injects a different exception passes. |
| Claude M4 · decision 3 · pinned completion zone | **Resolved.** The pinned-task test takes the civil date in Madrid and schedules the next occurrence for January 14 at 09:00 in New York. |
| Claude M5 · decision 4 · timed reminders | **Resolved.** The implementation subtracts whole calendar days before exact remaining minutes. Madrid tests cover both DST transitions, including one-day and 90-minute offsets. |
| Claude M6 · decision 5 · server runtime | **Resolved.** The decision and verdict target native Temporal on Node 26 or later and specify the guarded global import as the sole fallback. Both runtime paths passed. |
| GPT minor · eval and Vitest bootstrap | **Bootstrap resolved; labeling partially resolved.** Stock Node 24 runs both entry points without a preload. Finding 4 reproduces the remaining label error. |
| GPT minor · fixed-offset zone validation | **Resolved.** The validator is wired into recurrence and reminders. Tests reject `+01:00` and accept `UTC` and `Europe/Madrid`. |
| GPT minor / Claude M7 · two-zone matrix and floating-UTC scoring | **Resolved.** The verdict records both environments. All four eval runs labeled the three `rrule` DST rows `NOT COMPARABLE` and reproduced the zone-dependent output. |
| Decision record, report, and commit structure | **Delivered.** `DECISIONS.md` records all five decisions. The report’s “Fix round 1” section maps changes to files and named tests and records command results. The fix is split into four Conventional Commits. The report’s blanket resolution claim should be updated alongside findings 1–4. |

## Verification

- Reviewed `origin/main...HEAD` and the four fix commits in `07c2ba4..7da961d` against both prior reviews, the arbitration, the task brief, and the governing project documents. `git diff --check` passed for both ranges.
- `pnpm install --frozen-lockfile` succeeded. `pnpm typecheck` passed on Node `26.12.1` and `24.22.3`. `pnpm test` passed **176/176 across two files on each runtime**.
- `pnpm eval` exited zero under both `TZ=UTC` and `TZ=Europe/Madrid` on each runtime. The proposed engine passed all five scored cases. `rrule-temporal` skipped short months for explicit day 31 and dropped the spring-gap occurrence in both Madrid and New York.
- Built the public engine entry point in memory with Rolldown. The minified ESM bundle was 17,371 bytes, or 5,178 bytes gzipped. The spike defines no separate build script.
- All commands finished in the foreground. No exit 139 occurred. The tracked checkout remained clean. I made no commit or push.

VERDICT: CHANGES_REQUESTED