# P1-T11a: Quick add parser (core) — Report

Branch: `p1/quick-add-parser`

## Commits

- `feat(core): add quick-add parser and English date grammar`
- `test(core): add quick-add parser unit, DST, offset, and fuzz tests`
- `docs(domain): document quick-add parser grammar and language plugins`
- `docs(tasks): add P1-T11a quick add parser report`

## What was built

1. **Quick-add parser package (`packages/core/src/quick-add/`, exported from `packages/core/src/index.ts`)**
   - `types.ts`: Public types (`QuickAddContext`, `QuickAddResult`, `QuickAddDate`, `QuickAddToken`, `QuickAddTagToken`, `QuickAddPriorityToken`, `QuickAddListToken`, `QuickAddDateToken`, `QuickAddEntity`, `QuickAddLocale`, `QuickAddWeekStart`, `QuickAddDateOrder`, `QuickAddPriority`) and the per-language plugin interface (`QuickAddLanguagePack`, `QuickAddWord`, `QuickAddDateParseContext`, `QuickAddDateMatch`).
   - `parser.ts`:
     - `parseQuickAdd(input, ctx)`: Pure, deterministic, linear-time parser that never throws on arbitrary user text and never reads the system clock (`Temporal` only, zero `Date`, zero top-level `Temporal` calls, zero new runtime dependencies).
     - Scans whitespace-delimited atoms keeping quoted `#` / `^` shortcuts (`#"two words"`, `^"My list"`) intact, matches existing tags and lists via cached `Intl.Collator(locale, { sensitivity: 'accent' })`, matches `!low`/`!medium`/`!high` via the active language pack's `priorityKeywords`, then delegates non-shortcut word segments to `pack.findFirstDate(...)`.
     - Computes exact UTF-16 `[start, end)` offsets into `input`, collapses whitespace in the remaining text to produce `title`, deduplicates `tagIds` in first-seen order, and applies last-wins semantics for repeated `^List` / `!priority` tokens.
     - `applyDismissals(result, dismissedIds)`: Losslessly removes dismissed token IDs (`Iterable<string>`), restores their original text into `title` at exact original positions, and re-derives `tagIds`, `priority`, `listId`, and `date` using the same derivation path as `parseQuickAdd`.
   - `lang-en.ts`: `englishQuickAddLanguagePack` implementing the bounded English date & time grammar (`today`, `tomorrow`, full/3-letter weekdays, `next <weekday>`, `next week`, 12h/24h times with optional leading `at`, `dd/mm` / `dd/mm/yyyy` with `dmy` and `mdy` order, `<DATE> [at] <TIME>`, `[at] <TIME> <DATE>`, and English `every ...` recurrence guard).
   - `index.ts` & `packages/core/src/index.ts`: Re-exports all runtime functions and types from `@brinketask/core`.

2. **Tests (`packages/core/src/quick-add/parser.test.ts`)**
   - 108 Vitest tests using a fixed injected `Temporal.ZonedDateTime` clock covering:
     - Every shortcut type alone and combined, unknown entities staying as text, quoted entities with spaces (matched, unknown with inner date words, empty quotes, unclosed quotes), mid-word `#`/`!`/`^` (`C#`, `wow!`, `foo!high`, `bar^Work`, `2^3`), repeated tags/lists/priorities, prototype-property negative controls (`constructor`, `toString`, `__proto__`, `!constructor`, `next constructor`).
     - Unicode matching (`CAFÉ` / `cafe\u0301` vs `café`, `cafe` rejected under accent sensitivity, exact-case tie-break for duplicate list names).
     - Every English date and time form, including `mon` on a Monday, `next <weekday>` and `next week` across `weekStart: 'monday' | 'sunday' | 'saturday'`, bare time before/at/after `now.toPlainTime()`, `at 9` rejection, `dd/mm` today included, year rollover (`02/01` on `2026-12-30`), leap day (`29/02` in non-leap year, on leap day, after leap day, and across non-leap century `2100` -> `2104-02-29`), `mdy` mode, invalid dates/times, fractions (`1/2`, `24/7`), recurrence phrases (`every monday`, `every mon 9am`, `every day at 21:00`, `every other friday at 18:00`, `every 2 weeks`) vs normal prose (`Email every client tomorrow`), first-date-wins, word boundaries (`todays`, `today's`, `non-today`, `foo/today`, `#tomorrow`), non-Madrid profile zone (`America/New_York`), and `Europe/Madrid` DST spring-forward gap (`2026-03-29 02:30`) and fall-back overlap (`2026-10-25 02:30`).
     - Exact UTF-16 offsets with surrogate-pair emoji, ZWJ sequences, and accented characters.
     - `applyDismissals` single-token dismissal, priority/list fallback to earlier token, full dismissal restoring exact collapsed input, and empty/unknown ID no-op.
     - Idempotence across representative inputs.
     - Deterministic seeded PRNG (Mulberry32, seed `0x20261214`) fuzz test across 500 random inputs verifying zero throws, valid non-overlapping UTF-16 offsets, unique `tagIds`, at most one date token, and lossless full dismissal.

