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
   - Resolves IANA links to the runtime's primary identifier via `Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone` (e.g. `US/Eastern` → `America/New_York`, `Europe/Belfast` → `Europe/London`), maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, `Etc/GMT`, `GMT0`, `Greenwich`, `Etc/UCT`, `Etc/Universal`, `Etc/Zulu`) to `UTC`, case-normalizes regional zones, and keeps rejecting fixed offsets (`+01:00`, `-0530`, `Z`) and `Etc/GMT±N` / `GMT±N`.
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
   - Ported the spike's `rrule` and `recurrence` tests (dropping only rejected-candidate / `@js-temporal/polyfill` tests) and added comprehensive tests for the Phase 1a weekly-with-2-reminders scenario, DST spring-forward/fall-back occurrences and reminders, floating zone re-resolution, time zone normalization, `reminders.ts`, `dates.ts`, `schemas.ts`, and `apps/server/src/ensure-temporal.test.ts` (**298 tests in `packages/core`**, identical on Node 24 and Node 26).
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

- **[Review] `computeSnoozeTomorrow` for pinned datetime tasks:** For `dateKind: 'datetime'`, "tomorrow" is computed as `now` converted to the task's `effectiveZone` + 1 civil day, then resolved at `task.dueTime` in `effectiveZone` (`disambiguation: 'compatible'`). For floating and all-day tasks `effectiveZone === userTimeZone`. For pinned tasks (e.g. `21:00 America/New_York` firing at `03:00` next day in `Europe/Madrid`), using `effectiveZone` guarantees the snoozed instant is ~24 h later rather than jumping 48 h (or landing in the past for extreme UTC-10/UTC+14 zone pairs) and preserves the pinned wall-clock time across mismatched EU/US DST transition weeks.
- **[Review] `isOverdue` boundary at exact instant equality (`dueInstant === now`):** Returns `false` (`Temporal.Instant.compare(dueInstant, now) < 0`), matching SPEC §5.3 ("when its instant has passed"): at the exact scheduled instant a task is due now, and becomes overdue strictly after.
- **[Review] Reminder upper bounds in Zod schemas:** `MAX_REMINDER_DAYS_BEFORE = 365` and `MAX_REMINDER_OFFSET_MINUTES = 525_600` (365 days) prevent unbounded arithmetic abuse while allowing reminders up to a full year before a task.
- **[Review] `apps/server/rolldown.config.ts` chunked output (`dir: 'dist'`, `entryFileNames: 'main.js'`):** Allows `temporal-polyfill/global` to live in a separate lazy chunk (`dist/global.esm-*.js`) instead of being eagerly parsed on Node 26+. `nix/package.nix` already copies the entire `apps/server/dist/` directory and executes `dist/main.js`.
- **[Review] CLDR canonical IDs from `Intl.DateTimeFormat`:** V8/ICU resolves links like `US/Eastern` → `America/New_York` and `Europe/Belfast` → `Europe/London`, while retaining CLDR primary IDs such as `Europe/Kiev` and `Asia/Calcutta` (matching `Intl.supportedValuesOf('timeZone')`). This matches the brief's "resolve IANA links to their primary id where the runtime allows it".

## Test Counts (Node 24 vs Node 26)

| Runtime | Temporal Source | Command | Test Files | Tests |
| --- | --- | --- | ---: | ---: |
| Node `v24.22.3` (Nix devShell) | `temporal-polyfill@1.0.9` (guarded bootstrap) | `nix develop -c pnpm --filter @brinketask/core test` | 7 passed (7) | **298 passed (298)** |
| Node `v26.12.1` (host) | Native `globalThis.Temporal` | `pnpm --filter @brinketask/core test` | 7 passed (7) | **298 passed (298)** |

Counts are identical across Node 24 (polyfill) and Node 26 (native).

## Core Bundle Size Impact

Measured identically to `spikes/recurrence/VERDICT.md` using `rolldown@1.4.0` (`format: 'esm', minify: true`) + Node `zlib.gzipSync`:

| Bundle | Minified | Gzipped | Notes |
| --- | ---: | ---: | --- |
| Pre-P1-T1 baseline (`version` + `meta` + `me` + `time-zone`, `zod` external) | `1.5 kB` (1,499 B) | `0.8 kB` (845 B) | Baseline before P1-T1 |
| Spike-equivalent (`rrule` + `recurrence` + `reminders` + `temporal` + `time-zone` + `errors`, 0 deps) | `21.6 kB` (22,085 B) | `6.4 kB` (6,580 B) | Spike was `18.8 kB` / `5.6 kB`; delta from `custom` preset, ISO parsers, UTC/link zone logic, typed error codes |
| Pure domain engine (`+ dates.ts`, 0 deps) | `23.1 kB` (23,656 B) | `6.7 kB` (6,888 B) | Includes `isOverdue`, `taskCivilDateInProfileZone`, snooze helpers |
| Full `@brinketask/core` (`dist/index.js`, `zod` external) | `26.0 kB` (26,662 B) | `7.4 kB` (7,572 B) | Net impact over baseline: **`+24.5 kB` min / `+6.6 kB` gz** |
| `apps/web` production bundle (`vite build`) | `431.38 kB` | `132.78 kB` | Baseline was `432.14 kB` / `132.86 kB` (0 B overhead while unused, tree-shaken via `"sideEffects": false`) |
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
