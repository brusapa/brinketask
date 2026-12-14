# Quick Add Parser (`@brinketask/core`)

Pure, deterministic natural-language and shortcut parser in `packages/core/src/quick-add/`, built directly on `globalThis.Temporal` (zero `Date` usage, zero external dependencies, never throws on user text, and never reads the system clock).

Binding product rules live in [DECISIONS.md](../../DECISIONS.md) and [SPEC-MVP.md](../../SPEC-MVP.md) (§5.7).

## Public API

All symbols are exported from `@brinketask/core` (`packages/core/src/index.ts`):

- `parseQuickAdd(input, ctx): QuickAddResult`
  - `ctx`:
    - `now: Temporal.ZonedDateTime` — injected reference instant in the user's profile time zone.
    - `locale?: 'en'` — grammar locale (defaults to `'en'`).
    - `weekStart?: 'monday' | 'sunday' | 'saturday'` — first day of the calendar week (defaults to `'monday'`).
    - `dateOrder?: 'dmy' | 'mdy'` — numeric date order (defaults to `'dmy'`).
    - `tags?: readonly { id: string; name: string }[]` — existing tags eligible for `#tag` matching.
    - `lists?: readonly { id: string; name: string }[]` — existing lists eligible for `^List` matching.
  - Result:
    - `input: string` — original raw input string.
    - `title: string` — `input` with active tokens removed and runs of whitespace collapsed to a single ASCII space and trimmed (empty if only tokens or whitespace were typed; the caller decides how to handle an empty title).
    - `tagIds: readonly string[]` — deduplicated tag IDs in first-seen order.
    - `priority?: 1 | 3 | 5` — priority from the last active priority token (`1` low, `3` medium, `5` high, matching `TaskPriority` in `DATA-MODEL.md`).
    - `listId?: string` — list ID from the last active list token.
    - `date?: { kind: 'all_day'; date: Temporal.PlainDate } | { kind: 'datetime'; date: Temporal.PlainDate; time: Temporal.PlainTime }` — first recognised date/time expression.
    - `tokens: readonly QuickAddToken[]` — active recognised tokens sorted by ascending `start`, each with `{ id, type, start, end, text, value }` where `[start, end)` are exact UTF-16 code-unit offsets into `input` (`input.slice(start, end) === text`).
- `applyDismissals(result, dismissedIds): QuickAddResult`
  - Accepts `result` from `parseQuickAdd` and an `Iterable<string>` of dismissed `token.id` values (e.g. a `Set<string>` or `string[]`).
  - Filters out dismissed tokens, restores their original text at its exact position in `title`, and re-derives `tagIds`, `priority`, `listId`, and `date` from the remaining active tokens.
  - UI integration (`T11b`) renders a dismissible chip per active token (or groups repeated priority/list chips by dismissing all token IDs of that type) and stores dismissed token IDs as the user clicks dismiss, calling `applyDismissals(parseQuickAdd(input, ctx), dismissedIds)`.
  - **Scope dismissed IDs to the input revision:** Token IDs are derived from `(type, start, end)` offsets (for example `date:5:11`), so same-length edits collide. For instance, if the user dismisses `monday` (`date:5:11`) in `"Meet monday"` and then edits the raw input to `"Meet friday"`, the new `friday` token also has ID `date:5:11` and would stay silently dismissed if the old ID set were kept. Callers must clear or reconcile `dismissedIds` whenever the raw input changes.

## Shortcuts Grammar

Shortcuts must begin at the start of the input or immediately after whitespace, and end at whitespace or the end of the input (so mid-word characters like `C#`, `wow!`, `foo!high`, `bar^Work`, `2^3`, or `email#1` are never parsed as tokens).

| Form | Example | Result |
| --- | --- | --- |
| `#tag` | `Send invoice #work` | `title: "Send invoice"`, `tagIds: [work.id]` |
| `#"two words"` | `Plan trip #"two words"` | `title: "Plan trip"`, `tagIds: [twoWords.id]` |
| `^List` | `Pay rent ^Personal` | `title: "Pay rent"`, `listId: personal.id` |
| `^"My list"` | `Pay rent ^"My list"` | `title: "Pay rent"`, `listId: myList.id` |
| `!low` | `Tidy desk !low` | `title: "Tidy desk"`, `priority: 1` |
| `!medium` | `Review PR !medium` | `title: "Review PR"`, `priority: 3` |
| `!high` | `Fix outage !high` | `title: "Fix outage"`, `priority: 5` |

### Shortcut Rules & Decisions

