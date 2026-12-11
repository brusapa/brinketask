# Review round 4 of PR #9 by Claude Opus 5.5

## Summary

Fix round 3 resolves every round 3 finding and all three brief items. The commits are `6a4a361` (Tomorrow snooze), `7e1b6d3` (generated link table) and `bf12b6a` (report).

- **Tomorrow snooze:** it now falls back to the `'later'` instant in an overlap, so the result is always after `now`. A targeted probe of about 2.8 million cases around fall-back transitions found no result at or before `now`, on both runtimes.
- **Link table:** the committed table is reproducible byte for byte from the official tzdata 2026a tarball. Links now resolve the same way on Node 26 (tzdata 2026e) and Node 24 (2026a).

I checked the orchestrator's 2026f observation against the real tarball. Keeping the 2026a pin and the four POSIX mappings is the right choice for this project. It needs documenting, so I classify it as MINOR, not BLOCKING. Reasoning is in the section on that observation below.

There are no BLOCKING or IMPORTANT findings.

## Resolution of previous findings and brief items

| # | Source | Status | Evidence |
| --- | --- | --- | --- |
| 1 | GPT r3 IMPORTANT 1 / brief 1: Tomorrow snooze can return a past instant when a fall-back crosses midnight | **Resolved** | `resolveSnoozeTargetInstant` (`packages/core/src/dates.ts:95`) tries `'compatible'`. If that result is at or before `now`, it tries `'later'`. If still not after `now`, it uses the next civil day. Both the all-day path (`:151`) and the timed path (`:157`) use it.<br>• `resolveWallClockValidated` gained an optional `disambiguation` parameter that defaults to `'compatible'` (`temporal.ts:90`), so other callers are unchanged.<br>• The two `America/St_Johns` 2009-11-01 regression cases (timed, and all-day with a 00:00 default) go through both `computeSnoozeTomorrow` and `computeSnoozeFireAt`. Both expect `03:30Z` and assert `> now`.<br>• My probe covered 15 zones with fall-back or midnight transitions, 2000–2030 (St_Johns, Havana, Gaza, Beirut, Santiago, Asuncion, Cairo, Lord Howe, Chatham, Troll, Azores, …). `now` ran from −3 h to +4 h around each backward transition, firing times from 0 to −24 h, both task kinds. Result: 2,784,600 cases per runtime, **0** at or before `now` and **0** wall-clock mismatches, on both Node 26.12.1 and Node 24.22.3.<br>• The JSDoc and `docs/domain/recurrence.md` both describe the overlap rule. |
| 2 | GPT r3 IMPORTANT 2 + Claude r3 MINOR 1 / brief 2: link → primary resolution depended on the runtime | **Resolved** | `packages/core/scripts/gen-zone-links.mjs` generates `packages/core/src/zone-links.generated.ts`: 135 links, frozen, sorted, chains resolved, `Etc/*` targets excluded, header records the version and URL.<br>• I downloaded tzdata 2026a, ran the generator into a temporary output, and the result is **byte-identical** to the committed file.<br>• `normalizeRegionTimeZone` maps the input through the table before calling `Intl` or Temporal (`time-zone.ts:95`). It maps `Intl` output again (`:119`), and the `supportedValuesOf` fallback goes through the same table.<br>• Using `Object.hasOwn` keeps prototype keys out of the lookup; there is a `constructor` rejection test.<br>• The stubbed two-mode newer ECMA-402 test now covers `Canada/Eastern`, `Japan`, `EST`, `GB` and `CET`.<br>• A table-invariant test checks that every value is a primary, not a key, has no `Etc/` prefix, and normalizes to itself.<br>• My runtime probe of 15 ids on both runtimes gives identical normalized output. Node 26's own Temporal returns `Canada/Eastern`, `Japan`, `EST` and `EST5EDT` unchanged, so without the table the two runtimes would diverge.<br>• Stale cache comment fixed (`time-zone.ts:51`). |
| 3 | Brief 2: bundle impact | **Resolved** | I re-ran the report's command: `origin/main` is 673 / 427 B; HEAD is **34,563 B min / 10,141 B gz**, matching the report exactly. The table costs about +3.1 kB min / +1.1 kB gz. The web bundle does not import it. |
| 4 | GPT r3 MINOR / brief 3: report consistency | **Resolved** | Historical bundle rows are labelled `07e5730` and `8032b70`. The current row is `7e1b6d3`. The "Fix round 3" section maps items to commits, lists the +29 tests, and gives 400/400 counts, which match my runs. |
| 5 | Round 1 and round 2 items | **Still resolved** | All 400 core tests pass on both runtimes. That includes the performance guards, strict schemas, preset `SKIP=BACKWARD`, discriminator codes, the earlier Tomorrow cases and the CLDR legacy-id cases. Server and web suites are unchanged and pass. |

