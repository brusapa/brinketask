# Recurrence, Dates and Reminders (`@brinketask/core`)

Pure domain engine in `packages/core` built directly on `globalThis.Temporal` (zero `Date` calendar logic, zero external recurrence dependencies, no top-level `Temporal` calls).

Binding product and edge-case semantics live in [DECISIONS.md](../../DECISIONS.md) ("Recurrence engine"), [SPEC-MVP.md](../../SPEC-MVP.md) (§5.3–5.5), and [DATA-MODEL.md](../../DATA-MODEL.md). This document summarizes the public API surface and module layout for server and client consumers.

## Runtime & Temporal Bootstrap

- `@brinketask/core` never imports a Temporal polyfill and never touches `globalThis.Temporal` at module load time.
- Target server runtime is Node >= 26 (native `Temporal`). For Node 24 LTS (including the current Nix package) and Vitest runs, a guarded `await import('temporal-polyfill/global')` runs once at startup (`apps/server/src/ensure-temporal.ts` imported first in `apps/server/src/main.ts`, and in the core/server Vitest setups).
- Pure string validators (`isValidIsoPlainDateString`, `isValidIsoPlainTimeString`, `meResponseSchema`, `meSchema`) do not require `Temporal`; `normalizeRegionTimeZone` runs a lazy `Temporal` resolution check only when `globalThis.Temporal` is defined (never at module top level).

## Module Map & Public API

All symbols are exported from `@brinketask/core` (`packages/core/src/index.ts`).

### Time Zones (`time-zone.ts`, `zone-links.generated.ts`)

