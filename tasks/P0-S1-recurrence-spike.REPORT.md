# P0-S1 — Recurrence Spike Report

Branch: `p0/spike-recurrence`
Date: 2026-12-10

## What Was Done

1. **Inspected runtime & candidate ecosystem**
   - Checked Node.js Temporal support: Node `v26.12.1` (this host) ships native unflagged `globalThis.Temporal` (`tzdata 2026e`); Node 24 LTS still gates `Temporal` behind `--harmony-temporal`. Checked browser support (Chrome/Edge 144+, Firefox 139+ native; Safari 27.3 rolling out in preview/beta) and polyfill candidates (`temporal-polyfill@1.0.9` MIT vs `@js-temporal/polyfill@0.5.1` ISC).
   - Measured minified + gzipped bundle sizes with `rolldown@1.4.0`:
     - `rrule-temporal@2.3.1`: `178.9 kB` min / `50.3 kB` gzip (`193.6 kB` / `55.4 kB` with `totext`) — statically inlines a copy of `temporal-polyfill`.
     - `rrule@2.8.1`: `44.1 kB` min / `13.1 kB` gzip.
     - `temporal-polyfill@1.0.9`: `55.3 kB` min / `18.2 kB` gzip (`57.6 kB` / `19.0 kB` for `/global`).
     - `@js-temporal/polyfill@0.5.1`: `156.2 kB` min / `44.4 kB` gzip.
     - Hand-written Temporal engine (`spikes/recurrence/src/index.ts`): **`10.3 kB` min / `3.5 kB` gzip**.

2. **Empirically tested all three candidates (`spikes/recurrence/src/eval-candidates.ts`)**
   - `rrule@2.8.1` (jkbrzt): failed Day 31 clamping, failed DST (`Europe/Madrid` & `America/New_York` corrupted by host local TZ), failed inclusive `UNTIL=YYYYMMDD` on timed tasks, uses legacy `Date` (violates `SPEC-MVP.md` §3), unmaintained since Nov 2023.
   - `rrule-temporal@2.3.1`: failed DST spring-forward out of the box (omits `2026-03-29 02:30` `Europe/Madrid` and `2026-03-08 02:30` `America/New_York` instead of shifting to `03:30` with `disambiguation: 'compatible'`), and failed Day 31 clamping when explicit `BYMONTHDAY=31` is paired with RFC 7529 `RSCALE=GREGORIAN;SKIP=BACKWARD` (still skipped Feb and Apr).
   - Hand-written pure civil-date RRULE engine on Temporal: passed every case natively with zero workarounds, verified byte-identical under both native `Temporal` and `temporal-polyfill/implementation`.