3. **Documentation (`docs/domain/quick-add.md`)**
   - Full API contract, chip dismissal workflow for T11b, grammar reference tables with examples and results, all design decisions, and a step-by-step guide for adding a second language pack.

## Decisions

- **Priority scale & omitting `!1`/`!2`/`!3`:** Emitted priority values match `TaskPriority` (`1` low, `3` medium, `5` high from `DATA-MODEL.md`), so T11b can pass `result.priority ?? 0` directly to `CreateTaskInput` and look up `priority.p${p}` i18n keys. Numeric shorthands (`!1`/`!2`/`!3`) are intentionally omitted to avoid ambiguity between Todoist-style P1 ("high") and BrinkeTask's `p1` (`1` = low).
- **Unicode entity matching:** Uses `Intl.Collator(locale, { sensitivity: 'accent' })` so matching is case-insensitive and NFC/NFD-normalising while keeping accented and unaccented characters distinct (aligned with PostgreSQL's `lower(name)` tag uniqueness). For duplicate list names, exact-case match wins first, then first collator match in `ctx.lists`.
- **Repeated shortcuts:** All recognised `#tag`, `^List`, and `!priority` tokens are recorded in `tokens` and stripped from `title` (preserving idempotence and making `applyDismissals` lossless). `tagIds` are deduplicated in first-seen order; for repeated `^List` or `!priority`, the last active token wins.
- **Bounded date semantics:**
  - Bare weekdays (`monday`/`mon`) always resolve to the next occurrence strictly after today (`mon` on Monday -> +7 days).
  - `next week` resolves to the first day of the calendar week following today's week under `ctx.weekStart`; `next <weekday>` resolves to that weekday inside that following calendar week.
  - Bare times (`21:00`, `at 9am`) resolve to `today` when strictly after `now.toPlainTime()`, and `tomorrow` when at or before `now.toPlainTime()`. Explicit date + time keeps the explicit date.
  - Numeric dates require two-digit day and month (`dd/mm` or `dd/mm/yyyy`) so prose fractions (`1/2`, `24/7`) never false-positive. `dd/mm` includes today and rolls over to next year (or next leap year for `29/02`) when past.
  - Only the first contiguous date/time expression is applied; later ones remain in `title`.
  - Recurrence phrases (`every monday`, `every mon 9am`, `every day at 21:00`, etc.) are skipped completely so they stay in `title` without leaking trailing times.
- **DST gap/overlap handling:** Civil `(PlainDate, PlainTime)` wall-clock values are returned verbatim (e.g. `2026-03-29 02:30` in `Europe/Madrid`); instant resolution (`disambiguation: 'compatible'`) stays on the server / `resolveWallClock` per `DATA-MODEL.md` and `SPEC-MVP.md` §5.3.
- **Prototype-property safety:** Weekday lookup uses `Map` and `priorityKeywords` / `LANGUAGE_PACKS` lookups use `Object.hasOwn(...)` so words like `constructor`, `toString`, or `__proto__` can never match.

## Verification

All commands were executed after committing the code, tests, and docs (clean working tree for `nix flake check`).

### 1. Local checks inside `nix develop` (Node 24 + `temporal-polyfill`)

Command:
```sh
nix develop -c sh -c 'pnpm typecheck && pnpm lint && pnpm -r test && pnpm build'
```
Result: exited `0` (duration 43s).
- `pnpm typecheck`: `packages/core`, `apps/server`, `apps/web` — passed with 0 errors.
- `pnpm lint` (`eslint . && prettier --check .`): 0 ESLint errors/warnings; `All matched files use Prettier code style!`.
- `pnpm -r test`:
  - `packages/core`: `Test Files  14 passed (14)`, `Tests  572 passed (572)` (including 108 in `src/quick-add/parser.test.ts`).
  - `apps/web`: `Test Files  11 passed (11)`, `Tests  212 passed (212)`.
  - `apps/server`: unit tests passed (DB integration tests ran in `nix flake check` below).
- `pnpm build`: `packages/core`, `apps/server`, and `apps/web` built cleanly.

### 2. Dual-runtime check on Node 26 (native `Temporal`) + lazy-load check

Command:
```sh
node --version && node -e "console.log('native Temporal:', typeof globalThis.Temporal)" && ./node_modules/.bin/vitest run --root packages/core && node --input-type=module -e "const orig = globalThis.Temporal; delete globalThis.Temporal; const m = await import('./packages/core/dist/index.js'); console.log('module loaded without Temporal:', typeof m.parseQuickAdd, typeof m.applyDismissals); globalThis.Temporal = orig;"
```
Verbatim summary output:
```text
v26.12.1
native Temporal: object
 Test Files  14 passed (14)
      Tests  572 passed (572)
module loaded without Temporal: function function
```

### 3. Nix formatting and full `nix flake check` (includes PostgreSQL integration tests and NixOS VM tests)

Command:
```sh
nix fmt -- --fail-on-change && nix flake check --no-write-lock-file -L
```
Verbatim summary output (exited `0`, duration 2m22s):
```text
traversed 462 files
emitted 10 files for processing
formatted 10 files (0 changed) in 87ms
running 24 flake checks...
brinketask-quality> All matched files use Prettier code style!
brinketask-quality> packages/core test:  Test Files  14 passed (14)
brinketask-quality> packages/core test:       Tests  572 passed (572)
brinketask-quality> apps/web test:  Test Files  11 passed (11)
brinketask-quality> apps/web test:       Tests  212 passed (212)
brinketask-quality> apps/server test:  Test Files  23 passed (23)
brinketask-quality> apps/server test:       Tests  370 passed (370)
all checks passed!
```

## Self-review against `docs/CONVENTIONS.md`

- [x] **Scope & dependencies:** Pure library work in `packages/core` only; zero new runtime dependencies; `pnpm-lock.yaml` untouched.
- [x] **Time zones, DST, and clock handling (§6):** Zero `Date`, `Date.now()`, or `Temporal.Now` calls anywhere in implementation or tests; fixed injected `Temporal.ZonedDateTime` clock; DST gap and fall-back wall-clock behavior tested and documented; verified on both Node 24 (`temporal-polyfill`) and Node 26 (native `Temporal`) and verified module import succeeds without `globalThis.Temporal`.
- [x] **Input safety & validation (§5):** Pure, linear-time, never throws on arbitrary user text; prototype-safe lookups (`Map` + `Object.hasOwn`) verified with negative-control tests; `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` clean.
- [x] **Tests (§11):** Table-driven exact assertions (exact title, `tagIds`, `priority`, `listId`, `date`, token count, UTF-16 offsets) with negative controls, idempotence checks, and deterministic seeded fuzz test.
- [x] **Docs & hygiene (§12):** `docs/domain/quick-add.md` added; `git diff --check` clean; grep scan confirmed zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or file-scheme links; `research/` and `spikes/` untouched.
- [x] **N/A sections:** Lock ordering (§1), retries/idempotency (§2), DB transactions (§3), auth/CSRF (§4), server logging (§7), SSRF (§8), shell scripts (§9), and NixOS module secrets (§10) were not modified by this `packages/core`-only task.

## Fix r1

Addressed every finding from `reviews/PR30-r1-gpt.md`:

1. **Linear-time entity lookup (`packages/core/src/quick-add/parser.ts`):** Replaced per-shortcut linear catalog scans with a lazily built per-parse `Map` index (`exact` + `name.toLocaleLowerCase(locale).normalize('NFC')`), preserving exact-case tie-breaking, first-seen ordering, and Unicode accent-sensitive equivalence. Added an instrumented `name`-getter regression test in `packages/core/src/quick-add/parser.test.ts` covering 100 distinct misses and 100 repeated misses against 100-entry tag/list catalogs (asserting exactly `100` reads per catalog, linear in `catalog + misses`).
2. **Coordinated weekday recurrence guard (`packages/core/src/quick-add/lang-en.ts`):** Extended `recurrenceSkipCount` to swallow coordinated weekday lists (`every monday and friday`, `every monday, wednesday and friday`, Oxford comma / comma-separated lists, and optional trailing `[at] <TIME>`) so the whole phrase stays in `title` without leaking the last weekday into a due date. Added fixed-clock regression tests.
3. **Dismissal ID scoping (`docs/domain/quick-add.md`):** Documented that callers must clear or reconcile `dismissedIds` whenever raw input changes, with the same-length collision example (`"Meet monday"` -> `"Meet friday"`, both `date:5:11`).
4. **Idempotence & reparsing source (`docs/domain/quick-add.md`, `packages/core/src/quick-add/parser.test.ts`):** Documented that callers must always reparse `result.input` (not `result.title`), qualified the idempotence guarantee for whitespace normalization inside quoted entities, and added the `Plan #"two  words"` test case alongside the representative idempotence tests.
5. **Temporal max-date boundary (`packages/core/src/quick-add/lang-en.ts`, `packages/core/src/quick-add/parser.test.ts`):** Wrapped relative-date arithmetic and `dd/mm` construction so `RangeError` at extreme clocks (such as `+275760-09-13T00:00:00Z[UTC]`) is treated as an unmatched expression rather than throwing, and added fixed-clock boundary tests.

### Fix r1 verification

- `nix develop -c sh -c 'pnpm typecheck && pnpm --filter @brinketask/core test'`: passed (`packages/core`, `apps/server`, `apps/web` typecheck 0 errors; `packages/core`: `Test Files  14 passed (14)`, `Tests  588 passed (588)`, including 124 in `src/quick-add/parser.test.ts`).
- `nix develop -c pnpm lint`: passed (0 ESLint errors/warnings; Prettier clean).
- Node `v26.12.1` (native `Temporal`) `./node_modules/.bin/vitest run --root packages/core`: passed (`Test Files  14 passed (14)`, `Tests  588 passed (588)`).
- `git diff --check`: clean.

## Fix r2

Addressed both findings from `reviews/PR30-r2-gpt.md`:

1. **Collation-compatible fallback lookup (`packages/core/src/quick-add/parser.ts`, `packages/core/src/quick-add/parser.test.ts`):** Kept the exact-name `Map` for exact-case matches and replaced the locale-lowercase + NFC fallback map with a once-per-catalog index built with the cached `Intl.Collator(locale, { sensitivity: 'accent' })` (sorting once by `collator.compare` with original catalog order as tie-breaker, retaining the first catalog entry per `compare === 0` equivalence group, and binary-searching groups on fallback). Kept the linear `name`-read regression test passing (`100` reads per catalog across 100 distinct and 100 repeated misses) and added the Greek sigma/final-sigma (`#ς` <-> `σ`, plus exact-match and first-entry tie-break) regression test alongside it.
2. **Full-span skip for unrepresentable dates (`packages/core/src/quick-add/lang-en.ts`, `packages/core/src/quick-add/parser.test.ts`):** Distinguished recognized-but-unrepresentable date expressions (`Temporal` `RangeError`) from unrecognized words via a discriminated `DatePartMatch` union, skipping the full span (including attached leading/trailing times) without retrying inside it or emitting a date chip. Added the near-max-clock `Plan next friday` (`+275760-09-10`) and max-clock `Plan tomorrow 21:00` / `Plan at 21:00 tomorrow` (`+275760-09-13`) cases to the boundary test table.

### Fix r2 verification

- `nix develop -c sh -c 'pnpm typecheck && pnpm lint && pnpm --filter @brinketask/core test'`: passed (`packages/core`, `apps/server`, `apps/web` typecheck 0 errors; ESLint + Prettier clean; `packages/core`: `Test Files  14 passed (14)`, `Tests  592 passed (592)`, including 128 in `src/quick-add/parser.test.ts`).
- Node `v26.12.1` (native `Temporal`) `./node_modules/.bin/vitest run --root packages/core`: passed (`Test Files  14 passed (14)`, `Tests  592 passed (592)`).
- `git diff --check`: clean.
