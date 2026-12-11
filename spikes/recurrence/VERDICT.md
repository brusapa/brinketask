# P0-S1 Verdict — Recurrence Library & Temporal Strategy

Date: 2026-12-10 (updated 2026-12-11 after round-4 review)
Spike package: `spikes/recurrence/`
Spec reference: `SPEC-MVP.md` §5.3–5.5, `DATA-MODEL.md` (`tasks`, `task_completions`, `reminders`, `reminder_jobs`), `DECISIONS.md`

## Recommendation (TL;DR)

**Use a small, hand-written RFC 5545 / RFC 7529 RRULE subset engine built directly on the Temporal API** in `packages/core` (zero external recurrence dependencies, `18.8 kB` minified / `5.6 kB` gzipped), targeting **Node >= 26 with native `globalThis.Temporal`** on the server and pairing it with a **conditional, lazy `temporal-polyfill` (`1.0.9`, MIT)** bootstrap as the sole fallback for environments without native `Temporal` (e.g. Node 24 LTS, Safari < 27.3).

Why not `rrule-temporal` (the spec's initial hypothesis)? Empirical testing against `rrule-temporal@2.3.1` exposed **two direct mismatches** with `SPEC-MVP.md` §5.3–5.4 plus a heavy bundle penalty:

1. **DST spring-forward omission:** `rrule-temporal` omits occurrences whose local wall-clock time falls in a DST gap (`Europe/Madrid` `2026-03-29 02:30` and `America/New_York` `2026-03-08 02:30` are dropped completely) instead of shifting forward (`02:30 → 03:30`, `disambiguation: 'compatible'`) as `SPEC-MVP.md` §5.3 mandates.
2. **Day 31 clamping fails with explicit `BYMONTHDAY=31` even under RFC 7529:** While `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY` (implicit day from `DTSTART`) clamps Jan 31 → Feb 28 → Mar 31, adding explicit `BYMONTHDAY=31` (or `BYMONTHDAY=30`) in `rrule-temporal@2.3.1` still **skips February and April** (`2026-01-31, 2026-03-31, 2026-05-31`). Working around both issues requires running `rrule-temporal` in UTC all-day mode *and* rewriting `BYMONTHDAY` into `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`, which still forces us to parse/rewrite RRULEs ourselves while paying **`50.3 kB` gzipped** (because `rrule-temporal` statically inlines its own copy of `temporal-polyfill`).

Why not `rrule` (jkbrzt)? Disqualified: legacy `Date` engine (violates `SPEC-MVP.md` §3), unmaintained since Nov 2023, floating pseudo-UTC `Date` output coupled to host `TZ` rather than real instants, no RFC 7529 `RSCALE`/`SKIP` Day 31 clamping, and non-inclusive `UNTIL=YYYYMMDD` on timed rules.

---

## 1. Temporal Support (Node 24, Node 26, Browsers, Polyfills)

### Runtime & Browser Matrix (as of December 2026)

| Runtime / Browser | Native `globalThis.Temporal` | Notes |
| --- | --- | --- |
| **Node.js 24 LTS** | Not enabled by default | Absent in stock Node 24 (verified on `v24.22.3`). Experimental `--harmony-temporal` exists but is rejected in `NODE_OPTIONS` and is **not** recommended. Use the guarded `temporal-polyfill/global` fallback. |
| **Node.js 26+** | Native (unflagged, since 26.0.0) | **Target server runtime.** Verified on `v26.12.1`: full `Temporal` namespace built in (`tzdata 2026e`). |
| **Chrome / Edge** | Native (unflagged, since v144, Jan 2026) | 0 kB polyfill needed. |
| **Firefox** | Native (unflagged, since v139, May 2025) | 0 kB polyfill needed. |
| **Safari / WebKit** | Rolling out (v27.3 beta/preview) | Older stable Safari / iOS Safari require the guarded polyfill. |
| **TypeScript** | Native lib types (`TS >= 6.0`, tested on `7.0.2`) | `"lib": ["ES2024", "ESNext.Temporal"]` provides full `Temporal` global types with zero external `@types`. |

### Polyfill Candidates

Measured with `rolldown` (`format: 'esm', minify: true`) + gzip:

| Package | Version | License | Last Modified | Minified | Gzipped | Dependencies | Verdict |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `temporal-polyfill` | `1.0.9` | MIT | 2026-11-29 | `55.3 kB` (`57.6 kB` `/global`) | `18.2 kB` (`19.0 kB` `/global`) | `temporal-spec`, `temporal-utils` | **Recommended** (native `BigInt`, active, 2.4x smaller, supports `/global` shim) |
| `@js-temporal/polyfill` | `0.5.1` | ISC | 2025-03-31 | `156.2 kB` | `44.4 kB` | `jsbi` | Not recommended (bundles `JSBI`, stale spec snapshot, no global shim) |

### Polyfill Loading Strategy for BrinkeTask

- `packages/core` MUST **not** statically import a polyfill and MUST **not** call `Temporal.*` at module top-level (avoiding import-order crashes before lazy polyfill installation). It consumes `globalThis.Temporal` directly.
- **Web (`apps/web`)**: Gate once at app entry before mounting React:
  ```ts
  if (typeof globalThis.Temporal === 'undefined') {
    await import('temporal-polyfill/global');
  }
  ```
  Chrome 144+, Firefox 139+, and Safari 27.3+ pay **0 kB** over the wire; older Safari dynamically fetches `19.0 kB` gzipped.
- **Server (`apps/server`)**: Target **Node >= 26** (native `Temporal`, nothing loaded). If an environment (such as a CI runner or NixOS host) runs Node 24 LTS, the **only** supported fallback is the same guarded `await import('temporal-polyfill/global')` bootstrap at process/test startup (as wired into `spikes/recurrence/src/ensure-temporal.ts` and `vitest.config.ts`). Do not rely on `--harmony-temporal` (experimental and disallowed in `NODE_OPTIONS`).
- **Parity verified**: `test/recurrence.test.ts` and `test/rrule.test.ts` pass all 206 tests on Node `v26.12.1` (native `Temporal`) and stock Node `v24.22.3` (via the guarded `temporal-polyfill/global` bootstrap), and explicitly verify byte-identical outputs between native `Temporal` and `temporal-polyfill/implementation`. `ensure-temporal.ts` classifies `globalThis.Temporal` heuristically as `native` (when core constructors report `[native code]`; note this is a heuristic—e.g. `.bind()` wrappers around a polyfill would be misreported as `native`), `polyfill` (when installed by the bootstrap or preloaded via `--import=temporal-polyfill/global`), or `pre-existing`.

---

## 2. Recurrence Candidates Evaluated

Bundle sizes measured identically via `rolldown` (`format: 'esm', minify: true`) + Node `zlib.gzipSync`:

| Candidate | Version | License | Maintenance Status | Minified | Gzipped | Uses `Temporal` | Notes |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `rrule-temporal` | `2.3.1` | MIT | Active (2026-12-04, used by `pg-boss`, `node-ical`) | `178.9 kB` (`193.6 kB` w/ `totext`) | `50.3 kB` (`55.4 kB` w/ `totext`) | Yes (`temporal-spec` + inlined `temporal-polyfill`) | Inlines a duplicate `temporal-polyfill` even when native `Temporal` is present; omits DST gap times; `RSCALE+BYMONTHDAY=31` bug. |
| `rrule` (jkbrzt) | `2.8.1` | BSD-3-Clause | Stale (last published 2023-11-10) | `44.1 kB` | `13.1 kB` | No (legacy `Date` floating pseudo-UTC) | Violates SPEC §3 (`Date`), host-TZ-dependent floating-UTC output, no RFC 7529 Day 31 clamping, non-inclusive `UNTIL=YYYYMMDD`. |
| **Hand-written Temporal engine** | workspace | project | Owned by `packages/core` | **`18.8 kB`** | **`5.6 kB`** | **Yes (100% native `Temporal`, zero `Date`)** | Exact SPEC §5.3–5.5 & RFC 7529 semantics, strict validation + bounds + horizon cap, O(1) fast-forward, zero runtime deps. |

---

## 3. Empirical Pass / Fail Matrix

Reproducible via `cd spikes/recurrence && TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval` (and full 206-test suite via `pnpm test`, verified on Node `v26.12.1` native and stock Node `v24.22.3` with guarded polyfill):

### Environment-Independent Matrix (`TZ=UTC` and `TZ=Europe/Madrid`)

| Requirement (SPEC §5.3–5.5) | `rrule-temporal@2.3.1` | `rrule@2.8.1` | Hand-written Temporal | Empirical Details |
| --- | :---: | :---: | :---: | --- |
| Daily / weekly (`BYDAY`) / monthly (day N, Nth & last weekday) / yearly + `INTERVAL` | PASS | PASS | PASS | All three generate standard intervals and `BYDAY` ordinals (`1MO`, `-1FR`, `5FR`, `BYMONTH=11;BYDAY=4TH`). Hand-written also expands `FREQ=YEARLY;BYMONTHDAY=n` across all 12 months per RFC 5545. |
| **Day 31 clamping (RFC 7529 `SKIP=BACKWARD`, no drift)**: `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=31` | **FAIL** (direct) / WORKAROUND | **FAIL** | **PASS** | Identical under both `TZ=UTC` and `TZ=Europe/Madrid`. `rrule-temporal` skips Feb/Apr (`2026-01-31, 2026-03-31, 2026-05-31, 2026-07-31`) despite `RSCALE=GREGORIAN;SKIP=BACKWARD`. `rrule` has no RFC 7529 support at all. Hand-written clamps ONLY when `SKIP=BACKWARD` is present (`01-31, 02-28, 03-31, 04-30`) and follows RFC 5545 omit semantics without it. |
| **DST spring-forward `Europe/Madrid` 02:30 → 03:30 (`01:30Z`)** | **FAIL** (direct) / WORKAROUND | **NOT COMPARABLE** | **PASS** | `rrule-temporal` drops `2026-03-29` completely under both `TZ=UTC` and `TZ=Europe/Madrid` (returns `Mar 28, Mar 30, Mar 31`). `rrule` outputs floating pseudo-UTC `Date` values shifted by host `TZ` (`2026-03-29T00:30:00.000Z` under `TZ=UTC`; `2026-03-29T02:30:00.000Z` under `TZ=Europe/Madrid`), not comparable to true UTC instants. Hand-written returns `2026-03-29T03:30:00+02:00` (`01:30Z`) under both `TZ` settings. |
| **DST spring-forward `America/New_York` 02:30 → 03:30 (`07:30Z`)** | **FAIL** (direct) / WORKAROUND | **NOT COMPARABLE** | **PASS** | `rrule-temporal` drops `2026-03-08` completely under both `TZ` settings. `rrule` outputs floating pseudo-UTC shifted by host `TZ` (`2026-03-08T07:30:00.000Z` under `TZ=UTC`; `2026-03-08T08:30:00.000Z` under `TZ=Europe/Madrid`). Hand-written returns `2026-03-08T03:30:00-04:00` (`07:30Z`) under both `TZ` settings. |
| **DST fall-back `Europe/Madrid` 02:30 (`00:30Z`, first instant)** | PASS | **NOT COMPARABLE** | **PASS** | `rrule-temporal` picks first instant (`00:30Z`) under both `TZ` settings. `rrule` outputs floating pseudo-UTC shifted by host `TZ` (`2026-10-25T01:30:00.000Z` under `TZ=UTC`; `2026-10-25T02:30:00.000Z` under `TZ=Europe/Madrid`). Hand-written picks first instant (`+02:00` = `00:30Z`) under both `TZ` settings. |
| **`UNTIL=YYYYMMDD` inclusive civil date (no `Z`) on timed task** | PASS | **FAIL** | **PASS** | Identical under both `TZ` settings: `rrule-temporal` includes `2026-03-03 09:00` (count=3). `rrule` treats `20260303` as `00:00:00Z` and drops `2026-03-03 09:00` (count=2). Hand-written compares `PlainDate <= until` inclusively, stops cleanly on empty trailing periods, and strictly rejects `Z`/timestamps. |
| **`COUNT` + `repeat_from=due` overdue jump** | Custom layer needed | Custom layer needed | **PASS** | Hand-written models single-row `occurrence_count`, overdue skips consuming `COUNT`, and ensures omitted nonexistent dates never consume `COUNT`. |
| **`repeat_from=completion` (plain interval, profile-zone civil day)** | Custom layer needed | Custom layer needed | **PASS** | Explicit part allowlist (`FREQ`, `INTERVAL`, `COUNT`, `UNTIL`; rejects `WKST`, `RSCALE`/`SKIP`, `BY*`); civil day of completion taken in `userTimeZone`, advanced with Temporal `constrain` month arithmetic (Jan 31 + 1 month → Feb 28, independent of `SKIP`), preserving original wall-clock time in effective zone. |
| **Floating vs pinned IANA zones (case-normalized IDs, rejecting fixed offsets & `Etc/GMT±N`)** | Custom layer needed | **FAIL** | **PASS** | Rejects fixed offsets (`+01:00`, `Z`) and `Etc/GMT±N` aliases, accepts regional IANA identifiers and `UTC`, returns case-normalized Temporal `timeZoneId` without resolving IANA links (link → primary-id & UTC-alias resolution deferred to `packages/core`), resolves `effectiveZone = task.timeZone ?? userTimeZone`, populates `dueAt` only when pinned. |
| **Reminder `fire_at` (civil-day N days before + exact minutes, all-day)** | Custom layer needed | Custom layer needed | **PASS** | Timed reminders split `offsetMinutes` into `days = floor(m / 1440)` and `rest = m % 1440`, resolve `resolveWallClock(dueDate.subtract({ days }), dueTime, zone)` directly from civil parts (`compatible` DST disambiguation, so a DST-gap shift on `dueDate` does not leak into the earlier day), then subtract `rest` as exact elapsed minutes; all-day uses `daysBefore` + `atTime ?? defaultTime`. |
| **Zero `Date` usage (SPEC §3)** | PASS | **FAIL** | **PASS** | `rrule` is built on legacy `Date` (independently disqualifying it regardless of DST scoring). |

---

## 4. Why the Two-Stage Civil-First Architecture Wins

The key architectural insight from this spike is that **recurrence expansion and timezone/DST resolution should be strictly decoupled**:

1. **Stage 1 — Pure civil-date generation (`rrule.ts`):** Operates exclusively on `Temporal.PlainDate` (`YYYY-MM-DD`). Because civil dates have no DST gaps or offsets, an occurrence is *never* accidentally dropped on a spring-forward day, `UNTIL=YYYYMMDD` is a trivial inclusive `PlainDate` comparison passed into period iteration, and clamping `BYMONTHDAY=29..31` to `daysInMonth` happens strictly when RFC 7529 `RSCALE=GREGORIAN;SKIP=BACKWARD` is present (with **zero drift**).
2. **Stage 2 — Wall-clock instant resolution (`recurrence.ts`):** Converts `(PlainDate, PlainTime, effectiveZone)` via `Temporal.ZonedDateTime.from(..., { disambiguation: 'compatible' })`, guaranteeing SPEC §5.3 DST behavior (spring-forward shifted forward, fall-back picks first instant) and identical behavior across floating and pinned zones.
3. **Stage 3 — Reminder scheduling (`computeReminderFireAt`):** Computes `fire_at: Temporal.Instant` by building the day-shifted target directly from civil parts — `resolveWallClock(dueDate.subtract({ days }), dueTime, effectiveZone)` for `days = floor(offsetMinutes / 1440)` — and then subtracting `rest = offsetMinutes % 1440` as exact elapsed minutes (for `datetime`), or shifted civil date + wall-clock time (for `allday`).

Using `rrule-temporal` would force us to bypass its zoned engine anyway (to fix DST spring-forward omission) and rewrite `BYMONTHDAY` rules (to work around its `RSCALE+BYMONTHDAY=31` bug), leaving only a ~150-line civil-date generator that `rrule-temporal` charges `50.3 kB` gzipped to replace. Writing our focused parser/generator directly on `Temporal.PlainDate` gives us 100% control, strict validation and DoS bounds at the core boundary, O(1) multi-year fast-forward, and a **~9x smaller bundle**.

*Interoperability & stored format:* RFC 7529 (`RSCALE=GREGORIAN;SKIP=BACKWARD`) makes **missing month-day handling** standards-based rather than a private dialect — editor monthly and yearly presets unconditionally store `RSCALE=GREGORIAN;SKIP=BACKWARD` (both explicit `BYMONTHDAY` and implicit-day presets), while rules without `SKIP=BACKWARD` follow standard RFC 5545 omit semantics. Standards-compliant RFC 7529 §4.1 consumers agree on this month-day clamping behavior (note that `rrule-temporal@2.3.1` currently fails to apply `SKIP=BACKWARD` with explicit `BYMONTHDAY=31`, so swapping to a third-party library later requires one that implements RFC 7529 §4.1 correctly). This interoperability claim is intentionally scoped to RFC 7529 month-day handling: BrinkeTask stores `UNTIL` as an inclusive civil date (`YYYYMMDD`, no `Z`), whereas RFC 5545 §3.3.10 requires `UNTIL` to match `DTSTART`'s value type (and be UTC `YYYYMMDDTHHMMSSZ` for zoned `DTSTART`), so any future timed `.ics` export must translate the stored inclusive civil `UNTIL` for its `DTSTART` (e.g. end of that civil day in the task's zone converted to UTC, or floating `YYYYMMDDT235959` for floating `DTSTART`). Revisit this choice only if a post-MVP phase adds full RFC 5545 `.ics` import with arbitrary `BYSETPOS`, `BYYEARDAY`, `BYWEEKNO`, `RDATE`/`EXDATE`, or non-Gregorian `RSCALE` calendars — none of which are in the MVP (`SPEC-MVP.md` §2).