3. **Implemented standalone spike package in `spikes/recurrence/`**
   - `package.json`, `pnpm-workspace.yaml`, `tsconfig.json` (TypeScript 7.0.2 strict mode + `ESNext.Temporal`), `vitest.config.ts`.
   - `src/rrule.ts`: strict RFC 5545 RRULE subset parser, validator, canonical serializer, and O(1) fast-forwarding lazy civil-date generator (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`, `INTERVAL`, `BYDAY` incl. ordinals & last, `BYMONTHDAY` incl. Day 31 clamping with no drift & negative days, `BYMONTH`, `WKST`, `COUNT`, `UNTIL=YYYYMMDD`).
   - `src/recurrence.ts`: `resolveEffectiveZone`, `resolveWallClock` (`disambiguation: 'compatible'`), `nextOccurrence(task, completion)` (`repeat_from=due` with overdue jump + `COUNT` consumption, `repeat_from=completion`, floating vs pinned zones, `dueAt` denormalization, `civilDayDelta` for subtasks), and `computeReminderFireAt` (timed `offsetMinutes` and all-day `daysBefore` + `atTime` with `06:00` default).
   - `src/index.ts`: public barrel export.
   - `src/eval-candidates.ts`: reproducible empirical comparison script (`pnpm eval`).
   - `test/rrule.test.ts` & `test/recurrence.test.ts`: 100 table-driven Vitest tests using a fixed clock covering all required patterns, Day 31 & leap-year clamping without drift, overdue jumps + `COUNT`/`UNTIL`, `repeat_from=completion`, floating vs pinned zones, DST transitions in `Europe/Madrid` and `America/New_York` (including ambiguous-hour overdue boundary), reminder `fire_at`, and native-vs-`temporal-polyfill` parity.

4. **Wrote verdict document**
   - `spikes/recurrence/VERDICT.md`: full candidate evaluation table, Temporal support matrix (Node 24, Node 26, browsers, polyfills), pass/fail matrix, recommendation, and proposed `packages/core` API shape.

## Commands & Results

```text
$ cd spikes/recurrence && pnpm install
✓ Lockfile passes supply-chain policies
Already up to date
Done in 36ms using pnpm v12.15.0

$ cd spikes/recurrence && pnpm typecheck
$ tsc --noEmit
(exit 0, 0 errors)

$ cd spikes/recurrence && pnpm test
 RUN  v5.1.2 ./spikes/recurrence

 Test Files  2 passed (2)
      Tests  100 passed (100)
   Duration  251ms

$ cd spikes/recurrence && pnpm eval
=== Native Temporal vs temporal-polyfill parity check ===
native   fire_at = 2026-03-29T01:00:00Z
polyfill fire_at = 2026-03-29T01:00:00Z
identical        = true

=== Candidate Comparison Summary ===
- Day 31 clamping (no drift)
    rrule-temporal: FAIL | rrule: FAIL | hand-written: PASS
- DST spring-forward Europe/Madrid 02:30 -> 03:30
    rrule-temporal: FAIL | rrule: FAIL | hand-written: PASS
- DST spring-forward America/New_York 02:30 -> 03:30
    rrule-temporal: FAIL | rrule: FAIL | hand-written: PASS
- DST fall-back Europe/Madrid 02:30 (first instant)
    rrule-temporal: PASS | rrule: FAIL | hand-written: PASS
- UNTIL=YYYYMMDD inclusive (no Z, timed task)
    rrule-temporal: PASS | rrule: FAIL | hand-written: PASS
```

---

## Fix round 1 (2026-12-11)

Addressed all five orchestrator decisions and all nine review items from `reviews/PR2-r1-claude-opus-5.5.md` and `reviews/PR2-r1-gpt-6.2-astra.md`.

### Changes & Test Traceability

| Item | What changed (files) | Test / verification |
| --- | --- | --- |
| **Decision 1 — RFC 7529 `RSCALE`/`SKIP` clamping & preset helper** | `DECISIONS.md`, `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md` — `parseRRule` accepts only `RSCALE=GREGORIAN` with `SKIP=BACKWARD\|OMIT` (default `OMIT`), rejects other `RSCALE`/`SKIP` values or `SKIP` without `RSCALE`; clamping runs only when `SKIP=BACKWARD`, otherwise RFC 5545 omit semantics apply; added `buildEditorRRule` canonical preset helper (`monthly_on_day` 31 → `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31`); corrected `VERDICT.md` interoperability statement. | `test/rrule.test.ts`: `parseRRule & formatRRule` (`monthly day 31 with RFC 7529 SKIP=BACKWARD`, `defaults skip to OMIT...`, `unsupported RSCALE=*`, `SKIP without RSCALE`), `buildEditorRRule (canonical stored presets)`; `test/recurrence.test.ts`: `Day 29-31 clamping (RFC 7529 SKIP=BACKWARD) vs RFC 5545 SKIP=OMIT` (both `SKIP=BACKWARD` and `RFC 5545 OMIT` tables). |
| **Decision 2 — `repeat_from=completion` plain-interval validation & early-completion semantics** | `DECISIONS.md`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md` — added `validateRepeatFromRule` rejecting `BYDAY`/`BYMONTHDAY`/`BYMONTH`/`BYSETPOS` with `RecurrenceValidationError` (`RRuleParseError` for `BYSETPOS`); next date computed directly as `completionDate + INTERVAL × FREQ unit`, keeping wall-clock time. | `test/recurrence.test.ts`: `repeat_from=completion` → `completing early moves due date backwards (intended TickTick behavior: due in 9 days completed today -> tomorrow)` and `rejects non-plain interval rule under repeat_from=completion` (7 cases). |
| **Decision 3 — Civil day of completion in user's profile zone** | `DECISIONS.md`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md` — compute `completionDate` in `completion.userTimeZone` even for pinned tasks, then apply task wall-clock time in `effectiveZone`. | `test/recurrence.test.ts`: `repeat_from=completion` → `pinned America/New_York task takes civil completion date in user profile zone (Madrid) then applies NY wall-clock` (asserts `2026-01-14T09:00:00-05:00[America/New_York]`). |
| **Decision 4 — Timed reminders "N days before" civil-day arithmetic** | `DECISIONS.md`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md` — split `offsetMinutes` into `days = Math.floor(offsetMinutes / 1440)` and `rest = offsetMinutes % 1440`; subtract `days` via `resolved.subtract({ days })` (DST-compatible disambiguation), then subtract `rest` as exact elapsed minutes. | `test/recurrence.test.ts`: `reminder fire_at computation` → `Europe/Madrid spring-forward: 1 day before (1440 min) 2026-03-29 09:00 stays 09:00+01:00 (08:00Z)`, `Europe/Madrid fall-back: 1 day before (1440 min) 2026-10-25 09:00 stays 09:00+02:00 (07:00Z)`, gap/overlap 1-day-before cases, and exact `90 min` spring-forward/fall-back cases. |
| **Decision 5 — Server runtime Node >= 26 + guarded polyfill only** | `DECISIONS.md`, `spikes/recurrence/VERDICT.md` — pinned Node >= 26 native `Temporal` as target server runtime; guarded `await import('temporal-polyfill/global')` as sole fallback; dropped `--harmony-temporal` as recommended option. | Verified on Node `v26.12.1` (native) and Node `v24.22.3` (guarded polyfill). |
| **GPT-I1 — UNTIL/COUNT-bounded series end cleanly on empty trailing period** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts` — pass inclusive `until` into `iterateCivilDates` period loops so iteration terminates cleanly when periods exceed `until`; `nextOccurrence` returns `{ status: 'ended', reason: 'until' \| 'count', ... }` instead of throwing. | `test/rrule.test.ts`: `terminates cleanly without throwing when UNTIL precedes next period`; `test/recurrence.test.ts`: `UNTIL-bounded series ends cleanly when final period has no match (GPT-I1 regression)` (`FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;UNTIL=20260228` from `2026-02-01`). |
| **GPT-I2 — `FREQ=YEARLY;BYMONTHDAY=n` without `BYMONTH` expands across all 12 months** | `spikes/recurrence/src/rrule.ts` — when `FREQ=YEARLY` has `BYMONTHDAY` without `BYMONTH`, expand across `[1..12]` per RFC 5545. | `test/recurrence.test.ts`: `recurrence patterns (table-driven)` → `yearly BYMONTHDAY=1 without BYMONTH expands across all 12 months (RFC 5545)` (from `2026-01-01` → `2026-02-01`, `03-01`, ...) and `yearly INTERVAL=2 with BYMONTHDAY=15 without BYMONTH...`. |
| **GPT-I3 / Claude-M1 — Negative `BYMONTHDAY` restricted to `-1` & no phantom COUNT consumption** | `spikes/recurrence/src/rrule.ts` — `parseByMonthDay` accepts `1..31` and `-1` only, rejecting other negatives with `RRuleParseError`; defensive generator handling never clamps negatives to day 1. | `test/rrule.test.ts`: `negative BYMONTHDAY=-2/-31/-30,-29 rejected in MVP subset`, `defensively omits nonexistent negative days if passed programmatically (never clamps to day 1)`; `test/recurrence.test.ts`: `COUNT is not consumed by omitted/nonexistent dates under SKIP=OMIT or BYMONTHDAY=-1`, `rejects BYMONTHDAY=-2 with RRuleParseError`. |
| **Claude-M2 — Parser bounds & 200-year horizon cap (`RecurrenceExhaustedError`)** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts` — enforced `INTERVAL` `1..999`, `COUNT` `1..10000`, `UNTIL` year `<= 2200` inside `parseRRule`; added `anchor + 200 years` horizon cap raising typed `RecurrenceExhaustedError` (never raw `RangeError`). | `test/rrule.test.ts`: bounds acceptance/rejection tests and `raises typed RecurrenceExhaustedError (never raw RangeError) for unsatisfiable FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU from 2027`; `test/recurrence.test.ts`: `unsatisfiable rule without UNTIL raises typed RecurrenceExhaustedError in nextOccurrence (Claude-M2)`. |
| **Claude-M3 — Re-throw non-`RangeError` exceptions in `UNTIL` parsing** | `spikes/recurrence/src/rrule.ts` — only convert `RangeError` to `RRuleParseError` in `parseUntilCivilDate`, re-throwing all other errors. | `test/rrule.test.ts`: `re-throws non-RangeError exceptions during UNTIL parsing instead of hiding them`. |
| **GPT-minor — Reject fixed-offset zone IDs (`+01:00`)** | `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md` — added `validateIanaTimeZone` rejecting fixed offsets (`+01:00`, `-05:00`, `Z`) and unknown zones while accepting IANA names and `UTC`; wired into `resolveEffectiveZone`, `resolveWallClock`, `nextOccurrence`, and `computeReminderFireAt`. | `test/recurrence.test.ts`: `IANA time zone validation (rejects fixed offsets)` (`accepts named IANA time zones and UTC`, `rejects invalid or fixed-offset zone` covering `+01:00`, `-05:00`, `+00:00`, `Z`, `Invalid/Zone`, `""`). |
| **GPT-minor — Guarded polyfill bootstrap in Vitest & eval; accurate "native" label** | `spikes/recurrence/src/ensure-temporal.ts`, `spikes/recurrence/test/setup-temporal.ts`, `spikes/recurrence/vitest.config.ts`, `spikes/recurrence/src/eval-candidates.ts` — wired guarded `temporal-polyfill/global` bootstrap into Vitest setup and eval entry point without polluting `src/index.ts`; eval prints `native` only when `globalThis.Temporal` is genuinely native. | Verified `pnpm typecheck`, `pnpm test`, and `pnpm eval` on both Node `v26.12.1` (native) and stock Node `v24.22.3` (`nix shell nixpkgs#nodejs_24`, polyfill). |
| **GPT-minor & Claude-M7 — `TZ=UTC` / `TZ=Europe/Madrid` eval matrix & `rrule` DST labeling** | `spikes/recurrence/src/eval-candidates.ts`, `spikes/recurrence/VERDICT.md` — labeled jkbrzt `rrule` DST rows `NOT COMPARABLE` (floating pseudo-UTC output shifted by host `TZ`), printed `Node`/`TZ`/`Temporal` headers, and recorded both `TZ=UTC` and `TZ=Europe/Madrid` results in `VERDICT.md`. | `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval` on Node `v26.12.1` plus `TZ=UTC pnpm eval` on Node `v24.22.3`. |

### Fix Round 1 Verification Commands & Results

```text
# Node v26.12.1 (native Temporal)
$ cd spikes/recurrence && pnpm typecheck
$ tsc --noEmit
(exit 0, 0 errors)

$ cd spikes/recurrence && pnpm test
 Test Files  2 passed (2)
      Tests  176 passed (176)

$ cd spikes/recurrence && TZ=UTC pnpm eval
=== Environment: Node v26.12.1, TZ=UTC, Temporal=native ===
=== Native Temporal vs temporal-polyfill parity check ===
native   fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true

=== Candidate Comparison Summary ===
- Day 31 clamping (RFC 7529 SKIP=BACKWARD, no drift)
    rrule-temporal: FAIL | rrule: FAIL | hand-written: PASS
- DST spring-forward Europe/Madrid 02:30 -> 03:30
    rrule-temporal: FAIL | rrule: NOT COMPARABLE | hand-written: PASS
- DST spring-forward America/New_York 02:30 -> 03:30
    rrule-temporal: FAIL | rrule: NOT COMPARABLE | hand-written: PASS
- DST fall-back Europe/Madrid 02:30 (first instant)
    rrule-temporal: PASS | rrule: NOT COMPARABLE | hand-written: PASS
- UNTIL=YYYYMMDD inclusive (no Z, timed task)
    rrule-temporal: PASS | rrule: FAIL | hand-written: PASS

$ cd spikes/recurrence && TZ=Europe/Madrid pnpm eval
=== Environment: Node v26.12.1, TZ=Europe/Madrid, Temporal=native ===
(identical PASS/FAIL/NOT COMPARABLE verdicts; rrule floating-UTC shifted by host TZ)

# Node v24.22.3 (stock Node 24 via nix shell nixpkgs#nodejs_24, guarded polyfill)
$ cd spikes/recurrence && nix shell nixpkgs#nodejs_24 -c bash -c 'pnpm typecheck && pnpm test && TZ=UTC pnpm eval'
$ tsc --noEmit (exit 0)
 Test Files  2 passed (2)
      Tests  176 passed (176)
=== Environment: Node v24.22.3, TZ=UTC, Temporal=polyfill ===
=== Runtime Temporal (polyfill) vs temporal-polyfill/implementation check ===
runtime  fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true
```

---

## Fix round 2 (2026-12-11)

Addressed the round-2 review arbitration (`reviews/PR2-r2-claude-opus-5.5.md` and `reviews/PR2-r2-gpt-6.2-astra.md`). Note: item 1's literal 300- and 400-year stored-rule completion regressions were completed in Fix round 3 below.

### Changes & Test Traceability

| Item | What changed (files) | Test / verification |
| --- | --- | --- |
| **1. (GPT-1 + Claude-M2) Completion exhaustion ends series, parse-time `INTERVAL × FREQ` cap, `assertHasOccurrence`, VERDICT 400 wording** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `nextOccurrence` now catches `RecurrenceExhaustedError` (and handles completion-mode horizon cap) by returning `{ status: 'ended', reason: 'count' \| 'exhausted', ... }` (`'count'` when `COUNT` is set, `'exhausted'` otherwise) instead of throwing; `RecurrenceExhaustedError` is kept strictly for non-completion searches (`iterateCivilDates`, `assertHasOccurrence`, preview). Added `MAX_RRULE_INTERVAL_BY_FREQ` capping `YEARLY <= 200` (within the 200-year horizon) while keeping `DAILY`/`WEEKLY`/`MONTHLY <= 999` in `parseRRule` and `buildEditorRRule`. Added `assertHasOccurrence(rule, anchor)` for create/update validation. Updated `VERDICT.md` so only `RecurrenceValidationError` and create/update-time `RecurrenceExhaustedError` map to HTTP 400. | `test/rrule.test.ts`: `yearly interval bound at 200-year horizon (200)`, `monthly interval bound at max (999)`, `YEARLY INTERVAL above 200-year horizon (201)`, `YEARLY INTERVAL=300/400 rejected at parse time`, `assertHasOccurrence rejects rules yielding no occurrence within the horizon (e.g. BYMONTH=2;BYDAY=5SU from 2027)` & `accepts satisfiable rules`; `test/recurrence.test.ts`: `on complete/skip, exhaustion ENDS the series (reason=count when COUNT is set, else exhausted) instead of throwing (GPT-1 + Claude-M2)` covering in-bounds `INTERVAL=200;BYMONTH=2;BYDAY=5MO;COUNT=2` → `ended/count` (`occurrenceCount: 1`), `INTERVAL=4;BYMONTH=2;BYDAY=5SU` with/without `COUNT`, multi-step `INTERVAL=150;COUNT=5` & unbounded in both `due` and `completion` modes, plus parse-time `RRuleParseError` rejection of `INTERVAL=400` and `INTERVAL=300` (both modes) due to the `YEARLY <= 200` cap. |
| **2. (GPT-2) Unconditional `RSCALE=GREGORIAN;SKIP=BACKWARD` on monthly & yearly editor presets** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `buildEditorRRule` now emits `RSCALE=GREGORIAN;SKIP=BACKWARD` unconditionally for all monthly and yearly presets (`monthly`, `monthly_on_day`, `monthly_on_weekday`, `yearly`, `yearly_on_date`, `yearly_on_weekday`), removing the fragile optional `anchorDay`/`anchorMonth` gating. | `test/rrule.test.ts`: `buildEditorRRule (canonical stored presets)` verifying all monthly/yearly presets emit `RSCALE=GREGORIAN;SKIP=BACKWARD`; `test/recurrence.test.ts`: `non-leap year 2026 implicit monthly preset ... anchored on Jan 31 -> Feb 28` and `implicit yearly preset ... anchored on Feb 29 2028 -> Feb 28 2029 -> Feb 29 2032` through `nextOccurrence`. |
| **3. (Claude-M1) Timed "N days before" reminders built from civil parts** | `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `computeReminderFireAt` computes `targetDate = occurrence.dueDate.subtract({ days })` and resolves `resolveWallClock(targetDate, occurrence.dueTime, effectiveZone)` before subtracting `rest` minutes as exact time, so a DST-gap shift on `dueDate` does not leak into the shifted day. Updated `DECISIONS.md` and `VERDICT.md` wording. | `test/recurrence.test.ts`: `datetime: Europe/Madrid spring-forward: 1 day before (1440 min) due 2026-03-29 02:30 (in DST gap) uses civil parts -> 2026-03-28 02:30+01:00 (01:30Z)` and `1 day + 30 min before (1470 min) due 2026-03-29 02:30 -> 2026-03-28 02:00+01:00 (01:00Z)`. |
| **4. (Claude-M3) Canonical `timeZoneId` and reject `Etc/GMT±N` fixed-offset aliases** | `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `validateIanaTimeZone` returns `resolved.timeZoneId` (canonical casing) and rejects `Etc/GMT±N` / `GMT±N` fixed-offset aliases (`resolveEffectiveZone`, `resolveWallClock`, `nextOccurrence`, and `computeReminderFireAt` propagate canonical IDs). | `test/recurrence.test.ts`: `IANA time zone validation (canonicalization & rejects fixed offsets / Etc/GMT±N)` — case-folding (`utc` → `UTC`, `europe/madrid` → `Europe/Madrid`, `AMERICA/NEW_YORK` → `America/New_York`, pinned task `timeZone` canonicalized in `nextOccurrence`) and rejection of `Etc/GMT+5`, `Etc/GMT-5`, `Etc/GMT+0`, `Etc/GMT-0`, `Etc/GMT+12`, `etc/gmt+5`, `GMT+0`, `GMT-0`. |
| **5. (Claude-M4 + GPT-3) Explicit part allowlist for completion mode & `constrain` arithmetic docs** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `parseRRule` records `presentParts` on `ParsedRRule`; `validateRepeatFromRule` enforces the explicit allowlist `{FREQ, INTERVAL, COUNT, UNTIL}` for `repeat_from=completion` (rejecting `WKST`, `RSCALE`, `SKIP`, `BY*`, even when default-valued like `WKST=MO` or `RSCALE=GREGORIAN;SKIP=OMIT`). Documented in `DECISIONS.md` and `VERDICT.md` that completion mode uses Temporal `constrain` month arithmetic (Jan 31 + 1 month → Feb 28), independent of `SKIP`. | `test/rrule.test.ts`: `records explicit presentParts including default-valued WKST and RSCALE/SKIP`; `test/recurrence.test.ts`: `rejects non-plain interval rule under repeat_from=completion` including `WEEKLY with explicit WKST=SU`, `WEEKLY with explicit default WKST=MO`, `MONTHLY with RSCALE=GREGORIAN;SKIP=OMIT`, `MONTHLY with RSCALE=GREGORIAN;SKIP=BACKWARD`, `MONTHLY with RSCALE=GREGORIAN only`, plus `BY*` cases. |
| **6. (GPT-4) Accurate Temporal source labeling (`native` / `polyfill` / `pre-existing`)** | `spikes/recurrence/src/ensure-temporal.ts`, `spikes/recurrence/src/eval-candidates.ts`, `spikes/recurrence/VERDICT.md` — added `classifyExistingTemporal` reporting `native` only when core constructors/methods report `[native code]`, `polyfill` for known JS polyfills (including preloaded `--import=temporal-polyfill/global`), and `pre-existing` for unknown non-native implementations. | `test/recurrence.test.ts`: `classifies native Temporal vs known polyfills vs custom pre-existing implementations (GPT-4)`; CLI verification with `node --import=temporal-polyfill/global src/eval-candidates.ts` on Node `v24.22.3` (`Temporal=polyfill`). |
| **7. (GPT-5) Narrow VERDICT interoperability claim & document timed `.ics` `UNTIL` translation** | `spikes/recurrence/VERDICT.md` — narrowed the interoperability claim in §4 specifically to RFC 7529 missing month-day handling and documented that a future timed `.ics` export must translate the stored inclusive civil `UNTIL` (`YYYYMMDD`, no `Z`) to match its `DTSTART` per RFC 5545 §3.3.10. | Manual review of `spikes/recurrence/VERDICT.md` §4 and §5; updated bundle size (`18.4 kB` min / `5.5 kB` gzip). |

### Fix Round 2 Verification Commands & Results

```text
# Node v26.12.1 (native Temporal)
$ cd spikes/recurrence && pnpm typecheck
$ tsc --noEmit
(exit 0, 0 errors)

$ cd spikes/recurrence && pnpm test
 Test Files  2 passed (2)
      Tests  202 passed (202)
   (test/rrule.test.ts: 85 passed; test/recurrence.test.ts: 117 passed)

$ cd spikes/recurrence && TZ=UTC pnpm eval
=== Environment: Node v26.12.1, TZ=UTC, Temporal=native ===
=== Native Temporal vs temporal-polyfill parity check ===
native   fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true
(all 5 scored cases PASS for hand-written engine; rrule-temporal FAIL on Day 31 & both DST spring-forward cases; rrule NOT COMPARABLE on DST and FAIL on Day 31 & UNTIL)

$ cd spikes/recurrence && TZ=Europe/Madrid pnpm eval
=== Environment: Node v26.12.1, TZ=Europe/Madrid, Temporal=native ===
(identical PASS/FAIL/NOT COMPARABLE verdicts; identical=true)

# Node v24.22.3 (stock Node 24 via nix shell nixpkgs#nodejs_24, guarded polyfill)
$ cd spikes/recurrence && nix shell nixpkgs#nodejs_24 -c bash -c 'pnpm typecheck && pnpm test && TZ=UTC pnpm eval && TZ=Europe/Madrid pnpm eval'
$ tsc --noEmit (exit 0)
 Test Files  2 passed (2)
      Tests  202 passed (202)
=== Environment: Node v24.22.3, TZ=UTC, Temporal=polyfill ===
=== Runtime Temporal (polyfill) vs temporal-polyfill/implementation check ===
runtime  fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true
=== Environment: Node v24.22.3, TZ=Europe/Madrid, Temporal=polyfill ===
(identical PASS/FAIL/NOT COMPARABLE verdicts; identical=true)

# Node v24.22.3 with preloaded temporal-polyfill/global (GPT-4 label verification)
$ cd spikes/recurrence && nix shell nixpkgs#nodejs_24 -c bash -c 'TZ=UTC node --import=temporal-polyfill/global src/eval-candidates.ts && TZ=Europe/Madrid node --import=temporal-polyfill/global src/eval-candidates.ts'
=== Environment: Node v24.22.3, TZ=UTC, Temporal=polyfill ===
=== Runtime Temporal (polyfill) vs temporal-polyfill/implementation check ===
identical        = true
=== Environment: Node v24.22.3, TZ=Europe/Madrid, Temporal=polyfill ===
=== Runtime Temporal (polyfill) vs temporal-polyfill/implementation check ===
identical        = true
```

---

## Fix round 3 (2026-12-11)

Addressed all five items from the round-3 review arbitration (`reviews/PR2-r3-claude-opus-5.5.md` and `reviews/PR2-r3-gpt-6.2-astra.md`).

### Changes & Test Traceability

| Item | Change (files) | Test / verification |
| --- | --- | --- |
| **1. (GPT IMPORTANT) Lenient stored-rule parse path for `nextOccurrence` + literal 300/400-year regressions** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — kept the strict cap (`YEARLY <= 200`, others `<= 999`) for create/update validation (`parseRRule` default `mode: 'strict'`, `assertHasOccurrence`, `buildEditorRRule`); added `{ mode: 'stored' }` lenient parse path accepting `INTERVAL` `1..999` for every `FREQ`, used ONLY by `nextOccurrence` so stored rules end cleanly via existing count/cutoff/horizon logic instead of throwing (malformed rules and `INTERVAL > 999` still throw `RRuleParseError`). Documented the stored-task principle in `DECISIONS.md` and `VERDICT.md`. | `test/rrule.test.ts`: `mode: "stored" accepts INTERVAL in 1..999 for every FREQ while still rejecting >999 and malformed syntax`; `test/recurrence.test.ts`: replaced rejection test with literal `nextOccurrence` regressions for `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2` from `2026-02-01` → `ended`/`count` (`occurrenceCount: 1`, due mode), `FREQ=YEARLY;INTERVAL=300;COUNT=5` → `ended`/`count` (`occurrenceCount: 1`, both modes), unbounded `FREQ=YEARLY;INTERVAL=300` → `ended`/`exhausted` (both modes), and `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;UNTIL=20260228` → `ended`/`until`, while asserting default `parseRRule`/`assertHasOccurrence` still reject `INTERVAL=300/400` and `nextOccurrence` still rejects malformed syntax / `INTERVAL=1000`. |
| **2. (GPT MINOR) Validate `horizonYears` as positive safe integer before consuming a position** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — added `validateHorizonYears` rejecting `0`, negatives, non-integers, `NaN`, `Infinity`, and unsafe integers with `RecurrenceValidationError`; called eagerly in `iterateCivilDates`, `assertHasOccurrence`, and at the top of `nextOccurrence` before consuming a position. | `test/rrule.test.ts`: `rejects invalid horizonYears (0, negatives, non-integers) in iterateCivilDates and assertHasOccurrence`; `test/recurrence.test.ts`: `validates horizonYears as a positive safe integer before consuming a position in both modes` (covering `-1`, `0`, `1.5`, `NaN`, `Infinity`, `MAX_SAFE_INTEGER + 1` in both `due` and `completion` modes, including `COUNT=1`). |
| **3. (Claude M1) Document zone id case-normalization & defer link/UTC-alias resolution to `packages/core`** | `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — documented precisely that `validateIanaTimeZone` returns the case-normalized Temporal `timeZoneId` and does NOT resolve links (`US/Eastern` stays `US/Eastern`), and recorded link → primary-id resolution plus mapping UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`) to `UTC` as a follow-up for the `packages/core` port. | `test/recurrence.test.ts`: `accepts regional IANA time zones and UTC, returns case-normalized timeZoneId, and preserves links` (verifying `US/Eastern` and `us/eastern` → `US/Eastern`); doc review of `DECISIONS.md` and `VERDICT.md`. |
| **4. (Claude M2) Soften VERDICT native/polyfill classification wording** | `spikes/recurrence/VERDICT.md` — softened the "native only when…" sentence in §1 to note that `ensure-temporal.ts` classifies `globalThis.Temporal` heuristically (e.g. `.bind()` wrappers around a polyfill would be misreported as `native`). No code change. | Doc review of `spikes/recurrence/VERDICT.md` §1. |
| **5. (Claude nit) Make `ParsedRRule.presentParts` required** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/test/rrule.test.ts`, `spikes/recurrence/VERDICT.md` — changed `ParsedRRule.presentParts` from optional to required, derived `presentParts` in `buildEditorRRule`, removed the optional guard in `validateRepeatFromRule`, and added `presentParts` to `syntheticRule` in `test/rrule.test.ts`. | `pnpm typecheck` (`tsc --noEmit`, 0 errors) and full `pnpm test` suite (205/205). |

### Fix Round 3 Verification Commands & Results

```text
# Node v26.12.1 (native Temporal)
$ cd spikes/recurrence && pnpm typecheck
$ tsc --noEmit
(exit 0, 0 errors)

