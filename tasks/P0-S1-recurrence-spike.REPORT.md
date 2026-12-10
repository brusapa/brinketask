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
 RUN  v5.1.2 /home/hermes/projects/brinketask-wt/spike-recurrence/spikes/recurrence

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