## On the orchestrator's tzdata observation (pin 2026a vs. latest 2026f)

**Verified:** in the 2026f `backward` file, `EST5EDT`, `CST6CDT`, `MST7MDT` and `PST8PDT` are standalone `Zone`s using a `USback` copy of the US rules. Regenerating from 2026f gives a table that differs from 2026a in exactly those four entries; nothing else in the table is out of date.

**Judgement: keep the pin and the mapping.** It is acceptable and should not be regenerated as-is:

1. **Same future behaviour.** On Node 26 (tzdata 2026e, where these four are standalone zones), each pair had 0 hours with a different UTC offset from 1967 to 2060. All differences are before 1967. BrinkeTask only schedules future civil times, so the mapping changes no fire time.
2. **Regenerating would reintroduce the bug round 3 fixed.** Without those entries, Node 26 returns `EST5EDT` (its Temporal and `Intl` keep it as is), while Node 24's ICU (2026a) maps it to `America/New_York`. The same profile would get different stored ids depending on the server runtime. It would also undo the round 2 brief's approved `EST5EDT → America/New_York` behaviour, and the existing alias tests would fail on Node 26.
3. **Consistent with the decision.** `DECISIONS.md:125` asks for regional zones. A POSIX rule name is not a region, and mapping it to the region the user almost certainly means fits that decision.

The remaining risk is that IANA keeps these as zones so they can diverge if a place changes its DST rules. That is theoretical for a to-do app, and it is not captured anywhere in the code. Hence MINOR 1.

## New findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

**1. The four POSIX mappings are an undocumented side effect of the pinned version.** `packages/core/scripts/gen-zone-links.mjs:166` and `packages/core/src/zone-links.generated.ts:1-16`
- **Problem:** the header says the table is a pure derivation of tzdata 2026a. The docs and REPORT say 2026a "matches the runtime ICU", but that is only true for Node 24; the target runtime, Node 26, ships 2026e.
- **Effect:** anyone who later regenerates from tzdata 2026b or newer will silently drop `est5edt`, `cst6cdt`, `mst7mdt` and `pst8pdt`. The Node 26 tests would catch the four aliases, but the intent is not written down anywhere.
- **Fix:** in the generator, add an explicit, commented `PRODUCT_ALIASES` override for the four ids. It should state that IANA made them standalone zones from 2026b, that their offsets match the regional zones from 1967 on, and that BrinkeTask maps them to regions on purpose. Emit the overrides into the generated file regardless of tzdata version. Add one sentence to `docs/domain/recurrence.md` saying the server runtime may ship a newer tzdata than the table.
- **Optional:** regenerate from 2026f with the override. The output would match today's table apart from the version header.

**2. The regeneration recipe in the generated header fails on a clean machine.** `packages/core/src/zone-links.generated.ts:12`
- **Problem:** `tar -xz -C /tmp/tzdata` needs the directory to exist already.
- **Fix:** emit `mkdir -p tzdata && curl … | tar -xz -C tzdata` with a relative path from the template at `gen-zone-links.mjs:207-208`, then regenerate.

## What I verified

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` (nix dev shell, Node 24.22.3) | pass |
| `pnpm -r typecheck`, `pnpm lint` (eslint and prettier, including the new `.mjs` config), `pnpm -r build` | pass |
| `pnpm -r test` (Node 24.22.3) | core 400/400; server 147 passed, 53 skipped; web 6/6 |
| Core Vitest on Node 26.12.1 (native Temporal, ICU tzdata 2026e) | 400/400, including the performance guards |
| `nix shell nixpkgs#nodejs_24` | Node 24.22.3, ICU 78.3, tzdata 2026a, matching the generated header |
| Generator reproducibility, official tzdata 2026a | byte-identical to the committed file |
| Generator on official tzdata 2026f | 131 links; the only differences are the four POSIX entries |
| Offsets of `EST5EDT`/`CST6CDT`/`MST7MDT`/`PST8PDT` vs. their regional zones, Node 26 | 0 hours different, 1967–2060 |
| Zone normalization probe (15 ids, built `dist`) | identical on both runtimes |
| Targeted Tomorrow-snooze invariant probe | 2,784,600 cases per runtime, 0 failures |
| Bundle-size command from the REPORT | 673 / 427 B base; 34,563 / 10,141 B HEAD, matching the report |
| `nix flake check` | "all checks passed!" |
| `git grep -n "new Date\|Date\.now" packages/core/src` | 0 hits |
| `git diff --check origin/main...HEAD` | clean |
| Code read of `6a4a361`, `7e1b6d3`, `bf12b6a` against the brief and `DECISIONS.md` | consistent |
| Working tree after review | clean; temporary files outside the repo removed |

VERDICT: APPROVE