$ cd spikes/recurrence && pnpm test
 Test Files  2 passed (2)
      Tests  205 passed (205)
   (test/rrule.test.ts: 87 passed; test/recurrence.test.ts: 118 passed)

$ cd spikes/recurrence && TZ=UTC pnpm eval
=== Environment: Node v26.12.1, TZ=UTC, Temporal=native ===
=== Native Temporal vs temporal-polyfill parity check ===
native   fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true
(all 5 scored cases PASS for hand-written engine; rrule-temporal FAIL on Day 31 & both DST spring-forward cases; rrule NOT COMPARABLE on DST and FAIL on Day 31 & UNTIL)

$ cd spikes/recurrence && TZ=Europe/Madrid pnpm eval
=== Environment: Node v26.12.1, TZ=Europe/Madrid, Temporal=native ===
(identical PASS/FAIL/NOT COMPARABLE verdicts; identical=true)

# Node v24.22.3 (stock Node 24 via nix shell nixpkgs#nodejs_24, guarded polyfill)
$ cd spikes/recurrence && nix shell nixpkgs#nodejs_24 -c bash -c 'pnpm test'
 Test Files  2 passed (2)
      Tests  205 passed (205)
   (test/rrule.test.ts: 87 passed; test/recurrence.test.ts: 118 passed)
