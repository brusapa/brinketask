# Review round 3 of PR #9 by GPT-6 Codex

## Findings

**IMPORTANT — Tomorrow can still return a past instant when a clock rollback crosses midnight.** `packages/core/src/dates.ts:122` and `packages/core/src/dates.ts:128`. I reproduced this through `computeSnoozeFireAt` for both timed and all-day tasks in `America/St_Johns`. A reminder fired at local midnight on November 1, 2009 (`02:30Z`). Ten minutes later, the rollback had moved the local clock to October 31 at 23:10. From that action, tomorrow was November 1, but `compatible` chose the *first* midnight and returned `02:30Z`, ten minutes before the action. The second midnight, `03:30Z`, satisfies both the requested wall time and the future-only invariant. Keep `compatible` as the default. If its result is at or before `now`, resolve the overlap to the later instant. Add this regression through the public helper for both task kinds.

**IMPORTANT — Link normalization still depends on which aliases the runtime canonicalizes.** `packages/core/src/time-zone.ts:86`, `packages/core/src/time-zone.ts:177` and `packages/core/src/time-zone.ts:179`. I reproduced the input-preserving `Intl` behavior covered by the new test with one additional valid link, `Canada/Eastern`. With Temporal present, normalization returned `Canada/Eastern`. Without Temporal, it returned `null`. The primary is `America/Toronto`. The explicit table fixes every named round-2 example, but checking whether Temporal can construct a zone does not establish its primary ID. Resolve links through a complete, versioned IANA link mapping before either validation branch. Extend the existing two-mode test with `Canada/Eastern` and its primary.

**MINOR — The bundle row labeled `HEAD` still gives round-1 sizes.** `tasks/P1-T1-core-recurrence.REPORT.md:98`. The report’s command produced **31,224 B minified / 8,989 B gzipped** at the reviewed commit. The baseline remains **673 / 427 B**, giving a current increase of **30,551 / 8,562 B**. Label the historical row with its commit and record the current measurement in the round-2 section.

## Previous findings and brief items

### Round 2

| Finding and brief item | Status | Evidence |
|---|---|---|
| GPT important 1 · brief 1 · Tomorrow relative to the action | **Partially resolved** | `dc91f30` passes `now` through the public helper and updates the decision and domain guide. Tests pass for the March 1 reminder acted on March 2, the 23:50 reminder acted on after midnight, pinned-zone dates, and both Madrid DST transitions. The cross-midnight rollback above still violates the strict-future requirement. |
| GPT important 2 and Claude minor 1 · brief 2 · canonicalization before membership | **Named cases resolved; broader requirement open** | `a719344` maps all four requested POSIX links before validation. Each passes through schema parsing and scheduling on both runtimes. The simulated `Intl` cases for Calcutta, Kiev and `US/Eastern` pass with and without Temporal. `SystemV/EST5` and fixed offsets remain rejected. The `Canada/Eastern` probe exposes the remaining gap. |
| GPT minor · brief 3 · report consistency | **Resolved** | `8032b70` corrects both stale integration bullets. Its “Fix round 2” section identifies the three commits, describes the 14 added tests and records the matching 371-test counts. |

### Round 1

| Finding and brief item | Status | Evidence |
|---|---|---|
| Claude important 1 · item 1 · IANA primary IDs | **Named cases resolved; broader requirement open** | Table-driven tests preserve Kolkata, Kyiv, Ho Chi Minh City, Buenos Aires and Kanton and map their legacy spellings. The remaining alias case is documented above. |
| GPT important 1 · item 2 · unschedulable zones | **Resolved** | `SystemV/EST5` fails input validation with `invalid_time_zone`. Accepted pinned zones pass through due-instant and reminder calculations. |
| Claude important 2 and GPT important 4 · item 3 · overdue performance | **Resolved** | The engine caches validated zones and counts overdue daily and weekly positions using civil arithmetic. COUNT, UNTIL and skipped-position tests passed, as did the ten-year and hundred-year performance guards on both runtimes. |
| Claude minor 3 and GPT important 2 · item 4 · strict schemas | **Resolved** | Tests reject misspelled task fields, extra recurrence fields and mixed reminder shapes with stable error codes. |
| Claude minor 5 and GPT important 3 · item 5 · snoozed reminder clock time | **Resolved for the original finding** | A reminder fired at 08:30 for a 09:00 task retains 08:30 across both Madrid DST transitions. All-day tasks use the profile default. |
| Claude minor 4 · item 6 · custom editor preset | **Resolved** | Tests confirm monthly and yearly presets force `SKIP=BACKWARD` and daily and weekly presets omit it, including when a runtime caller supplies an override. |
| GPT minor 1 · item 7 · discriminator errors | **Resolved** | Direct tests of both exported reminder schemas receive `invalid_reminder_kind`. |
| Claude minor 6 · item 8 · profile response parsing | **Resolved** | The web response schema accepts a non-empty zone string. The web test renders a profile carrying a zone unknown to browser ICU. Input validation remains on the input schema. |
| GPT minor 2 · item 9 · bundle baseline and delta | **Baseline resolved; current delta stale** | I reproduced the corrected 673 / 427 B baseline. The current delta is given in the minor finding above. |
| Brief item 10 · round-1 fix report | **Resolved** | The report retains the item-to-commit mapping, test additions, per-runtime counts and before-and-after performance measurements. |

## Verification

- Reviewed `git log` and `git diff` from the last round-2 review commit, `9875fae`, through `8032b70`, against the task brief and governing documents.
- Frozen dependency installation, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r test` and `pnpm -r build` passed. Core passed **371/371** independently on Node **26.12.1** with native Temporal and Node **24.22.3** with the polyfill. Server passed **147**, with **53 skipped**. Web passed **6/6**. The shared test pod was unused.
- `nix build --no-link .#brinketask` and `nix flake check` passed. The flake check reported zero checks requiring execution. Explicit builds of the `nixos` and `nixos-login` check outputs also succeeded.
- `git diff --check origin/main...HEAD` passed. The frozen spike tree was unchanged, the core scan found no `new Date` or `Date.now` calls, and final `git status --short` was empty.

VERDICT: CHANGES_REQUESTED