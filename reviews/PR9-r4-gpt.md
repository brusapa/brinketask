# Review round 4 of PR #9 by GPT-6 Codex

The three round-3 fixes resolve the snooze regression, the incomplete timezone mapping, and the stale bundle measurement. I found three minor documentation and generator issues. No blocking or important findings remain.

## New findings

| Severity | Location | Finding and concrete fix |
|---|---|---|
| MINOR | `packages/core/scripts/gen-zone-links.mjs:223` | The generated regeneration command extracts into a hard-coded absolute directory and fails on a clean machine unless that directory already exists. This also conflicts with the fix brief’s path rule. Create a temporary directory with `mktemp -d`, use the resulting variable in both commands, and regenerate the header. |
| MINOR | `packages/core/scripts/gen-zone-links.mjs:217` | The generator always labels its output as preserving `zone.tab` primaries, even when the optional inputs are absent or explicitly disabled. Regenerating from `backward` alone can therefore produce different mappings under the same provenance label. Require the companion files for this generation mode, or emit the actual inputs and matching regeneration command in the header. |
| MINOR | `tasks/P1-T1-core-recurrence.REPORT.md:63` | The opening test-count table still reads as current and lists 298 tests on each runtime. The round-3 section correctly lists 400. Label the opening table with its historical revision or update it to 400 on both runtimes. |

## Timezone release decision

**Keep the 2026a pin for this PR.** Node 24.22.3 reports tzdata `2026a`, matching the brief’s runtime criterion. I independently regenerated the committed table byte-for-byte from that release. Regenerating from `2026f` changed exactly four mappings, removing `EST5EDT`, `CST6CDT`, `MST7MDT`, and `PST8PDT`.

The release boundary matters here. The official `2026b` and `2026c` archives still define all four as Links. `2026d` restores them as standalone Zones. IANA records that the change affects timestamps before October 30, 1966. Mapping the four inputs to New York, Chicago, Denver, and Los Angeles therefore preserves future civil-time scheduling under the published rules and retains the regional IDs required by the earlier brief. The pin selects alias mappings only. The runtime still supplies each region’s transition rules. [IANA release notes](https://data.iana.org/time-zones/tzdb/NEWS)

## Previous findings and brief items

| Round and item | Status | Evidence |
|---|---|---|
| R1 item 1 · Claude important 1 · primary zone IDs | Resolved | Tests preserve modern IDs including Kolkata, Kyiv, Buenos Aires, and Kanton and map their legacy spellings back to them. The generated table also covers the aliases raised in later rounds. |
| R1 item 2 · GPT important 1 · accepted zones must schedule | Resolved | `SystemV/EST5` fails validation with `invalid_time_zone`. Accepted pinned aliases pass through schema parsing, due-instant resolution, overdue classification, and reminder calculation. |
| R1 item 3 · Claude important 2 and GPT important 4 · overdue performance | Resolved | Validated zones are cached. Daily and weekly advancement skips missed positions using civil arithmetic. COUNT, UNTIL, skipped-count, ten-year, and hundred-year guard tests passed on both runtimes. |
| R1 item 4 · Claude minor 3 and GPT important 2 · strict input schemas | Resolved | Tests reject misspelled task fields, extra recurrence fields, and mixed reminder shapes with stable errors. |
| R1 item 5 · Claude minor 5 and GPT important 3 · snoozed reminder time | Resolved | Timed reminders retain their firing wall time across both Madrid DST transitions. All-day reminders use the profile default. |
| R1 item 6 · Claude minor 4 · custom recurrence preset | Resolved | Monthly and yearly presets force `SKIP=BACKWARD`. Daily and weekly presets omit it even when a caller supplies an override. |
| R1 item 7 · GPT minor 1 · discriminator errors | Resolved | Direct tests of both exported reminder schemas receive `invalid_reminder_kind`. |
| R1 item 8 · Claude minor 6 · profile response parsing | Resolved | The web response schema accepts a nonempty zone string, and the profile-rendering test passes with a zone unknown to browser ICU. |
| R1 item 9 · GPT minor 2 · bundle baseline and delta | Resolved | The report’s command reproduced **673 / 427 B** on `origin/main` and **34,563 / 10,141 B** at HEAD, minified / gzipped. The reported delta of **33,890 / 9,714 B** is exact. |
| R1 item 10 · fix report | Resolved | The round-1 section retains its item-to-commit mapping, test additions, runtime counts, and performance measurements. |
| R2 item 1 · GPT important 1 · Tomorrow relative to the action | Resolved | The target civil date comes from `now` in the effective zone. Delayed actions, pinned-zone midnight crossings, Madrid DST transitions, and the St. John’s rollback all pass. The decision and domain guide document the rule. |
| R2 item 2 · GPT important 2 and Claude minor 1 · canonicalize before membership | Resolved | Both Temporal validation and the normalized `Intl` fallback receive the primary ID. Tests exercise input-preserving `Intl`, the four POSIX spellings, UTC aliases, and rejection of fixed offsets and `SystemV` IDs. |
| R2 item 3 · GPT minor · report consistency | Resolved | The earlier snooze and CLDR descriptions are labeled as historical. The round-2 section identifies its commits, 14 added tests, and 371 tests per runtime. |
| R3 item 1 · GPT important 1 · rollback across midnight | Resolved | `packages/core/src/dates.ts:95` tries `compatible`, then `later` if necessary, then the following civil day. Both public-helper regressions return `03:30Z` after the `02:40Z` action in St. John’s. The domain guide documents the overlap rule. |
| R3 item 2 · GPT important 2 and Claude minor 1 · complete mapping and cache comment | Resolved for the committed table | The 135-entry table is frozen, sorted, and chain-resolved. Tests check every key and target, exclude `Etc/*` targets, and cover `Canada/Eastern`, `Japan`, and `EST` with and without Temporal. The cache comment drops the stale estimate. The report records the net table cost as **3,124 B minified / 1,101 B gzipped**. The regeneration issues are listed above. |
| R3 item 3 · GPT minor · current bundle report | Resolved | Historical rows identify `07e5730` and `8032b70`. The current row identifies `7e1b6d3` and matches my measurement. The round-3 section maps the fixes to commits and records the matching 400-test counts. |

## Verification

- Reviewed `git log` and `git diff` from the last round-3 review commit, `1134c11`, through `bf12b6a`, against the governing documents, task brief, and fix brief. The three fix items landed in separate commits.
- Frozen dependency installation, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r test`, and `pnpm -r build` passed. Core passed **400/400** independently on Node **26.12.1** with native Temporal and Node **24.22.3** with the polyfill. Server passed **147**, with **53 skipped**. Web passed **6/6**.
- `nix flake check` completed successfully and reported zero checks requiring execution. Explicit builds of the package, `nixos`, and `nixos-login` check outputs also succeeded.
- `git diff --check origin/main...HEAD` passed. The core scan found zero `new Date` or `Date.now` matches. The spike tree was unchanged, and final `git status --short` was empty.

VERDICT: APPROVE