---

## 5. Proposed API Shape for `packages/core`

Module layout: `packages/core/src/recurrence/` (`rrule.ts`, `engine.ts`, `reminders.ts`, `schemas.ts`, `index.ts`).

### Core Types & Functions

```ts
// 1. RRULE parsing, validation, canonical RFC 5545/7529 serialization & preset builder
export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type RRuleRScale = 'GREGORIAN';
export type RRuleSkip = 'OMIT' | 'BACKWARD';
export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export interface ByDayRule { readonly nth?: number; readonly weekday: WeekdayCode; }

export const MAX_RRULE_INTERVAL = 999;
export const MAX_RRULE_INTERVAL_BY_FREQ: Readonly<Record<RRuleFreq, number>> = {
  DAILY: 999,
  WEEKLY: 999,
  MONTHLY: 999,
  YEARLY: 200,
};
export const MAX_RRULE_COUNT = 10_000;
export const MAX_RRULE_UNTIL_YEAR = 2200;
export const DEFAULT_HORIZON_YEARS = 200;
export const MAX_HORIZON_YEARS = 1000;

export interface ParsedRRule {
  readonly rscale?: RRuleRScale;
  readonly skip: RRuleSkip; // default 'OMIT'
  readonly freq: RRuleFreq;
  readonly interval: number;
  readonly byDay?: readonly ByDayRule[];
  readonly byMonthDay?: readonly number[]; // 1..31 or -1
  readonly byMonth?: readonly number[];
  readonly wkst: WeekdayCode;
  readonly count?: number;
  readonly until?: Temporal.PlainDate;
  readonly presentParts: readonly RRulePartKey[];
}

export class RecurrenceValidationError extends Error {}
export class RRuleParseError extends RecurrenceValidationError {}
export class RecurrenceExhaustedError extends Error {}

export type ParseRRuleMode = 'strict' | 'stored';
export interface ParseRRuleOptions { readonly mode?: ParseRRuleMode; }

export function parseRRule(input: string, options?: ParseRRuleOptions): ParsedRRule; // default 'strict' (YEARLY <= 200); 'stored' (1..999) ONLY for completion/skip
export function formatRRule(rule: ParsedRRule): string;
export function buildEditorRRule(preset: EditorRRulePreset): string;
export function assertHasOccurrence(
  rule: ParsedRRule | string,
  anchor: Temporal.PlainDate,
  options?: { readonly horizonYears?: number; readonly maxPeriods?: number },
): void; // enforces strict per-FREQ interval cap (RRuleParseError) for both string and ParsedRRule inputs
export function iterateCivilDates(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  options?: {
    readonly after?: Temporal.PlainDate;
    readonly until?: Temporal.PlainDate;
    readonly horizonYears?: number; // integer in 1..1000, default 200
    readonly maxPeriods?: number;
  },
): Generator<Temporal.PlainDate, void, undefined>;

// 2. Timezone & DST resolution (SPEC §5.3)
export function validateIanaTimeZone(timeZone: string): string; // case-normalizes Temporal timeZoneId (no link resolution); rejects fixed offsets & Etc/GMT±N
export function validateRepeatFromRule(rule: ParsedRRule, repeatFrom: RepeatFrom): void;

export function resolveEffectiveZone(
  taskTimeZone: string | null | undefined,
  userTimeZone: string,
): string;

export function resolveWallClock(
  date: Temporal.PlainDate,
  time: Temporal.PlainTime,
  timeZone: string,
): Temporal.ZonedDateTime; // always disambiguation: 'compatible'

// 3. TickTick-style occurrence advancement (SPEC §5.4)
export type RepeatFrom = 'due' | 'completion';
export type RecurringTask = AllDayRecurringTask | DateTimeRecurringTask;

export interface CompletionContext {
  readonly completedAt: Temporal.Instant;
  readonly userTimeZone: string;
}

export type NextOccurrenceResult =
  | {
      readonly status: 'next';
      readonly dateKind: 'allday' | 'datetime';
      readonly dueDate: Temporal.PlainDate;
      readonly dueTime: Temporal.PlainTime | null;
      readonly timeZone: string | null;
      readonly dueAt: Temporal.Instant | null;          // populated only when pinned (DATA-MODEL.md)
      readonly resolvedZdt: Temporal.ZonedDateTime | null;
      readonly occurrenceCount: number;                 // new tasks.occurrence_count
      readonly skippedOverdueCount: number;             // omitted overdue positions consumed
      readonly civilDayDelta: number;                   // for shifting subtask due_date (SPEC §5.4)
    }
  | {
      readonly status: 'ended';
      readonly reason: 'count' | 'until' | 'exhausted';
      readonly occurrenceCount: number;
      readonly skippedOverdueCount: number;
    };

export function nextOccurrence(
  task: RecurringTask,
  completion: CompletionContext,
  options?: { readonly horizonYears?: number }, // integer in 1..1000, default 200
): NextOccurrenceResult;

// 4. Reminder fire_at calculation (SPEC §5.5)
export type ReminderDefinition =
  | { readonly kind: 'offset'; readonly offsetMinutes: number }
  | { readonly kind: 'allday'; readonly daysBefore: number; readonly atTime: Temporal.PlainTime | null };

export function computeReminderFireAt(
  occurrence: OccurrenceForReminder,
  reminder: ReminderDefinition,
  context: {
    readonly userTimeZone: string;
    readonly defaultAllDayReminderTime?: Temporal.PlainTime; // defaults to 06:00
  },
): Temporal.Instant;
```

