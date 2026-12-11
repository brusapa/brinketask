# Review round 2 of PR #9 by Claude Opus 5.5

## Summary

Fix round 1 resolves every round-1 finding from both reviews and all ten brief items. The evidence is below.

The riskiest change is the new O(1) fast-skip for overdue DAILY and WEEKLY occurrences. I compared it against the pre-fix engine on 20,000 random cases and the results matched exactly. The cases covered:
- DAILY, WEEKLY and MONTHLY rules, with INTERVAL, BYDAY, WKST, COUNT and UNTIL
- all-day, floating and pinned tasks
- DST zones, plus Apia, Lord Howe, Chatham and Troll

Performance went from seconds to sub-millisecond.

I found one new MINOR robustness issue in the zone validator. No BLOCKING or IMPORTANT findings remain.

## Resolution of previous findings and brief items

| # | Source | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Claude I-1 / brief 1: IANA primary ids | **Resolved** | `Asia/Kolkata`, `Europe/Kyiv`, `Asia/Ho_Chi_Minh`, `America/Argentina/Buenos_Aires` and `Pacific/Kanton` come back unchanged.<br>Every listed legacy alias maps to its primary, including `America/Rosario` and `America/Argentina/ComodRivadavia`.<br>Across all of `Intl.supportedValuesOf('timeZone')`, no id is rejected. The only ids rewritten are the 19 table entries.<br>UTC aliases still return `UTC`; `Etc/GMT+1` is still rejected. Table-driven tests are in `time-zone.test.ts`. |
| 2 | GPT I-1 / brief 2: Temporal-resolvable zones only | **Resolved** | `SystemV/EST5` → `null`. Through `taskDateInputSchema` it gives `invalid_time_zone`.<br>The Temporal check is lazy: it runs inside the function, never at module top level.<br>An end-to-end test carries a parsed zone through `computePinnedDueAt`, `resolveTaskInstant`, `taskCivilDateInProfileZone` and `isOverdue`. |
| 3 | GPT I-4, Claude I-2 / brief 3: performance | **Resolved** | Memoized `Map`; it caches only validated zones, keyed by the lowercased input, so it is bounded. `resolveWallClockValidated` is used inside loops. Civil fast-skip plus instant comparisons only near the cutoff.<br>My timings, Node 26 / Node 24 + polyfill:<br>• daily 10 years overdue: 0.09 / 0.63 ms<br>• daily 100 years: 0.07 / 0.48 ms<br>• weekly MO,WE,FR 100 years: 0.11 / 0.49 ms<br>• monthly 100 years (no fast path): 7.7 / 13.8 ms<br>• `normalizeRegionTimeZone` × 10k: 2.2 / 3.8 ms<br>Guard tests exist (`recurrence.test.ts:1795` < 150 ms, `:1819` < 1000 ms). The randomized comparison shows identical `occurrenceCount`, `skippedOverdueCount` and status. |
| 4 | GPT I-2, Claude m-3 / brief 4: strict schemas | **Resolved** | `timezone` and `bogus` → `unknown_field`.<br>`{offset, offsetMinutes:0, daysBefore:2}` and `{offset, offsetMinutes:10, atTime}` → `invalid_reminder_shape`.<br>Extra key in `taskRecurrenceInputSchema` → `unknown_field`; extra key in a reminder list item → `unknown_field`. |
| 5 | GPT I-3, Claude m-5 / brief 5: Tomorrow snooze | **Resolved** | 30 min before 09:00 on 2026-03-28 Madrid → 2026-03-29 08:30+02:00.<br>Fall-back case → 08:30+01:00.<br>Fired at 02:30 the day before the gap → 03:30+02:00 (`compatible`).<br>Pinned New York → 08:00 local.<br>All-day → 06:00 user default.<br>The DECISIONS.md bullet is added verbatim, and docs/domain is updated. |
| 6 | Claude m-4 / brief 6: `custom` preset | **Resolved** | `skip` is removed from the type, and a runtime `skip:'OMIT'` is ignored. MONTHLY and YEARLY always emit `RSCALE=GREGORIAN;SKIP=BACKWARD`; DAILY emits plain `FREQ=DAILY`. Tests are added. |
| 7 | GPT m-1 / brief 7: stable codes | **Resolved** | `offsetReminderInputSchema.safeParse({kind:'allday',…})` and the reverse both yield `invalid_reminder_kind`, as do union bad-kind, string and null inputs. No English Zod messages appeared in any probe. |
| 8 | Claude m-6 / brief 8: `/me` split | **Resolved** | `meResponseSchema` uses `z.string().min(1)`, and `apps/web/src/api.ts` uses it. A web test with `Future/New_Zone` passes. `meInputSchema` keeps `regionTimeZoneSchema`. Server sources were not touched by the fix round, so `/api/v1/me` behaviour is unchanged. |
| 9 | GPT m-2 / brief 9: bundle report | **Resolved** | Re-running the exact command recorded in the REPORT reproduces 673 / 427 B (`origin/main`) and 30,317 / 8,649 B (HEAD). The web build reproduces 430.65 kB / 132.47 kB gzipped. |
| 10 | Brief 10: REPORT "Fix round 1" | **Resolved** | The section lists items → commits, tests added (+59 core, +1 web), timings and per-runtime counts. All of these match my runs. |

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**1. The supported-set check runs before the legacy table, so the result still depends on how the runtime canonicalizes ids** — `packages/core/src/time-zone.ts:116` (check) vs `:119` (table lookup)
- **The problem:** `resolved` must be in `Intl.supportedValuesOf('timeZone')` before the CLDR→IANA mapping runs. Today this works only because V8 returns CLDR ids from both APIs.
- **When it breaks:** in a runtime with the newer ECMA-402 time-zone canonicalization behaviour, `supportedValuesOf` lists IANA primaries and `resolvedOptions().timeZone` returns the input id case-normalized but not canonicalized. Firefox does this already, and a future Node may too.
- **Effect (simulated by patching `Intl` on Node 26):**
  - `Asia/Calcutta` → `null`
  - `Europe/Kiev` → `null`
  - `US/Eastern` → `null`
  - `Asia/Kolkata` and `Europe/Madrid` still pass.