```

---

## Fix round 4 (2026-12-11)

Addressed both items from the round-4 review arbitration (`reviews/PR2-r4-claude-opus-5.5.md` and `reviews/PR2-r4-gpt-6.2-astra.md`).

### Changes & Test Traceability

| Item | Change (files) | Test / verification |
| --- | --- | --- |
| **1. (GPT IMPORTANT = Claude M2) Enforce strict create/update interval cap in `assertHasOccurrence` for `ParsedRRule` inputs too** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — `assertHasOccurrence` now enforces `1 <= parsed.interval <= MAX_RRULE_INTERVAL_BY_FREQ[parsed.freq]` (throwing `RRuleParseError`) for pre-parsed `ParsedRRule` inputs as well as strings, closing the bypass where a `{ mode: 'stored' }` rule could pass create/update validation. Stored-mode completion (`nextOccurrence`) remains unchanged and still ends those series cleanly. | `test/rrule.test.ts`: `assertHasOccurrence enforces strict create/update interval cap for both string and ParsedRRule inputs` (asserts both `'FREQ=YEARLY;INTERVAL=300;COUNT=5'` and `parseRRule('FREQ=YEARLY;INTERVAL=300;COUNT=5', { mode: 'stored' })` plus `INTERVAL=400` throw `RRuleParseError` from `2026-02-01`, while `INTERVAL=200` passes); `test/recurrence.test.ts`: updated stored-rule exhaustion test to assert both string and `{ mode: 'stored' }` parsed inputs fail `assertHasOccurrence` while all stored-mode completion tests continue to pass. |
| **2. (GPT MINOR = Claude M1) Bound `horizonYears` to `1..1000` in `validateHorizonYears`** | `spikes/recurrence/src/rrule.ts`, `spikes/recurrence/src/recurrence.ts`, `spikes/recurrence/src/index.ts`, `spikes/recurrence/VERDICT.md`, `DECISIONS.md` — exported `MAX_HORIZON_YEARS = 1000` and bounded `validateHorizonYears` to `1..1000`, throwing `RecurrenceValidationError` for values above `1000` before any Temporal arithmetic (`anchor.add({ years })` / `completionDate.add({ years })`) can raise a raw `RangeError`. | `test/rrule.test.ts`: `rejects invalid horizonYears (outside 1..1000, non-integers) in iterateCivilDates and assertHasOccurrence and accepts 1..1000` (tests `1001` and `300000` throw `RecurrenceValidationError` and `1000` succeeds in both `iterateCivilDates` and `assertHasOccurrence`); `test/recurrence.test.ts`: `validates horizonYears in 1..1000 before consuming a position in both modes and accepts 1000` (tests `1001` and `300000` throw `RecurrenceValidationError` and `1000` succeeds in both `due` and `completion` modes). |

### Fix Round 4 Verification Commands & Results

```text
# Node v26.12.1 (native Temporal)
$ cd spikes/recurrence && pnpm typecheck
$ tsc --noEmit
(exit 0, 0 errors)