- **Existing entities only:** `#tag` and `^List` only match entries present in `ctx.tags` / `ctx.lists`. Unknown names remain untouched in `title`.
- **Unicode-aware matching:** Entity catalogs are indexed once per parse in a `Map` keyed by `name.toLocaleLowerCase(locale).normalize('NFC')`, which is case-insensitive and NFC/NFD-normalising (`#CAFÉ` and `#cafe\u0301` match `café`), while keeping accented and unaccented letters distinct (`#cafe` does not match `café`, matching PostgreSQL's `lower(name)` tag uniqueness). If multiple lists match case-insensitively, an exact-case match wins first, followed by the first matching list in `ctx.lists`.
- **Quoting:** `#"..."` and `^"..."` match entity names containing spaces. The closing `"` must be followed by whitespace or end-of-string. Empty quotes (`#""`, `^""`) and unknown quoted phrases stay in `title`, and words inside an unknown quoted entity (`^"Unknown tomorrow list"`) are not leaked to the date parser. Unclosed quotes stay as literal text without swallowing subsequent words.
- **Shortcuts take precedence over dates:** A known entity named after a date phrase (e.g. `^"Next week"`, `#today`) is claimed as an entity token before date scanning runs.
- **Priority values:** Only `!low` (`1`), `!medium` (`3`), and `!high` (`5`) are recognised (case-insensitive). Numeric shorthands (`!1`/`!2`/`!3`) are intentionally omitted because `!1` is ambiguous between Todoist/P1 ("high") and BrinkeTask's `p1` (`1` = low).
- **Repeated shortcuts:**
  - Multiple `#tag` tokens are allowed; `tagIds` are deduplicated in first-seen order.
  - For repeated `^List` or `!priority` tokens, all recognised tokens are recorded and removed from `title`, and the **last** active token wins. Dismissing the winning chip via `applyDismissals` cleanly restores its text and falls back to the earlier token (if any).

## Bounded Date & Time Grammar (`en`)

Examples below assume `now = 2026-12-14T14:30:00+01:00[Europe/Madrid]` (Monday), `weekStart = 'monday'`, `dateOrder = 'dmy'`, unless stated otherwise.

| Form | Example | Result |
| --- | --- | --- |
| `today` | `Pay bill today` | `all_day` `2026-12-14` |
| `tomorrow` | `Call dentist tomorrow` | `all_day` `2026-12-15` |
| Weekday (`monday`/`mon` .. `sunday`/`sun`) | `Standup mon` (on Monday) | `all_day` `2026-12-21` (+7 days; excludes today) |
| Weekday (later in week) | `Deploy friday` (on Monday) | `all_day` `2026-12-18` |
| `next <weekday>` | `Ship next friday` (on Monday) | `all_day` `2026-12-25` (Friday of next calendar week) |
| `next week` | `Plan sprint next week` | `all_day` `2026-12-21` (Monday of next week; Sunday if `weekStart: 'sunday'`) |
| 12-hour time (`9am`, `9:30pm`, `12am`, `12pm`) | `Standup 9am` (at `14:30`) | `datetime` `2026-12-15 09:00` (rolled to tomorrow) |
| 24-hour time (`21:00`, `09:30`, `9:30`) | `Call Bob 21:00` (at `14:30`) | `datetime` `2026-12-14 21:00` (still ahead today) |
| Optional leading `at` | `Dinner at 9:30pm` | `datetime` `2026-12-14 21:30` (`at` consumed; `title: "Dinner"`) |
| `dd/mm` (`dmy`, today included) | `Submit 14/12` | `all_day` `2026-12-14` |
| `dd/mm` year rollover | `Renew 02/01` (on `2026-12-30`) | `all_day` `2027-01-02` |
| `dd/mm` leap day | `Party 29/02` (on `2026-12-30`) | `all_day` `2028-02-29` (next leap year) |
| `dd/mm/yyyy` (`dmy`) | `Launch 15/03/2027` | `all_day` `2027-03-15` |
| `mm/dd[/yyyy]` (`mdy`) | `Launch 03/15/2027` (`dateOrder: 'mdy'`) | `all_day` `2027-03-15` |
| `<DATE> [at] <TIME>` | `Dentist tomorrow at 9am` | `datetime` `2026-12-15 09:00` |
| `<DATE> <TIME>` | `Drinks fri 18:00` | `datetime` `2026-12-18 18:00` |
| `[at] <TIME> <DATE>` | `Meet at 9am tomorrow` | `datetime` `2026-12-15 09:00` |

### Date & Time Rules & Decisions

- **Bare weekday names exclude today:** Typing `monday` or `mon` on a Monday resolves to next Monday (+7 days), never today (use `today` for the current day).
- **`next week` and `next <weekday>` respect `weekStart`:** Let `startOfNextWeek` be the first day of the calendar week strictly after `today`'s week under `ctx.weekStart`. `next week` resolves to `startOfNextWeek`, and `next <weekday>` resolves to the unique occurrence of that weekday inside `[startOfNextWeek, startOfNextWeek + 6 days]`.
- **Bare times without a date:** A standalone time (`21:00`, `at 9am`) resolves to `today` when its wall-clock time is strictly after `now.toPlainTime()`, and to `tomorrow` when it is at or before `now.toPlainTime()`. An explicit date combined with a past time (e.g. `today 9am` at `14:30`) stays on the explicit date.
- **Bounded time syntax:** An optional leading `at` is consumed only when followed by a valid time (`9am`, `9:30pm`, `21:00`). Bare numbers like `at 9`, invalid 12-hour times (`0am`, `13pm`), and invalid 24-hour times (`24:00`, `9:60`, `9:5`) stay as text.
- **Two-digit numeric dates:** Numeric dates require two digits for day and month (`dd/mm` or `dd/mm/yyyy`) so prose fractions such as `1/2` or `24/7` are never misparsed as dates. Invalid calendar dates (`31/02`, `31/04`, `29/02/2026`, `00/01`, `01/13`, `01/01/0000`) stay as text.
- **First date expression wins:** Only the first contiguous date/time expression is extracted; any later date/time expressions remain untouched in `title`.
- **Recurrence phrases stay as text (MVP):** Phrases starting with `every` followed by an optional `other`/count, a recurrence unit (`day`, `week`, `month`, `year`, `weekday`, `weekend`, `morning`, `evening`, `night`), a single or coordinated weekday list (`every monday`, `every monday and friday`, `every monday, wednesday and friday`), or another date expression, plus an optional `[at] <TIME>` (such as `every mon 9am`, `every day at 21:00`, `every other friday at 18:00`, `every monday, wednesday and friday at 9am`, `every 2 weeks`) are skipped completely and remain in `title`. Normal prose using `every` (e.g. `Email every client tomorrow`) still parses `tomorrow`.
- **Word boundaries:** Date/time tokens match whole whitespace-delimited words only, so `todays`, `today's`, `non-today`, `#today`, and `foo/today` are never partially matched.
- **DST gap and ambiguous times:** The parser outputs civil `(PlainDate, PlainTime)` wall-clock values untouched (e.g. `29/03 02:30` in `Europe/Madrid` produces `date: 2026-03-29`, `time: 02:30:00`). Instant resolution (`disambiguation: 'compatible'`) is performed downstream by `@brinketask/core`'s `resolveWallClock` and the server per [DATA-MODEL.md](../../DATA-MODEL.md) and [SPEC-MVP.md](../../SPEC-MVP.md) (§5.3).
- **Idempotence & reparsing source:** Callers must always reparse the **raw input** (`result.input`), never `result.title`. Re-parsing `result.title` finds no new tokens for representative single-date inputs that do not rely on raw whitespace inside quoted entities or multi-word adjacency: whitespace normalization collapses internal runs of spaces in `title` (so with an existing tag `"two words"`, `Plan #"two  words"` produces zero tokens on the first parse, while its normalized `title` `Plan #"two words"` links the tag on a second parse), inputs with a second unconsumed date intentionally leave that second date in `title`, and removing a token between two words can bring separate words adjacent.

## Adding Another Language

The parser separates locale-agnostic tokenization, entity matching, and dismissal logic (`parser.ts`) from locale-specific grammar rules (`QuickAddLanguagePack`):

1. **Extend `QuickAddLocale`** in `packages/core/src/quick-add/types.ts` (for example, `'en' | 'es'`).
2. **Create `packages/core/src/quick-add/lang-<locale>.ts`** implementing `QuickAddLanguagePack`:
   - `locale`: the locale tag.
   - `priorityKeywords`: lowercase priority keyword map (without leading `!`) to `1 | 3 | 5` (e.g. `{ baja: 1, media: 3, alta: 5 }`).
   - `findFirstDate(segments, ctx)`: scans contiguous non-shortcut `QuickAddWord[]` segments left-to-right and returns the first `QuickAddDateMatch` (`{ start, end, value }`) or `null`, using `ctx.now`, `ctx.weekStart`, and `ctx.dateOrder` with Temporal only.
3. **Register the pack** in `LANGUAGE_PACKS` in `packages/core/src/quick-add/parser.ts` and export it from `packages/core/src/quick-add/index.ts` and `packages/core/src/index.ts`.
4. **Add table-driven tests** covering every form, recurrence guards, DST wall-clock preservation, UTF-16 offsets, idempotence, and seeded fuzzing for the new locale.
