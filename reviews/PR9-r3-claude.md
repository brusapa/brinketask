# Review round 3 of PR #9 by Claude Opus 5.5

## Summary

Fix round 2 (commits `dc91f30`, `a719344`, `8032b70`) resolves both IMPORTANT findings and the MINOR from the round 2 GPT review, the MINOR from the round 2 Claude review, and all three brief items.

- **Tomorrow snooze:** the date now comes from the action instant. On 40,000 random cases across Node 26 and Node 24, the result was never at or before `now`.
- **Zone validator:** it now maps legacy ids to IANA primaries before any supported-set check and accepts any id that Temporal can resolve. `EST5EDT`, `CST6CDT`, `MST7MDT` and `PST8PDT` now map to their IANA primaries on both runtimes. `SystemV/EST5`, `Etc/GMT+5` and fixed offsets are still rejected.

I found one new MINOR issue. There are no BLOCKING or IMPORTANT findings.

## Resolution of previous findings and brief items

| # | Source | Status | Evidence |
| --- | --- | --- | --- |
| 1 | GPT r2 IMPORTANT 1 / brief 1: Tomorrow snooze must not be in the past | **Resolved** | `computeSnoozeTomorrow(task, now, reminderFireAt, context)` (`packages/core/src/dates.ts:105`). The civil date is `now` in the effective zone plus one day (`:118` all-day, `:126` timed). The clock time is the reminder's firing time (timed) or the user's default (all-day). `computeSnoozeFireAt` passes `now` (`:142`).<br>• GPT reproduction (all-day, fired March 1 06:00Z, acted March 2 08:00Z) now gives March 3 06:00Z.<br>• Fired 23:50, acted 00:10 the next day: tested floating (Madrid) and pinned (New York). Both give 23:50 on the day after the action.<br>• Acting the same day still gives the round 2 results, including the 08:30 case and both Madrid DST transitions.<br>• Every case asserts `result > now` on both entry points.<br>• My random probe: 20,000 cases per runtime, all-day and timed, pinned and floating, zones including Madrid, New York, Apia, Lord Howe, Troll and Chatham, action up to about 67 h after firing. **0** results at or before `now`. |
| 2 | Brief 1: DECISIONS.md and docs | **Resolved** | The `DECISIONS.md:126` bullet uses the brief's wording exactly. The `computeSnoozeTomorrow` entry in `docs/domain/recurrence.md` describes the new signature and the invariant. |
| 3 | GPT r2 IMPORTANT 2 + Claude r2 MINOR 1 / brief 2: map to IANA primary before the membership check; accept what Temporal resolves | **Resolved** | `canonicalizeLegacyZone` runs before the Temporal check (`time-zone.ts:167`). The supported-set check is now only a fallback when Temporal is missing, and that set goes through the same mapping (`:91–100`, `:179`).<br>• On Node 26 (native Temporal) and Node 24 (polyfill), `EST5EDT`, `CST6CDT`, `MST7MDT` and `PST8PDT` map to New York, Chicago, Denver and Los Angeles.<br>• `SystemV/EST5`, `Etc/GMT+5`, `Factory` and `Etc/Unknown` return `null`. UTC aliases (now including `Etc/Greenwich`) return `UTC`.<br>• The four aliases go through `taskDateInputSchema` and then the pinned-instant helpers, `isOverdue` and `computeReminderFireAt` (`schemas.test.ts`).<br>• A stubbed test of the newer ECMA-402 behaviour checks `Asia/Calcutta`, `Europe/Kiev` and `US/Eastern` with Temporal present, and the fallback path without it (`time-zone.test.ts`). It passes on both runtimes. |
| 4 | GPT r2 MINOR / brief 3: REPORT consistency | **Resolved** | The `task.dueTime` bullet (REPORT line 55) and the CLDR-id bullet (line 59) are rewritten and labelled as pre-fix history. The new "Fix round 2" section maps each item to its commit. It lists the tests added (+14) and per-runtime counts of 371/371, which match my runs. |
| 5 | Round 1 items (all resolved in round 2) | **Still resolved** | No regressions. The performance guard tests pass on both runtimes. The strict-schema, preset, discriminator-code and `/me` tests pass. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**1. Links outside the table stay non-primary if a runtime adopts the newer ECMA-402 behaviour.** `packages/core/src/time-zone.ts:38` (table) and `:167` (lookup)
- **Problem:** IANA primaries are now guaranteed only for the 19 CLDR ids, the four POSIX links and the `US/*` family. In the newer ECMA-402 behaviour, `resolvedOptions().timeZone` returns the input id unchanged. Temporal also accepts that id, so the validator returns it as is.
- **Effect:** I patched `Intl.DateTimeFormat` on Node 26 to simulate this behaviour:
  - `Japan`, `GB`, `Canada/Eastern`, `America/Montreal`, `Australia/ACT`, `Brazil/East` and `CET` all come back unchanged.
  - `EST` also comes back unchanged. In tzdata before 2024b it is a fixed −05:00 zone, which the "regional zones only" rule in DECISIONS.md is meant to exclude.
- **Today's runtimes:** both canonicalize these ids correctly (`Japan` → `Asia/Tokyo`, `EST` → `America/Panama`, `CET` → `Europe/Brussels`). The table covers everything the brief listed, so this is a hardening gap, not a regression.
- **Fix:** generate the table from the tzdata `backward` file, or add the remaining region links: `Canada/*`, `Australia/*`, `Brazil/*`, `Chile/*`, `Mexico/*`, single-word links such as `Japan`, `GB`, `NZ`, `ROC`, and `EST`/`MST`/`HST`/`CET`/`EET`/`MET`/`WET`. Then extend the stubbed ECMA-402 test with `Japan` → `Asia/Tokyo` and `EST` → `America/Panama`.
- **Related nit:** the cache comment at `:104` ("~600 valid names") is now an undercount, because links are cached under their input key as well. The cache is still bounded by the size of the tz database.

## What I verified

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` (nix dev shell) | pass |
| `pnpm -r typecheck`, `pnpm lint` (eslint + prettier), `pnpm -r build` | pass |
| `pnpm -r test` (Node v24.22.3) | core 371/371; server 147 passed, 53 skipped (pod integration); web 6/6 |
| Core Vitest on Node v26.12.1 (native Temporal) | 371/371 |
| Core Vitest via `nix shell nixpkgs#nodejs_24` (v24.22.3, polyfill) | 371/371, same count |
| Performance guard tests (10-year < 150 ms, 100-year < 1 s) | pass on both runtimes |
| `nix flake check` | "all checks passed!" |
| `git grep -n "new Date\|Date\.now" packages/core/src` | 0 hits |
| `git diff --check origin/main...HEAD` | clean; spikes/research untouched |
| Zone probe against `packages/core/dist`, 27 ids, both runtimes | as in the resolution table; same results on both runtimes |
| Simulated newer ECMA-402 `resolvedOptions` | table ids map correctly; MINOR 1 for the rest |
| Random Tomorrow-snooze invariant probe | 0 of 40,000 results at or before `now` |
| Code read of the fix commits since round 2 (source, tests, DECISIONS, docs, REPORT) | consistent with the brief |
| Working tree after review | clean; temporary probe files removed |

VERDICT: APPROVE