### Integration Notes for `packages/core` & `apps/server`

- **Bounds, create/update validation, stored-rule leniency & completion exhaustion:** On create/update, `parseRRule` (default `mode: 'strict'`) caps `INTERVAL × FREQ unit` within the 200-year calendar horizon (`DAILY`/`WEEKLY`/`MONTHLY`: `1..999`, `YEARLY`: `1..200`), enforces `COUNT` `1..10000` and `UNTIL` year `<= 2200`, and restricts negative `BYMONTHDAY` to `-1`; call `assertHasOccurrence(rule, anchor)` to enforce the same strict per-frequency interval cap (`rule.interval <= MAX_RRULE_INTERVAL_BY_FREQ[rule.freq]`, throwing `RRuleParseError`) for both string and `ParsedRRule` inputs and to reject rules that yield no occurrence within the 200-year horizon (e.g. `FREQ=YEARLY;INTERVAL=4;BYMONTH=2;BYDAY=5SU` from 2027) with `RecurrenceExhaustedError`. `apps/server` maps `RecurrenceValidationError` and create/update-time `RecurrenceExhaustedError` to HTTP `400`. On **complete or skip (`nextOccurrence`)**, a lenient stored-rule parse path (`mode: 'stored'`) accepts any `INTERVAL` in `1..999` for every `FREQ`, then applies count/cutoff/horizon logic so completing or skipping a stored task never throws because of a validation limit stricter than what may already be stored (malformed/unparseable syntax still throws `RRuleParseError`). Horizon exhaustion in `nextOccurrence` never throws: it ends the series cleanly with `{ status: 'ended', reason: 'count' | 'exhausted', ... }` (`'count'` when `COUNT` is set, `'exhausted'` otherwise). `RecurrenceExhaustedError` is reserved strictly for non-completion searches (`assertHasOccurrence`, `iterateCivilDates`, read-only preview/projection). `horizonYears` is validated as an integer in `1..1000` (`MAX_HORIZON_YEARS`, rejecting `0`, negatives, values above `1000`, and non-integers) with `RecurrenceValidationError` before any Temporal arithmetic or position consumption in `nextOccurrence` and in the exported search helpers (`iterateCivilDates`, `assertHasOccurrence`).
- **IANA time zone validation (follow-up for `packages/core`):** Use `validateIanaTimeZone` in Zod schemas and API boundaries. It rejects fixed numeric offsets (`+01:00`, `-05:00`, `Z`), fixed-offset aliases (`Etc/GMT±N`, `GMT±N`), and unknown zone strings, and returns the **case-normalized** Temporal `timeZoneId` (e.g. `"europe/madrid"` → `"Europe/Madrid"`, `"utc"` → `"UTC"`). It does **not** resolve IANA links (`"US/Eastern"` stays `"US/Eastern"`, `"Europe/Kiev"` stays `"Europe/Kiev"`). **Follow-up for the `packages/core` port:** add IANA link → primary-id resolution (e.g. `US/Eastern` → `America/New_York`) and map UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`) to `UTC`.
- **Editor presets (`buildEditorRRule`):** Use `buildEditorRRule` to produce canonical stored strings for `repeat_from=due` editor selections. Monthly and yearly presets unconditionally emit `RSCALE=GREGORIAN;SKIP=BACKWARD` (including implicit-day `monthly` and `yearly` presets) so clamping cannot silently drop for Jan 31 or Feb 29 anchors.
- **Subtask date shifting (`SPEC §5.4`):** `nextOccurrence` returns `civilDayDelta` directly so the completion transaction shifts each dated subtask by `subtask.dueDate.add({ days: result.civilDayDelta })` and recomputes subtask `due_at` and `reminder_jobs`.
- **`repeat_from = 'completion'` semantics:** Validated via an explicit allowlist of RRULE parts present in the source string: ONLY `FREQ`, `INTERVAL`, `COUNT`, and `UNTIL` are allowed (`WKST`, `RSCALE`, `SKIP`, `BYDAY`, `BYMONTHDAY`, `BYMONTH`, and `BYSETPOS` are rejected with a typed error, even when default-valued like `WKST=MO` or `RSCALE=GREGORIAN;SKIP=OMIT`). The civil day of completion is always taken in the user's profile zone (`users.time_zone`, per `SPEC §5.3`), including for pinned tasks, then advanced by `INTERVAL × FREQ unit` using Temporal `constrain` month/year arithmetic (Jan 31 + 1 month → Feb 28, Feb 29 + 1 year → Feb 28), independent of RFC 7529 `SKIP`, while keeping the task's original wall-clock time in its effective zone. Early completion may intentionally move the due date backwards (`civilDayDelta < 0`).
- **Timed "N days before" reminders across DST:** `computeReminderFireAt` splits `offsetMinutes` into `days = Math.floor(offsetMinutes / 1440)` and `rest = offsetMinutes % 1440`, builds the day-shifted target directly from civil parts — `resolveWallClock(occurrence.dueDate.subtract({ days }), occurrence.dueTime, effectiveZone)` (`disambiguation: 'compatible'`) — so a DST-gap shift on `dueDate` itself does not carry into the earlier day, and finally subtracts `rest` as exact elapsed minutes. Thus "1 day before 2026-03-29 02:30 `Europe/Madrid`" fires at `2026-03-28 02:30+01:00` (`01:30Z`), "1 day before 09:00" stays at `09:00` across DST transitions, and "90 minutes before" is exact elapsed time.
- **Future Calendar projection:** `iterateCivilDates` is already a lazy generator accepting `{ after, until }`, making a future read-only `projectOccurrences(task, rangeStart, rangeEnd, userTimeZone)` helper trivial to add without modifying core recurrence logic.