$ cd spikes/recurrence && pnpm test
 Test Files  2 passed (2)
      Tests  206 passed (206)
   (test/rrule.test.ts: 88 passed; test/recurrence.test.ts: 118 passed)

$ cd spikes/recurrence && TZ=UTC pnpm eval
=== Environment: Node v26.12.1, TZ=UTC, Temporal=native ===
=== Native Temporal vs temporal-polyfill parity check ===
native   fire_at = 2026-03-28T08:00:00Z
polyfill fire_at = 2026-03-28T08:00:00Z
identical        = true
(all 5 scored cases PASS for hand-written engine; rrule-temporal FAIL on Day 31 & both DST spring-forward cases; rrule NOT COMPARABLE on DST and FAIL on Day 31 & UNTIL)

$ cd spikes/recurrence && TZ=Europe/Madrid pnpm eval
=== Environment: Node v26.12.1, TZ=Europe/Madrid, Temporal=native ===
(identical PASS/FAIL/NOT COMPARABLE verdicts; identical=true)

# Node v24.22.3 (stock Node 24 via nix shell nixpkgs#nodejs_24, guarded polyfill)
$ cd spikes/recurrence && nix shell nixpkgs#nodejs_24 -c bash -c 'pnpm test'
 Test Files  2 passed (2)
      Tests  206 passed (206)
   (test/rrule.test.ts: 88 passed; test/recurrence.test.ts: 118 passed)
```
