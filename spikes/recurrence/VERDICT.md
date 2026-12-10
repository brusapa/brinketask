# P0-S1 Verdict — Recurrence Library & Temporal Strategy

Date: 2026-12-10
Spike package: `spikes/recurrence/`
Spec reference: `SPEC-MVP.md` §5.3–5.5, `DATA-MODEL.md` (`tasks`, `task_completions`, `reminders`, `reminder_jobs`)

## Recommendation (TL;DR)

**Use a small, hand-written RFC 5545 RRULE subset engine built directly on the Temporal API** in `packages/core` (zero external recurrence dependencies, `10.3 kB` minified / `3.5 kB` gzipped), paired with a **conditional, lazy `temporal-polyfill` (`1.0.9`, MIT)** bootstrap for environments that lack native `globalThis.Temporal` (Node 24 LTS without `--harmony-temporal`, Safari < 27.3).

Why not `rrule-temporal` (the spec's initial hypothesis)? Empirical testing against `rrule-temporal@2.3.1` exposed **two direct mismatches** with `SPEC-MVP.md` §5.3–5.4 plus a heavy bundle penalty:

1. **DST spring-forward omission:** `rrule-temporal` omits occurrences whose local wall-clock time falls in a DST gap (`Europe/Madrid` `2026-03-29 02:30` and `America/New_York` `2026-03-08 02:30` are dropped completely) instead of shifting forward (`02:30 → 03:30`, `disambiguation: 'compatible'`) as `SPEC-MVP.md` §5.3 mandates.
2. **Day 31 clamping fails with explicit `BYMONTHDAY=31` even under RFC 7529:** While `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY` (implicit day from `DTSTART`) clamps Jan 31 → Feb 28 → Mar 31, adding explicit `BYMONTHDAY=31` (or `BYMONTHDAY=30`) in `rrule-temporal@2.3.1` still **skips February and April** (`2026-01-31, 2026-03-31, 2026-05-31`). Working around both issues requires running `rrule-temporal` in UTC all-day mode *and* rewriting `BYMONTHDAY` into `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`, which still forces us to parse/rewrite RRULEs ourselves while paying **`50.3 kB` gzipped** (because `rrule-temporal` statically inlines its own copy of `temporal-polyfill`).

Why not `rrule` (jkbrzt)? Disqualified: legacy `Date` engine (violates `SPEC-MVP.md` §3), unmaintained since Nov 2023, broken timezone/DST handling coupled to the host OS timezone, no Day 31 clamping, and non-inclusive `UNTIL=YYYYMMDD` on timed rules.

---

## 1. Temporal Support (Node 24, Node 26, Browsers, Polyfills)

### Runtime & Browser Matrix (as of December 2026)

| Runtime / Browser | Native `globalThis.Temporal` | Notes |
| --- | --- | --- |
| **Node.js 24 LTS** | Behind flag (`--harmony-temporal`) | **Not enabled by default.** Verified absent unless launched with `--harmony-temporal`; requires polyfill or flag. |
| **Node.js 26+** | Native (unflagged, since 26.0.0) | Verified on this host (`v26.12.1`): full `Temporal` namespace built in (`tzdata 2026e`). |
| **Chrome / Edge** | Native (unflagged, since v144, Jan 2026) | 0 kB polyfill needed. |
| **Firefox** | Native (unflagged, since v139, May 2025) | 0 kB polyfill needed. |
| **Safari / WebKit** | Rolling out (v27.3 beta/preview) | Older stable Safari / iOS Safari require a polyfill. |
| **TypeScript** | Native lib types (`TS >= 6.0`, tested on `7.0.2`) | `"lib": ["ES2024", "ESNext.Temporal"]` provides full `Temporal` global types with zero external `@types`. |

### Polyfill Candidates

Measured with `rolldown@1.4.0` (`format: 'esm', minify: true`) + gzip:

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
- **Server (`apps/server`)**: On Node 26+ (native) nothing is loaded. If NixOS 26.11 or a CI runner uses Node 24 LTS, either run with `node --harmony-temporal` or call the same guarded `await import('temporal-polyfill/global')` during server startup.
- **Parity verified**: `test/recurrence.test.ts` runs Day 31, DST spring-forward, datetime reminder, and all-day default-time reminder scenarios under both native `Temporal` and `temporal-polyfill/implementation` and asserts byte-identical outputs.

---

## 2. Recurrence Candidates Evaluated

Bundle sizes measured identically via `rolldown@1.4.0` (`format: 'esm', minify: true`) + Node `zlib.gzipSync`:

| Candidate | Version | License | Maintenance Status | Minified | Gzipped | Uses `Temporal` | Notes |
| --- | --- | --- | --- | ---: | ---: | --- | --- |
| `rrule-temporal` | `2.3.1` | MIT | Active (2026-12-04, used by `pg-boss`, `node-ical`) | `178.9 kB` (`193.6 kB` w/ `totext`) | `50.3 kB` (`55.4 kB` w/ `totext`) | Yes (`temporal-spec` + inlined `temporal-polyfill`) | Inlines a duplicate `temporal-polyfill` even when native `Temporal` is present; omits DST gap times; `RSCALE+BYMONTHDAY=31` bug. |
| `rrule` (jkbrzt) | `2.8.1` | BSD-3-Clause | Stale (last published 2023-11-10) | `44.1 kB` | `13.1 kB` | No (legacy `Date` pseudo-UTC) | Violates SPEC §3 (`Date`), host-TZ DST corruption, no Day 31 clamping, non-inclusive `UNTIL=YYYYMMDD`. |
| **Hand-written Temporal engine** | workspace | project | Owned by `packages/core` | **`10.3 kB`** | **`3.5 kB`** | **Yes (100% native `Temporal`, zero `Date`)** | Exact SPEC §5.3–5.5 semantics, strict RFC 5545 validation, O(1) period fast-forward, zero runtime deps. |

---

## 3. Empirical Pass / Fail Matrix

Reproducible via `cd spikes/recurrence && pnpm eval` (and full 100-case suite via `pnpm test`):

| Requirement (SPEC §5.3–5.5) | `rrule-temporal@2.3.1` | `rrule@2.8.1` | Hand-written Temporal | Empirical Details |
| --- | :---: | :---: | :---: | --- |
| Daily / weekly (`BYDAY`) / monthly (day N, Nth & last weekday) / yearly + `INTERVAL` | PASS | PASS | PASS | All three generate standard intervals and `BYDAY` ordinals (`1MO`, `-1FR`, `5FR`, `BYMONTH=11;BYDAY=4TH`). |
| **Day 31 rule (no drift)**: Jan 31 → Feb 28/29 → Mar 31 | **FAIL** (direct) / WORKAROUND | **FAIL** (direct) / WORKAROUND | **PASS** | `rrule-temporal` skips Feb/Apr with `BYMONTHDAY=31` even when `RSCALE=GREGORIAN;SKIP=BACKWARD` is set (`2026-01-31, 2026-03-31, 2026-05-31`). Works only if `BYMONTHDAY` is omitted (breaks multi-day/decoupled `DTSTART`) or rewritten to `BYMONTHDAY=28,29,30,31;BYSETPOS=-1`. `rrule` has no `RSCALE` at all. Hand-written clamps `min(day, daysInMonth)` from the rule directly. |
| **DST spring-forward `Europe/Madrid` 02:30 → 03:30** | **FAIL** (direct) / WORKAROUND | **FAIL** | **PASS** | `rrule-temporal` drops `2026-03-29` completely (returns `Mar 28, Mar 30, Mar 31`). `rrule` outputs bogus `2026-03-29T02:30:00.000Z` (corrupted by host TZ). Hand-written separates civil dates from `ZonedDateTime.from(..., { disambiguation: 'compatible' })` → `2026-03-29T03:30:00+02:00` (`01:30Z`), then returns to `02:30` on `Mar 30`. |
| **DST spring-forward `America/New_York` 02:30 → 03:30** | **FAIL** (direct) / WORKAROUND | **FAIL** | **PASS** | `rrule-temporal` drops `2026-03-08` completely. `rrule` outputs `2026-03-08T08:30:00.000Z` (off by 1h due to host TZ). Hand-written returns `2026-03-08T03:30:00-04:00` (`07:30Z`). |
| **DST fall-back `Europe/Madrid` 02:30 / `America/New_York` 01:30 (first instant)** | PASS | **FAIL** | **PASS** | `rrule-temporal` picks first instant (`00:30Z` Madrid). `rrule` outputs `02:30:00.000Z`. Hand-written picks first instant (`+02:00` = `00:30Z` Madrid; `-04:00` = `05:30Z` NY). |
| **`UNTIL=YYYYMMDD` inclusive civil date (no `Z`) on timed task** | PASS | **FAIL** | **PASS** | `rrule-temporal` (non-strict) includes `2026-03-03 09:00`. `rrule` treats `20260303` as `00:00:00Z` and drops `2026-03-03 09:00`. Hand-written compares `PlainDate <= until` inclusively and strictly rejects `Z`/timestamps in `UNTIL`. |
| **`COUNT` + `repeat_from=due` overdue jump** | Custom layer needed | Custom layer needed | **PASS** | None of the libraries model TickTick's single-row `occurrence_count` + overdue skip consuming `COUNT`; hand-written implements it directly with O(1) period fast-forward from `series_start`. |
| **`repeat_from=completion` keeping wall-clock time** | Custom layer needed | Custom layer needed | **PASS** | Hand-written anchors civil generation at `completionDate` (in effective zone) and keeps `task.dueTime`. |
| **Floating vs pinned IANA zones** | Custom layer needed | **FAIL** | **PASS** | Hand-written resolves `effectiveZone = task.timeZone ?? userTimeZone` and populates `dueAt` only when pinned (`DATA-MODEL.md`). |
| **Reminder `fire_at` (offset & all-day N days before at HH:MM)** | Custom layer needed | Custom layer needed | **PASS** | Hand-written computes `resolvedZdt.toInstant().subtract({ minutes: offsetMinutes })` for `datetime` and `resolveWallClock(dueDate.subtract({ days: daysBefore }), atTime ?? defaultTime, userTimeZone).toInstant()` for `allday`. |
| **Zero `Date` usage (SPEC §3)** | PASS | **FAIL** | **PASS** | `rrule` is built on `Date`. |

---

## 4. Why the Two-Stage Civil-First Architecture Wins

The key architectural insight from this spike is that **recurrence expansion and timezone/DST resolution should be strictly decoupled**:

1. **Stage 1 — Pure civil-date generation (`rrule.ts`):** Operates exclusively on `Temporal.PlainDate` (`YYYY-MM-DD`). Because civil dates have no DST gaps or offsets, an occurrence is *never* accidentally dropped on a spring-forward day, `UNTIL=YYYYMMDD` is a trivial inclusive `PlainDate` comparison, and clamping `BYMONTHDAY=31` to `daysInMonth` from `(rule, seriesStart)` guarantees **zero drift**.
2. **Stage 2 — Wall-clock instant resolution (`recurrence.ts`):** Converts `(PlainDate, PlainTime, effectiveZone)` via `Temporal.ZonedDateTime.from(..., { disambiguation: 'compatible' })`, guaranteeing SPEC §5.3 DST behavior (spring-forward shifted forward, fall-back picks first instant) and identical behavior across floating and pinned zones.
3. **Stage 3 — Reminder scheduling (`computeReminderFireAt`):** Computes `fire_at: Temporal.Instant` from the resolved occurrence instant (for `datetime`) or shifted civil date + wall-clock time (for `allday`).

Using `rrule-temporal` would force us to bypass its zoned engine anyway (to fix DST spring-forward omission) and rewrite `BYMONTHDAY` rules (to work around its `RSCALE+BYMONTHDAY=31` bug), leaving only a ~150-line civil-date generator that `rrule-temporal` charges `50.3 kB` gzipped to replace. Writing that ~280-line civil-date parser/generator directly on `Temporal.PlainDate` gives us 100% control, strict validation for Zod/API boundaries, O(1) multi-year fast-forward, and a **14x smaller bundle**.

*When to revisit:* Only if a post-MVP phase adds full RFC 5545 `.ics` calendar import/export with arbitrary `BYSETPOS`, `BYYEARDAY`, `BYWEEKNO`, `RDATE`/`EXDATE`, or non-Gregorian `RSCALE` calendars — none of which are in the MVP (`SPEC-MVP.md` §2). Our stored `rrule` strings remain standard RFC 5545 strings, so migrating or extending the parser later requires zero database migration.

---

## 5. Proposed API Shape for `packages/core`

Module layout: `packages/core/src/recurrence/` (`rrule.ts`, `engine.ts`, `reminders.ts`, `schemas.ts`, `index.ts`).

### Core Types & Functions

```ts
// 1. RRULE parsing, validation, and canonical RFC 5545 serialization
export type RRuleFreq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type WeekdayCode = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export interface ByDayRule { readonly nth?: number; readonly weekday: WeekdayCode; }

export interface ParsedRRule {
  readonly freq: RRuleFreq;
  readonly interval: number;
  readonly byDay?: readonly ByDayRule[];
  readonly byMonthDay?: readonly number[];
  readonly byMonth?: readonly number[];
  readonly wkst: WeekdayCode;
  readonly count?: number;
  readonly until?: Temporal.PlainDate;
}

export class RRuleParseError extends Error {}
export function parseRRule(input: string): ParsedRRule;
export function formatRRule(rule: ParsedRRule): string;
export function iterateCivilDates(
  rule: ParsedRRule,
  anchor: Temporal.PlainDate,
  options?: { readonly after?: Temporal.PlainDate; readonly maxPeriods?: number },
): Generator<Temporal.PlainDate, void, undefined>;

// 2. Timezone & DST resolution (SPEC §5.3)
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
      readonly reason: 'count' | 'until';
      readonly occurrenceCount: number;
      readonly skippedOverdueCount: number;
    };

export function nextOccurrence(
  task: RecurringTask,
  completion: CompletionContext,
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

- **Zod validation (`packages/core`):** Wrap `parseRRule` in a `z.string().superRefine(...)` schema and enforce practical API bounds (e.g., `INTERVAL <= 1000`, `COUNT <= 10_000`) to prevent pathological DoS inputs. Validate IANA time zones via `Temporal.Instant.fromEpochNanoseconds(0n).toZonedDateTimeISO(tz)` (rejecting non-IANA strings).
- **Subtask date shifting (`SPEC §5.4`):** `nextOccurrence` returns `civilDayDelta` directly so the completion transaction shifts each dated subtask by `subtask.dueDate.add({ days: result.civilDayDelta })` and recomputes subtask `due_at` and `reminder_jobs`.
- **`repeat_from = 'completion'` UX note:** In the rule editor, "repeat from completion" is primarily meaningful for interval-based rules (`DAILY`, `WEEKLY` without `BYDAY`, `MONTHLY` without `BYMONTHDAY`/`BYDAY`, `YEARLY`). If combined with `BYDAY`/`BYMONTHDAY` via the API, the engine deterministically returns the first matching date strictly after `completionDate` (in the task's effective zone) so it never loops or produces past dates.
- **Datetime "1 day before" reminder across DST:** Per `DATA-MODEL.md` (`offset_minutes` for `datetime`, `days_before` + `at_time` for `allday`) and `SPEC §5.5`, `offset_minutes` subtracts exact elapsed minutes from the resolved occurrence instant (`Instant.subtract({ minutes })`). Note that `offset_minutes = 1440` across a 23-hour spring-forward day fires 24 elapsed hours earlier (1 wall-clock hour earlier), whereas all-day `days_before = 1` shifts 1 civil day and preserves the wall-clock `at_time`.
- **Future Calendar projection:** `iterateCivilDates` is already a lazy generator, making a future read-only `projectOccurrences(task, rangeStart, rangeEnd, userTimeZone)` helper trivial to add without modifying core recurrence logic.