- `normalizeRegionTimeZone(value)` — single shared validator used by configuration, `/api/v1/me` inputs, Zod input schemas, and recurrence. Case-normalizes IANA ids, maps UTC aliases (`Etc/UTC`, `GMT`, `UCT`, `Universal`, `Etc/GMT0`, `Zulu`, etc.) to `UTC`, canonicalizes all IANA backward links to their IANA primary id (`US/Eastern` / `EST5EDT` → `America/New_York`, `Canada/Eastern` → `America/Toronto`, `Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `GB` → `Europe/London`, `CET` → `Europe/Brussels`, `Asia/Calcutta` → `Asia/Kolkata`, `Europe/Kiev` → `Europe/Kyiv`, etc.) via the generated mapping in `zone-links.generated.ts` before validation, accepts every valid id `Temporal` resolves (falling back to the normalized `Intl.supportedValuesOf('timeZone')` set when `Temporal` is unavailable), rejects fixed offsets (`+01:00`, `-0530`, `Z`), `Etc/GMT±N` / `GMT±N`, `SystemV/*`, and unknown identifiers with `null`, and memoizes validated zones in a bounded `Map`.
- `zone-links.generated.ts` is generated from official IANA tzdata `2026a` (`https://data.iana.org/time-zones/releases/tzdata2026a.tar.gz`, matching the Node 24 runtime's ICU tzdata) via `packages/core/scripts/gen-zone-links.mjs` (`backward` with `PACKRATDATA=backzone PACKRATLIST=zone.tab` primary preservation, excluding `Etc/*` targets, plus unconditional `PRODUCT_ALIASES` overrides for `EST5EDT`/`CST6CDT`/`MST7MDT`/`PST8PDT`). It is committed directly and not regenerated at build time. Note that the server runtime (Node/ICU) may ship newer tzdata than the committed table: new primary zones are accepted directly via `Temporal`, while newly added backward links take effect once the table is regenerated.
- `validateIanaTimeZone(timeZone)` — throwing wrapper (`RecurrenceValidationError`, `code: 'invalid_time_zone'`).
- `resolveEffectiveZone(taskTimeZone, userTimeZone)` — returns pinned zone if set, else profile zone (both normalized).

### Temporal & Wall-Clock Resolution (`temporal.ts`)

- `resolveWallClock(date, time, timeZone)` — resolves `(PlainDate, PlainTime, IANA zone)` with `disambiguation: 'compatible'` (spring-forward gap shifts forward; fall-back overlap selects the first instant).
- `computePinnedDueAt(date, time, timeZone)` — returns the denormalized `due_at` `Temporal.Instant` for pinned tasks, or `null` for floating tasks.
- `parseIsoPlainDate(value)` / `parseIsoPlainTime(value)` — strict `YYYY-MM-DD` and `HH:MM[:SS]` parsers throwing `RecurrenceValidationError`.

### RRULE Parsing, Presets & Civil Generation (`rrule.ts`)

- `parseRRule(input, { mode?: 'strict' | 'stored' })` — parses the RFC 5545 / RFC 7529 MVP subset (`DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`; `INTERVAL`, `COUNT`, inclusive civil `UNTIL=YYYYMMDD`; `RSCALE=GREGORIAN;SKIP=BACKWARD|OMIT`; `BYDAY`, `BYMONTHDAY` `1..31` or `-1`, `BYMONTH`, `WKST`). Default `'strict'` mode caps `YEARLY` intervals at 200 for create/update validation; `'stored'` mode accepts `1..999` for all frequencies and is reserved for completion/skip.
- `formatRRule(rule)` — canonical RFC 5545 / RFC 7529 string (without `RRULE:` prefix).
- `buildEditorRRule(preset)` — canonical stored RRULE builder for editor presets (`daily`, `weekdays`, `weekly`, `monthly`, `monthly_on_day`, `monthly_on_weekday`, `yearly`, `yearly_on_date`, `yearly_on_weekday`, `custom`). Monthly and yearly presets emit `RSCALE=GREGORIAN;SKIP=BACKWARD` per [DECISIONS.md](../../DECISIONS.md).
- `assertHasOccurrence(rule, anchor, options?)` — create/update check enforcing the strict interval cap (`RRuleParseError`) and verifying at least one occurrence exists within the horizon (`RecurrenceExhaustedError`).
- `iterateCivilDates(rule, anchor, options?)` — lazy civil-date generator with `{ after, until, horizonYears, maxPeriods }`.

### Recurrence Advancement (`recurrence.ts`)

- `validateRepeatFromRule(rule, repeatFrom)` — enforces the plain-interval allowlist (`FREQ`, `INTERVAL`, `COUNT`, `UNTIL` only) for `repeat_from = 'completion'`.
- `nextOccurrence(task, completion, options?)` — computes the next occurrence or `{ status: 'ended', reason: 'count' | 'until' | 'exhausted' }` on complete/skip using an explicit `completion.completedAt` instant:
  - Uses lenient `'stored'` parse mode and ends cleanly on horizon exhaustion rather than throwing.
  - `repeat_from = 'due'` jumps to the first strictly future occurrence (all-day: `date > today` in profile zone; timed: `instant > completedAt`) while counting all consumed/skipped overdue positions against `COUNT`.
  - `repeat_from = 'completion'` takes the civil completion day in `userTimeZone`, advances with Temporal `constrain` arithmetic, and keeps the original wall-clock time in the effective zone.
  - Returns `civilDayDelta` so the completion transaction can shift dated subtasks.

### Reminders (`reminders.ts`)

- `assertReminderCompatibleWithDateKind(dateKind, reminder)` — rejects reminders on `'none'` tasks and mismatches between `'allday'` and `'datetime'` with typed `ReminderValidationError` (`code: 'incompatible_reminder_kind'`).
- `computeReminderFireAt(occurrence, reminder, context)` — computes `fire_at: Temporal.Instant` for all four MVP types:
  - Datetime (`kind: 'offset'`): splits `offsetMinutes` into civil `days = floor(m / 1440)` resolved from `(dueDate.subtract({ days }), dueTime, effectiveZone)` and exact elapsed `rest = m % 1440` minutes.
  - All-day (`kind: 'allday'`): resolves `(dueDate.subtract({ days: daysBefore }), atTime ?? defaultAllDayReminderTime ?? 06:00)` in `userTimeZone`.
- Bounds constants: `DEFAULT_ALLDAY_REMINDER_TIME_STR` (`'06:00'`), `MAX_REMINDERS_PER_TASK` (`5`), `MAX_REMINDER_DAYS_BEFORE` (`365`), `MAX_REMINDER_OFFSET_MINUTES` (`525_600`), `REMINDER_EXPIRY_MINUTES` (`60`).

### Date Classification & Snooze Helpers (`dates.ts`)

All helpers take an explicit `now: Temporal.Instant` and never read the system clock:

- `resolveTaskInstant(task, profileZone)` — resolved `Temporal.Instant` for `'datetime'`, `null` for `'none'` / `'allday'`.
- `taskCivilDateInProfileZone(task, profileZone)` — civil date in `profileZone` (pinned tasks are converted to `profileZone` first).
- `isOverdue(task, now, profileZone)` — `false` for `'none'`; `dueDate < today` (in `profileZone`) for `'allday'`; `dueInstant < now` (strictly past) for `'datetime'`.
- `computeSnoozeTomorrow(task, now, reminderFireAt, context)` — takes the civil date of the action instant `now` in the task's effective zone (pinned zone if set, else `userTimeZone`; `'allday'` uses `userTimeZone`) plus one day, and resolves it at `reminderFireAt`'s wall-clock time in that zone (or `defaultAllDayReminderTime ?? 06:00` for `'allday'`) with `disambiguation: 'compatible'` (see [DECISIONS.md](../../DECISIONS.md)). If a cross-midnight fall-back overlap puts the `'compatible'` instant at or before `now`, it resolves the same wall-clock time with `disambiguation: 'later'` (falling back to the next civil day if still not after `now`) so the result is always strictly after `now`.
- `computeSnoozeFireAt(task, target, now, context)` — unified helper for `{ kind: 'minutes', minutes }` (+10 min, +1 h) and `{ kind: 'tomorrow', reminderFireAt }`.

### Typed Errors (`errors.ts`) & Zod Input Schemas (`schemas.ts`)

- Errors for API 400 mapping: `RecurrenceValidationError` (base, with `.code`), `RRuleParseError` (subclass), `RecurrenceExhaustedError`, `ReminderValidationError` (`.code`: `'incompatible_reminder_kind' | 'invalid_offset_minutes' | 'invalid_days_before'`).
- Zod input schemas are strict (`unknown_field` / `invalid_reminder_shape`) and emit stable snake_case error codes (no English UI strings):
  - `regionTimeZoneSchema`, `isoPlainDateSchema`, `isoPlainTimeSchema`, `dateKindSchema`, `taskDateInputSchema`, `meInputSchema`
  - `repeatFromSchema`, `rruleStringSchema`, `taskRecurrenceInputSchema`
  - `offsetReminderInputSchema`, `allDayReminderInputSchema`, `reminderInputSchema`, `remindersListInputSchema`
- Response schemas (`meResponseSchema` / `meSchema`, `metaSchema`) accept `timeZone` as a plain non-empty string so browsers do not re-validate server-accepted zones against client ICU data.