- **Brief requirement:** this is the "independent of whether the runtime's ICU returns the CLDR or the IANA id" goal, met in one direction only.
- **Side effect:** `EST5EDT`, `CST6CDT`, `MST7MDT` and `PST8PDT` are rejected even though Temporal accepts them. This is not a regression, since `origin/main` also rejected them.
- **Why only MINOR:** the server runtime is pinned, the browser no longer runs this validator on `/me`, and the existing link tests would fail on an upgrade.
- **Fix:**
  - Apply `CLDR_LEGACY_TO_IANA_PRIMARY` before the membership test.
  - Accept an id if `supported.has(canonical)`, or if Temporal accepts it when Temporal is present, so the supported-set filter only acts as the fallback where Temporal is missing.
  - Add a unit test that stubs `Intl.supportedValuesOf` and `resolvedOptions` with this behaviour and checks that `Asia/Calcutta` → `Asia/Kolkata`.

**Note, no action needed:** when called with `{kind:'tomorrow'}` and no `reminderFireAt`, `computeSnoozeFireAt` throws a native `TypeError`. TypeScript already makes the field required, and the API layer will build this target, so this is acceptable.

## What I verified

| Check | Result |
| --- | --- |
| `nix develop -c pnpm install --frozen-lockfile` | pass |
| `pnpm -r typecheck`, `pnpm -r build`, `pnpm lint` (eslint + prettier) | pass |
| `pnpm -r test` (Node v24.22.3) | core 357/357; server 147 passed, 53 skipped (pod integration); web 6/6 |
| Core Vitest on Node v26.12.1 (native Temporal) | 357/357 |
| Core Vitest via `nix shell nixpkgs#nodejs_24` (v24.22.3, polyfill) | 357/357 (same count) |
| `nix flake check` | "all checks passed!" |
| `nix build .#brinketask` | pass |
| `git grep -n "new Date\|Date\.now" packages/core/src` | no hits |
| `git diff --check origin/main...HEAD` | clean |
| Randomized comparison of HEAD `nextOccurrence` vs pre-fix engine (built from the round-1 review commit) | 20,000 random `repeat_from=due` cases (DAILY, WEEKLY with BYDAY/WKST, MONTHLY; COUNT/UNTIL; all-day, floating, pinned; DST and dateline zones; completion from −2 days to +24 years): **0 mismatches** and no new errors. Before I excluded `Asia/Kolkata`, its only differences were the intended `Asia/Calcutta` → `Asia/Kolkata` rename. |
| Zone, schema, snooze, preset and performance probes against `packages/core/dist` | as in the resolution table |
| Bundle measurement (exact REPORT command) and web build | numbers reproduced exactly |
| Server use of the changed APIs | only `config.ts` uses `normalizeRegionTimeZone`; no `/me` server change |
| Working tree after review | clean; temporary files removed |

VERDICT: APPROVE
