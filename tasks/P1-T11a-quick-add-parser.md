# P1-T11a: Quick add parser (core)

Phase 1b, task 11a (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/quick-add-parser` from `main`. Implementer Gemini 4 Neon;
non-critical -> single reviewer GPT. Pure library work in `packages/core` only: no server routes, no database, no web UI
(the chips UI, `N`/`Q` shortcuts, `Esc` and arrows are T11b). Keep it small (target < ~600 changed lines excluding tests).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.7 (Quick add),
`DECISIONS.md` (quick add: English only in the MVP, designed per language), `packages/core/src/{dates,temporal,
time-zone,task-schemas}.ts` for the date types and conventions. English only; no secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **`packages/core/src/quick-add/`** (exported from `index.ts`):
   - `parseQuickAdd(input, ctx)` -> pure, deterministic, never throws on user text. `ctx` = `{ now: Temporal.ZonedDateTime`
     (profile zone, injected; never read the clock), `locale: 'en'`, `weekStart: 'monday'`, `dateOrder: 'dmy'`,
     `tags: {id, name}[]`, `lists: {id, name}[]` }.
   - Result: `{ title, tagIds, priority?, listId?, date?: { kind: 'all_day', date: PlainDate } | { kind: 'datetime',
     date: PlainDate, time: PlainTime }, tokens: Token[] }` where each token has `{ type: 'tag'|'priority'|'list'|'date',
     start, end, text, value }` (UTF-16 offsets into the original input) so the UI can render dismissible chips and
     "un-apply" a token (dismissed token text goes back into the title). Provide `applyDismissals(result, dismissedIds)`
     or document how T11b does it.
   - The title is the input with recognised tokens removed and whitespace collapsed; never empty if the input had other
     text (if only tokens were typed, the title is empty and the caller decides).
2. **Shortcuts** (SPEC 5.7): `#tag` and `^List` only link EXISTING entities, matched case-insensitively (Unicode-aware,
   `localeCompare` with sensitivity `accent` or equivalent; document it); unknown ones stay in the title as text. Names
   with spaces: support `^"My list"` / `#"two words"` quoting; otherwise the token ends at whitespace. `!high`,
   `!medium`, `!low` (also `!1`/`!2`/`!3` only if trivial; document). Multiple tags allowed; for repeated list or
   priority, the last one wins (document). A `#` or `!` in the middle of a word (`C#`, `wow!`) is NOT a token.
3. **Bounded date grammar, English** (designed so a second language can be added as another module behind the same
   interface): `today`, `tomorrow`, day names (`monday`/`mon`: the next occurrence, excluding today so `mon` typed on a Monday means next Monday; document it;
   `next monday` = the one in the following week), `next week` (Monday of next week, respecting `weekStart`), times
   `9am`, `9:30pm`, `21:00` (an optional leading `at` is consumed; a bare number like `at 9` is NOT a time,
   to keep the grammar bounded), dates `dd/mm` and `dd/mm/yyyy` (`dmy` order; `dd/mm`
   without year = next occurrence, today included), combinations (`tomorrow 9am`, `fri 18:00`, `21:00` alone = today at
   21:00 or tomorrow if already passed — decide and document). Invalid dates (`31/02`) stay as text. Recurrence words
   (`every monday`) are NOT parsed in the MVP: they stay as text. Only the first date expression is applied; later ones
   stay in the title (document). Word boundaries: `today` inside `todays` is not a date.
4. **Tests** (table-driven, fixed `now`, Vitest): each token type alone and combined; unknown tag/list stays as text;
   quoting; mid-word `#`/`!`; every date form incl. year rollover (`02/01` on 30 Dec), leap day, week start, time already
   passed today, invalid dates, DST gap time in Europe/Madrid (e.g. last Sunday of March 02:30 -> document the result:
   keep as wall clock, the server resolves it per DATA-MODEL), offsets of tokens correct with emoji/accents in the input,
   idempotence (parsing the produced title again finds nothing new), no throw on fuzzed random strings (a small property
   test with a fixed seed).
5. **`docs/domain/quick-add.md`**: grammar reference (every accepted form with an example and its result), the decisions
   above, and how to add another language. **`tasks/P1-T11a-quick-add-parser.REPORT.md`**: what you built, decisions,
   verification commands and results.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test`, `pnpm build` and `nix flake check` pass. No new runtime dependency (no
date-parsing library); Temporal only, never `Date`. Self-review against `docs/CONVENTIONS.md` done and noted in the report.
