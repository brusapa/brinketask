# P1-T1 Report: Recurrence, Date and Reminder Engine in `packages/core`

- Branch: `p1/core-recurrence`
- Date: 2026-12-11
- Reference brief: `tasks/P1-T1-core-recurrence.md`

## What Was Built

1. **Temporal types & guarded polyfill bootstrap:**
   - Added `ESNext.Temporal` to `tsconfig.base.json` and `apps/web/tsconfig.json` (native TypeScript 6.0.3 Temporal lib, zero `@types` hacks).
   - Pinned `temporal-polyfill` at exact version `1.0.9` (MIT) in `apps/server/package.json` (`dependencies`, for the Node 24 production package) and `packages/core/package.json` (`devDependencies`, for Vitest and parity tests only). `packages/core` has zero polyfill imports and never touches `globalThis.Temporal` at module top level.
   - Added `apps/server/src/ensure-temporal.ts` (`if (typeof globalThis.Temporal === 'undefined') await import('temporal-polyfill/global')`) imported first in `apps/server/src/main.ts` and wired into `apps/server/vitest.config.ts`; added `packages/core/vitest.setup.ts` wired into `packages/core/vitest.config.ts`.
   - Switched `apps/server/rolldown.config.ts` from `output.file: 'dist/main.js'` to `output.dir: 'dist'` with `entryFileNames: 'main.js'` so the conditional polyfill builds as a separate lazy chunk (`dist/global.esm-*.js`) that Node 26+ never loads from disk.
   - Updated `nix/package.nix` `pnpmDeps.hash` for the lockfile update.
   - Ignored the frozen `spikes/` directory in `eslint.config.js` and `.prettierignore` so root `pnpm lint` passes cleanly (resolves #8).

2. **Unified regional IANA time zone validator & `DECISIONS.md` update:**
   - Updated `packages/core/src/time-zone.ts` so `normalizeRegionTimeZone` is the single shared validator across server config, `/api/v1/me` (`meSchema` via `regionTimeZoneSchema`), Zod schemas, and recurrence (`validateIanaTimeZone` / `resolveEffectiveZone`).
   - Canonicalizes all IANA backward links (135 regional links generated from official IANA tzdata `2026a` `https://data.iana.org/time-zones/releases/tzdata2026a.tar.gz` via `packages/core/scripts/gen-zone-links.mjs` into `packages/core/src/zone-links.generated.ts`, preserving `zone.tab` / ECMA-402 primaries) to their IANA primary identifier (e.g. `US/Eastern` / `EST5EDT` → `America/New_York`, `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `GB` → `Europe/London`, `CET` → `Europe/Brussels`, `Europe/Belfast` → `Europe/London`, `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`) before validation, maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, `Etc/GMT`, `GMT0`, `Greenwich`, `Etc/Greenwich`, `Etc/UCT`, `Etc/Universal`, `Etc/Zulu`) to `UTC`, case-normalizes regional zones, accepts every valid id `Temporal` resolves (falling back to the normalized `Intl.supportedValuesOf('timeZone')` set when `Temporal` is unavailable), and rejects fixed offsets (`+01:00`, `-0530`, `Z`), `Etc/GMT±N` / `GMT±N`, and `SystemV/*`.
   - Updated `DECISIONS.md` ("Regional IANA time zones") in place, preserving Bruno's approval and marking link + UTC-alias resolution as implemented in P1-T1.

3. **Pure domain modules in `packages/core/src/` (exported from `index.ts`):**
   - `errors.ts`: `RecurrenceValidationError`, `RRuleParseError`, `RecurrenceExhaustedError`, `ReminderValidationError` (all carrying stable `.code` strings).
   - `temporal.ts`: `resolveWallClock` (`disambiguation: 'compatible'`), `computePinnedDueAt`, `parseIsoPlainDate`, `parseIsoPlainTime`, `isValidIsoPlainDateString`, `isValidIsoPlainTimeString`.
   - `rrule.ts`: Ported from the frozen spike (`parseRRule` with `'strict'` and `'stored'` modes, `formatRRule`, `buildEditorRRule` with Daily/Weekdays/Weekly/Monthly/Yearly/Custom presets where monthly/yearly emit `RSCALE=GREGORIAN;SKIP=BACKWARD`, `iterateCivilDates`, `assertHasOccurrence`, `validateHorizonYears`).
   - `recurrence.ts`: Ported from the frozen spike (`validateRepeatFromRule`, `nextOccurrence` for `repeat_from=due` and `repeat_from=completion`, stored-rule leniency, clean series termination on horizon exhaustion).
   - `reminders.ts`: `computeReminderFireAt` for all four MVP reminder types (civil-day N days before + exact elapsed minutes for timed tasks; default `06:00` for all-day when `atTime` is null), `assertReminderCompatibleWithDateKind`, and bounds constants (`MAX_REMINDERS_PER_TASK = 5`, `REMINDER_EXPIRY_MINUTES = 60`, etc.).
   - `dates.ts`: Pure clock-injected helpers (`resolveTaskInstant`, `taskCivilDateInProfileZone`, `isOverdue`, `computeSnoozeTomorrow`, `computeSnoozeFireAt`).
   - `time-zone-schema.ts` & `schemas.ts`: Zod v4 input schemas (`regionTimeZoneSchema`, `isoPlainDateSchema`, `isoPlainTimeSchema`, `dateKindSchema`, `taskDateInputSchema`, `repeatFromSchema`, `rruleStringSchema`, `taskRecurrenceInputSchema`, `offsetReminderInputSchema`, `allDayReminderInputSchema`, `reminderInputSchema`, `remindersListInputSchema`) emitting only stable snake_case error codes (no English UI strings).

4. **Tests & docs:**
   - Ported the spike's `rrule` and `recurrence` tests (dropping only rejected-candidate / `@js-temporal/polyfill` tests) and added comprehensive tests for the Phase 1a weekly-with-2-reminders scenario, DST spring-forward/fall-back occurrences and reminders, floating zone re-resolution, time zone normalization, `reminders.ts`, `dates.ts`, `schemas.ts`, and `apps/server/src/ensure-temporal.test.ts` (**298 tests in `packages/core` at initial delivery; 400 after Fix round 3**, identical on Node 24 and Node 26).
   - Added `docs/domain/recurrence.md` documenting the public API and linking to `DECISIONS.md`, `SPEC-MVP.md`, and `DATA-MODEL.md`.
   - `spikes/` remains untouched.

## Deviations from the Spike (and Why)

1. **Typed `ReminderValidationError` instead of `TypeError` / `RangeError`:**
   - In the spike, `computeReminderFireAt` threw `TypeError` for mismatched reminder kinds and `RangeError` for negative `offsetMinutes` / `daysBefore`.
   - Per the P1-T1 brief ("Reject reminder definitions incompatible with the task's `date_kind` with a typed error (the API will map it to 400)"), `computeReminderFireAt` and `assertReminderCompatibleWithDateKind` now throw `ReminderValidationError` with stable codes (`'incompatible_reminder_kind'`, `'invalid_offset_minutes'`, `'invalid_days_before'`) and also handle `dateKind: 'none'`.
2. **`RecurrenceValidationError` for negative `occurrenceCount`:**
   - Replaced raw `RangeError` in `nextOccurrence` with `RecurrenceValidationError(..., 'invalid_occurrence_count')` for consistency with `horizonYears` and clean API 400 mapping.
3. **Single `normalizeRegionTimeZone` validator (Intl-based, link-resolving, UTC-alias-mapping):**
   - In the spike, `validateIanaTimeZone` used `Temporal.Instant.fromEpochNanoseconds(0n).toZonedDateTimeISO(tz)` and left links unresolved (`US/Eastern` stayed `US/Eastern`).
   - In `packages/core`, `normalizeRegionTimeZone` uses `Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone` plus explicit fixed-offset rejection and UTC-alias mapping, so one validator works for recurrence, server config, `/api/v1/me`, and browser Zod parsing even before `Temporal` loads.
4. **Added `'custom'` preset to `buildEditorRRule`:**
   - The brief lists `Daily, Weekdays, Weekly, Monthly, Yearly, Custom`. Added a `'custom'` variant to `EditorRRulePreset` that defaults `MONTHLY`/`YEARLY` to `RSCALE=GREGORIAN;SKIP=BACKWARD` and round-trips through `parseRRule`.
5. **Pre-canonicalization validation in `taskRecurrenceInputSchema`:**
   - `taskRecurrenceInputSchema` validates `repeatFrom: 'completion'` against the raw `parseRRule` output *before* `formatRRule` strips default values, ensuring explicit `WKST=MO` and `RSCALE=GREGORIAN;SKIP=OMIT` are still rejected per `DECISIONS.md`.
6. **Tree-shaking isolation (`"sideEffects": false` + `time-zone-schema.ts`):**
   - Kept `time-zone.ts` free of Zod and separated `regionTimeZoneSchema` into `time-zone-schema.ts` so `meSchema` in `apps/web` does not pull the recurrence engine into the web bundle until P1-T4 uses it.

## Decisions Flagged for Review

- **[Approved] `computeSnoozeTomorrow` semantics (`DECISIONS.md`):** Target civil date is the civil date of the action instant `now` in the task's `effectiveZone` (`task.timeZone` if pinned, else `userTimeZone`; `userTimeZone` for all-day tasks) plus 1 day. Target wall-clock time is `reminderFireAt`'s wall-clock time in that zone for timed tasks, or `defaultAllDayReminderTime` (default `06:00`) for all-day tasks, resolved with `disambiguation: 'compatible'` — or `'later'` (falling back to the next civil day) if a cross-midnight fall-back overlap puts the `'compatible'` instant at or before `now` — so the result is always strictly after `now`. *(Pre-fix draft resolved at `task.dueTime`; refined in Fix rounds 1–3 and approved by Bruno 2026-12-11.)*
- **[Review] `isOverdue` boundary at exact instant equality (`dueInstant === now`):** Returns `false` (`Temporal.Instant.compare(dueInstant, now) < 0`), matching SPEC §5.3 ("when its instant has passed"): at the exact scheduled instant a task is due now, and becomes overdue strictly after.
- **[Review] Reminder upper bounds in Zod schemas:** `MAX_REMINDER_DAYS_BEFORE = 365` and `MAX_REMINDER_OFFSET_MINUTES = 525_600` (365 days) prevent unbounded arithmetic abuse while allowing reminders up to a full year before a task.
- **[Review] `apps/server/rolldown.config.ts` chunked output (`dir: 'dist'`, `entryFileNames: 'main.js'`):** Allows `temporal-polyfill/global` to live in a separate lazy chunk (`dist/global.esm-*.js`) instead of being eagerly parsed on Node 26+. `nix/package.nix` already copies the entire `apps/server/dist/` directory and executes `dist/main.js`.
- **[Resolved] IANA primary IDs independent of ICU / ECMA-402 canonicalization:** `normalizeRegionTimeZone` canonicalizes all IANA backward links via the generated tzdata `2026a` table (`zone-links.generated.ts`, 135 links) before validation (`Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`, `US/Eastern` / `EST5EDT` → `America/New_York`, `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `GB` → `Europe/London`, `CET` → `Europe/Brussels`, etc.), accepts every valid non-`SystemV`/non-fixed-offset ID that `Temporal` resolves, and falls back to the normalized `Intl.supportedValuesOf('timeZone')` set when `Temporal` is unavailable. *(Pre-fix draft returned raw CLDR IDs such as `Europe/Kiev` and `Asia/Calcutta` from `Intl.DateTimeFormat`; superseded in Fix rounds 1–3.)*

## Test Counts (Initial Delivery — Historical; see Fix round 3 for final 400-test counts)

| Runtime | Temporal Source | Command | Test Files | Tests |
| --- | --- | --- | ---: | ---: |
| Node `v24.22.3` (Nix devShell) | `temporal-polyfill@1.0.9` (guarded bootstrap) | `nix develop -c pnpm --filter @brinketask/core test` | 7 passed (7) | **298 passed (298)** *(initial delivery, historical)* |
| Node `v26.12.1` (host) | Native `globalThis.Temporal` | `pnpm --filter @brinketask/core test` | 7 passed (7) | **298 passed (298)** *(initial delivery, historical)* |

Counts are identical across Node 24 (polyfill) and Node 26 (native). Superseded by Fix round 1 (357), Fix round 2 (371), and Fix round 3 (**400**, final).

## Core Bundle Size Impact

Measured identically across `origin/main` and the branch commits using `rolldown@1.4.0` (`format: 'esm'`, `minify: true`, `external: ['zod']`) and Node 24 `zlib.gzipSync`:

```sh
nix develop -c sh -c '
TMP_BASE=$(mktemp -d); trap "rm -rf \"$TMP_BASE\"" EXIT
git archive origin/main packages/core/src | tar -x -C "$TMP_BASE"
node --input-type=module -e "
  import { gzipSync } from \"node:zlib\";
  import { rolldown } from \"./apps/server/node_modules/rolldown/dist/index.mjs\";
  for (const [label, input] of [
    [\"origin/main\", \"$TMP_BASE/packages/core/src/index.ts\"],
    [\"HEAD\", \"packages/core/src/index.ts\"],
  ]) {
    const b = await rolldown({ input, external: [\"zod\"] });
    const { output } = await b.generate({ format: \"esm\", minify: true });
    const code = Buffer.from(output[0].code, \"utf8\");
    console.log(label, code.length, \"B min /\", gzipSync(code).length, \"B gz\");
  }
"'
```

| Bundle | Minified | Gzipped | Notes |
| --- | ---: | ---: | --- |
| `origin/main` baseline (`packages/core/src/index.ts`, `zod` external) | `0.7 kB` (673 B) | `0.4 kB` (427 B) | Measured directly from `origin/main` with the command above |
| Spike-equivalent at Fix round 1 (`07e5730`; `rrule` + `recurrence` + `reminders` + `temporal` + `time-zone` + `errors`, 0 deps) | `24.4 kB` (24,986 B) | `7.3 kB` (7,456 B) | Historical (Fix round 1): CLDR→IANA table, Temporal check, memoization, O(1) overdue fast-skip |
| Pure domain engine at Fix round 1 (`07e5730`; `+ dates.ts`, 0 deps) | `26.1 kB` (26,677 B) | `7.6 kB` (7,777 B) | Historical (Fix round 1): includes `isOverdue`, `taskCivilDateInProfileZone`, snooze helpers |
| Full `@brinketask/core` at Fix round 1 (`07e5730`, historical) | `29.6 kB` (30,317 B) | `8.4 kB` (8,649 B) | Historical delta over `origin/main`: `+29,644 B` min / `+8,222 B` gz |
| Full `@brinketask/core` at Fix round 2 (`8032b70`, historical) | `30.5 kB` (31,224 B) | `8.8 kB` (8,989 B) | Historical delta over `origin/main`: `+30,551 B` min / `+8,562 B` gz |
| Standalone generated link table (`zone-links.generated.ts`, tzdata `2026a`, 135 links) | `4.5 kB` (4,614 B) | `1.6 kB` (1,656 B) | Net impact over previous hand-written table (`6a4a361` → `7e1b6d3`): **`+3,124 B` min / `+1,101 B` gz** |
| **Full `@brinketask/core` at Fix round 3 (`7e1b6d3`, current)** | **`33.8 kB` (34,563 B)** | **`9.9 kB` (10,141 B)** | Exact delta over `origin/main`: **`+33,890 B` min (`+33.1 kB`) / `+9,714 B` gz (`+9.5 kB`)** |
| `apps/web` production bundle (`vite build`) | `430.65 kB` | `132.47 kB` | Unchanged from Fix round 1 (0 B overhead while recurrence is unused) |
| `apps/server` lazy polyfill chunk (`dist/global.esm-*.js`) | `178.66 kB` (unminified ESM) | — | Loaded at runtime only when `globalThis.Temporal === undefined` |

## Zero `Date` Usage Check

`git grep -n "new Date\|Date\.now" packages/core/src` returned **0 matches** (empty output across both source and test files).

## Verification Commands & Output Tails

- **`nix develop -c sh -c 'pnpm -r typecheck && pnpm -r test && pnpm -r build && pnpm lint'`:**
  ```text
  packages/core typecheck: Done
  apps/server typecheck: Done
  apps/web typecheck: Done
  packages/core test: Test Files 7 passed (7), Tests 298 passed (298)
  apps/server test: Test Files 13 passed | 2 skipped (15), Tests 147 passed | 53 skipped (200)
  apps/web test: Test Files 2 passed (2), Tests 5 passed (5)
  packages/core build: Done
  apps/server build: main.js (869.11 kB) + global.esm-WD3H8PFZ.js (178.66 kB)
  apps/web build: dist/assets/index-1lX266Y-.js 431.38 kB | gzip: 132.78 kB
  eslint . && prettier --check .: All matched files use Prettier code style!
  ```
- **Node 26 core tests (`v26.12.1`, native Temporal):**
  ```text
  Test Files  7 passed (7)
       Tests  298 passed (298)
  ```
- **Node 24 core tests (`v24.22.3`, guarded `temporal-polyfill/global`):**
  ```text
  Test Files  7 passed (7)
       Tests  298 passed (298)
  ```
- **`nix build --no-link .#brinketask && nix flake check`:**
  ```text
  running 24 flake checks...
  building '...-brinketask-quality-0.0.0.drv'...
  building '...-vm-test-run-brinketask-nixos-login.drv'...
  building '...-vm-test-run-brinketask.drv'...
  all checks passed!
  ```
- **Static hygiene checks:**
  - `git grep -n "new Date\|Date\.now" packages/core/src` → clean (0 hits)
  - `git diff --stat origin/main -- spikes/` → clean (0 files touched)
  - `git diff --check origin/main...HEAD` → clean
  - Secret / internal IP / home path grep on diff → clean

## Fix round 1

Addressed every IMPORTANT and MINOR finding from `reviews/PR9-r1-gpt.md` and `reviews/PR9-r1-claude.md`.

### Items & Commits

| # | Item | Commit(s) |
| -: | --- | --- |
| 1 | Time-zone canonicalization: IANA primary ids, never CLDR legacy names (`CLDR_LEGACY_TO_IANA_PRIMARY` table after `Intl` resolution) | `df4bbdf` |
| 2 | Reject zones outside the supported primary zone set or rejected by lazy `Temporal` construction (e.g. `SystemV/EST5`) | `4773f7a` |
| 3 | Performance: bounded `Map` memoization in `normalizeRegionTimeZone`, internal non-validating `resolveWallClockValidated`, O(1) civil fast-skip + near-cutoff instant comparison in `nextOccurrence` | `63970db`, `c582aa2` |
| 4 | Strict input schemas (`z.strictObject`) rejecting unknown/misspelled keys (`unknown_field`) and mixed reminder shapes (`invalid_reminder_shape`) | `42f7f7d` |
| 5 | "Tomorrow" snooze keeps the fired reminder's wall-clock time (`reminderFireAt`) in effective zone (all-day keeps user default); decision recorded in `DECISIONS.md` | `00aee5f`, `c582aa2` |
| 6 | `custom` editor preset unconditionally emits `RSCALE=GREGORIAN;SKIP=BACKWARD` for MONTHLY/YEARLY and never emits `RSCALE`/`SKIP` for DAILY/WEEKLY; removed `skip` option | `8f034f2` |
| 7 | Stable error codes on reminder and date literal discriminators (`invalid_reminder_kind`, `invalid_date_kind`) + full Zod leak audit | `a10df99` |
| 8 | Split `/me` schemas: `meResponseSchema` (`meSchema` alias, used by `apps/web`) accepts `timeZone` as plain non-empty string; `meInputSchema` keeps `regionTimeZoneSchema` | `07e5730` |
| 9 | Re-measured `origin/main` vs `HEAD` bundle size with the exact same Rolldown 1.4.0 command and corrected table & delta above | this commit |
| 10 | Added this "Fix round 1" section to the report | this commit |

### Tests Added (+59 core tests: 298 → 357; +1 web test: 5 → 6)

- `packages/core/src/time-zone.test.ts` (+47 tests): table-driven tests verifying modern IANA primary ids (`Asia/Kolkata`, `Europe/Kyiv`, `Asia/Ho_Chi_Minh`, `America/Argentina/Buenos_Aires`, `Pacific/Kanton`, etc.) return unchanged, all CLDR legacy aliases (including Argentina `America/*` ids, `Asia/Calcutta`, `Europe/Kiev`, `Asia/Saigon`, `Pacific/Enderbury`, `Asia/Katmandu`, `Asia/Rangoon`, `America/Godthab`, `Atlantic/Faeroe`, `Pacific/Truk`, `Pacific/Ponape`, `Africa/Asmera`) map to their IANA primaries, and `SystemV/EST5` / `SystemV/EST5EDT` / `SystemV/CST6` are rejected with `code: 'invalid_time_zone'`.
- `packages/core/src/schemas.test.ts` (+3 tests): carrying parsed zones from `taskDateInputSchema` through `computePinnedDueAt`, `resolveTaskInstant`, `taskCivilDateInProfileZone`, and `isOverdue`; `SystemV/EST5` rejection with `'invalid_time_zone'`; unknown/misspelled keys (`timezone`, `bogus`) and mixed reminder shapes (`{kind:'offset', offsetMinutes:0, daysBefore:2}`, `{kind:'offset', offsetMinutes:10, atTime:'09:00'}`) rejected with `'unknown_field'` / `'invalid_reminder_shape'`; direct tests on `offsetReminderInputSchema` and `allDayReminderInputSchema` verifying `'invalid_reminder_kind'` and zero English Zod leaks; split `meResponseSchema` vs `meInputSchema` tests.
- `packages/core/src/recurrence.test.ts` (+3 tests): overdue fast-skip correctness regression (`COUNT`, `UNTIL`, `skippedOverdueCount`, `WEEKLY` with `INTERVAL=2`/`BYDAY`/`WKST=SU`, pinned `America/New_York`, `Europe/Madrid` spring-forward landing); performance guard tests (< 150 ms for 10 years overdue daily, < 1000 ms for 100 years overdue daily).
- `packages/core/src/dates.test.ts` (+4 tests): "30 min before 09:00" snoozed to Tomorrow → 08:30 next day; non-zero offset across both `Europe/Madrid` spring-forward and fall-back transitions (including gap shift and overlap first-instant selection); pinned NY 30-min offset snooze; end-to-end `computeReminderFireAt` → `computeSnoozeTomorrow` across both Madrid DST transitions.
- `packages/core/src/rrule.test.ts` (+2 tests): `custom` daily preset never emits `RSCALE`/`SKIP`; runtime `skip` override ignored for `MONTHLY`/`YEARLY` (always `BACKWARD`) and `DAILY`/`WEEKLY` (never emitted).
- `apps/web/src/App.test.tsx` (+1 test): `/api/v1/me` response carrying a server-accepted zone string unknown to browser ICU renders cleanly without throwing.

### Performance Timings (Before vs After)

Measured against built `packages/core/dist/index.js` on Node `v26.12.1` (native `Temporal`) and Node `v24.22.3` (`temporal-polyfill@1.0.9`):

| Benchmark | Node 26 Before | Node 26 After | Node 24 Before | Node 24 After |
| --- | ---: | ---: | ---: | ---: |
| Daily 09:00 `Europe/Madrid`, 10y overdue (`2016-01-01` → `2026-12-11`, 3,997 skipped, cold first call incl. ICU init) | 374.2 ms | **20.3 ms** | 535.0 ms | **26.7 ms** |
| Daily 09:00 `Europe/Madrid`, 100y overdue (`1926-01-01` → `2026-01-01`, 36,525 skipped) | 3,777.8 ms | **0.3 ms** | 5,393.6 ms | **1.3 ms** |
| `normalizeRegionTimeZone('Europe/Madrid')` × 10,000 | 787.3 ms | **2.5 ms** | 1,177.1 ms | **2.3 ms** |

### Final Test Counts (Fix round 1)

| Suite / Runtime | Temporal Source | Test Files | Tests |
| --- | --- | ---: | ---: |
| `packages/core` on Node `v26.12.1` | Native `globalThis.Temporal` | 7 passed (7) | **357 passed (357)** |
| `packages/core` on Node `v24.22.3` (`nix shell nixpkgs#nodejs_24`) | `temporal-polyfill@1.0.9` | 7 passed (7) | **357 passed (357)** |
| `apps/server` (`pnpm -r test`, Node `v24.22.3`) | `temporal-polyfill@1.0.9` | 13 passed \| 2 skipped (15) | **147 passed \| 53 skipped (200)** |
| `apps/web` (`pnpm -r test`, Node `v24.22.3`) | — | 2 passed (2) | **6 passed (6)** |

## Fix round 2

Addressed every finding from `reviews/PR9-r2-gpt.md` and `reviews/PR9-r2-claude.md`.

### Items & Commits

| # | Item | Commit(s) |
| -: | --- | --- |
| 1 | Snooze "Tomorrow" civil date derived from action instant `now` in effective zone + 1 day, keeping fired reminder wall-clock time (all-day: user default time), always strictly after `now`; updated `computeSnoozeTomorrow(task, now, reminderFireAt, context)`, `computeSnoozeFireAt`, `DECISIONS.md`, and `docs/domain/recurrence.md` | `dc91f30` |
| 2 | Time-zone validation: canonicalize CLDR legacy / IANA backward links (`EST5EDT` → `America/New_York`, `CST6CDT` → `America/Chicago`, `MST7MDT` → `America/Denver`, `PST8PDT` → `America/Los_Angeles`, `US/*`, `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`, etc.) BEFORE any membership check; accept every valid id `Temporal` resolves with normalized `Intl.supportedValuesOf('timeZone')` fallback when `Temporal` is unavailable; keep rejecting `SystemV/*`, fixed offsets and `Etc/GMT±N` | `a719344` |
| 3 | Report consistency: updated pre-fix bullets describing `task.dueTime` snoozing and storing CLDR IDs (`Europe/Kiev` / `Asia/Calcutta`), and added this "Fix round 2" section | this commit |

### Tests Added (+14 core tests: 357 → 371)

- `packages/core/src/dates.test.ts` (+4 tests, plus strict `result > now` invariant asserted across all `computeSnoozeTomorrow` and `computeSnoozeFireAt` cases):
  - All-day reminder fired March 1 06:00 UTC, acted March 2 08:00 UTC → March 3 06:00 UTC (never in the past).
  - Timed reminder fired 23:50 and acted on at 00:10 the next civil day → civil day after the action at 23:50.
  - Timed reminder fired March 1 08:30 and acted on March 2 10:00 → March 3 08:30.
  - Pinned `America/New_York` reminder fired 23:50 NY and acted 00:10 next day NY → civil day after action in NY at 23:50 NY.
  - Retained all same-day action cases (08:30 example, both `Europe/Madrid` DST transitions, pinned NY 21:00).
- `packages/core/src/time-zone.test.ts` (+10 tests):
  - Table-driven normalization of `EST5EDT`/`est5edt` → `America/New_York`, `CST6CDT`/`cst6cdt` → `America/Chicago`, `MST7MDT`/`mst7mdt` → `America/Denver`, `PST8PDT`/`pst8pdt` → `America/Los_Angeles`, and `Etc/Greenwich` → `UTC`.
  - Unit test stubbing `Intl.supportedValuesOf` and `Intl.DateTimeFormat` (`resolvedOptions`) to newer ECMA-402 behaviour (supported list = IANA primaries, `resolvedOptions` returns input id) verifying `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`, `US/Eastern` → `America/New_York`, the four POSIX backward links, and `SystemV/EST5` / `Etc/GMT+5` rejection both with `Temporal` present and via the normalized `Intl.supportedValuesOf` fallback without `Temporal`.
- `packages/core/src/schemas.test.ts` (expanded existing end-to-end zone test):
  - Carries `EST5EDT`, `CST6CDT`, `MST7MDT`, and `PST8PDT` through `taskDateInputSchema`, `computePinnedDueAt`, `resolveTaskInstant`, `taskCivilDateInProfileZone`, `isOverdue`, and `computeReminderFireAt`.

### Final Test Counts (Fix round 2)

| Suite / Runtime | Temporal Source | Test Files | Tests |
| --- | --- | ---: | ---: |
| `packages/core` on Node `v26.12.1` | Native `globalThis.Temporal` | 7 passed (7) | **371 passed (371)** |
| `packages/core` on Node `v24.22.3` (`nix shell nixpkgs#nodejs_24`) | `temporal-polyfill@1.0.9` | 7 passed (7) | **371 passed (371)** |
| `apps/server` (`pnpm -r test`, Node `v24.22.3`) | `temporal-polyfill@1.0.9` | 13 passed \| 2 skipped (15) | **147 passed \| 53 skipped (200)** |
| `apps/web` (`pnpm -r test`, Node `v24.22.3`) | — | 2 passed (2) | **6 passed (6)** |

## Fix round 3

Addressed every finding from `reviews/PR9-r3-gpt.md` and `reviews/PR9-r3-claude.md`.

### Items & Commits

| # | Item | Commit(s) |
| -: | --- | --- |
| 1 | Tomorrow snooze across cross-midnight fall-back overlaps (`computeSnoozeTomorrow`, timed and all-day paths): resolve with `disambiguation: 'compatible'` first; if at or before `now`, resolve the same wall-clock date-time with `disambiguation: 'later'` (and fall back to the next civil day if still not after `now`) so `result > now` always holds; added `America/St_Johns` 2009-11-01 regression tests through `computeSnoozeFireAt` and updated `docs/domain/recurrence.md` | `6a4a361` |
| 2 | Complete, versioned IANA link → primary mapping: added `packages/core/scripts/gen-zone-links.mjs` and generated `packages/core/src/zone-links.generated.ts` (135 regional links, frozen & sorted, chain-resolved, excluding `Etc/*` targets) from official IANA tzdata `2026a` (`https://data.iana.org/time-zones/releases/tzdata2026a.tar.gz`, matching the Node 24 runtime's ICU tzdata, with `PACKRATDATA=backzone PACKRATLIST=zone.tab` primary preservation); replaced the hand-written table in `packages/core/src/time-zone.ts`, canonicalized via the table before validation, fixed the stale cache comment, updated `docs/domain/recurrence.md`, and extended tests | `7e1b6d3` |
| 3 | Report consistency: labelled historical round-1 (`07e5730`) and round-2 (`8032b70`) bundle rows with their commits, recorded current round-3 (`7e1b6d3`) measurements and generated-table bundle impact against the `673` / `427 B` `origin/main` baseline, and added this "Fix round 3" section | this commit |

### Generated Table Bundle-Size Impact

Measured with `rolldown@1.4.0` (`format: 'esm'`, `minify: true`, `external: ['zod']`) and Node 24 `zlib.gzipSync`:

- `zone-links.generated.ts` standalone (135 links, tzdata `2026a`): **`4,614 B` min (`4.5 kB`) / `1,656 B` gz (`1.6 kB`)**.
- Net impact on `@brinketask/core` replacing the hand-written table (`6a4a361`: `31,439` / `9,040 B` → `7e1b6d3`: `34,563` / `10,141 B`): **`+3,124 B` min (`+3.1 kB`) / `+1,101 B` gz (`+1.1 kB`)**.
- Total `@brinketask/core` at `7e1b6d3` vs `origin/main` (`673` / `427 B`): **`34,563 B` min / `10,141 B` gz** (delta **`+33,890 B` min / `+9,714 B` gz**).
- `apps/web` production bundle (`vite build`): unchanged at **`430.65 kB` / `132.47 kB` gz** (0 B overhead).

### Tests Added (+29 core tests: 371 → 400)

- `packages/core/src/dates.test.ts` (+2 tests, both exercised through `computeSnoozeTomorrow` and `computeSnoozeFireAt`):
  - Timed task in `America/St_Johns`, reminder fired at local `2009-11-01T00:00` (`02:30Z`), action at `2009-11-01T02:40Z` (`2009-10-31 23:10-03:30` after rollback) → `2009-11-01T03:30Z` (`> now`).
  - All-day task in `America/St_Johns` with `defaultAllDayReminderTime: 00:00`, same firing and action instants → `2009-11-01T03:30Z` (`> now`).
- `packages/core/src/time-zone.test.ts` (+27 tests):
  - Table-driven normalization tests for `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `GB` → `Europe/London`, `CET` / `MET` → `Europe/Brussels`, `EET` → `Europe/Athens`, `WET` → `Europe/Lisbon`, `MST` → `America/Phoenix`, `HST` → `Pacific/Honolulu`, `Australia/ACT` → `Australia/Sydney`, `Brazil/East` → `America/Sao_Paulo`, `America/Montreal` → `America/Toronto`, `NZ` → `Pacific/Auckland`, `ROC` → `Asia/Taipei`, `Iceland` → `Atlantic/Reykjavik`, plus ECMA-402 / `zone.tab` primary preservation (`Europe/Amsterdam`, `Europe/Stockholm`, `Europe/Oslo`, `Atlantic/Reykjavik`).
  - Rejection tests for `Factory`, `Etc/Unknown`, and `constructor` (prototype-key safety via `Object.hasOwn`).
  - Extended the stubbed newer-ECMA-402 two-mode test (with and without `Temporal`) with `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `GB` → `Europe/London`, and `CET` → `Europe/Brussels`.
  - Added table-invariant test verifying `IANA_ZONE_LINKS` is frozen, lowercase-sorted, every value is a valid primary (never itself a key in the table, normalizes to itself, valid in `Temporal`), no value starts with `Etc/`, and every key normalizes to its mapped primary.

### Final Test Counts (Fix round 3)

| Suite / Runtime | Temporal Source | Test Files | Tests |
| --- | --- | ---: | ---: |
| `packages/core` on Node `v26.12.1` | Native `globalThis.Temporal` | 7 passed (7) | **400 passed (400)** |
| `packages/core` on Node `v24.22.3` (`nix shell nixpkgs#nodejs_24`) | `temporal-polyfill@1.0.9` | 7 passed (7) | **400 passed (400)** |
| `apps/server` (`pnpm -r test`, Node `v24.22.3`) | `temporal-polyfill@1.0.9` | 13 passed \| 2 skipped (15) | **147 passed \| 53 skipped (200)** |
| `apps/web` (`pnpm -r test`, Node `v24.22.3`) | — | 2 passed (2) | **6 passed (6)** |
