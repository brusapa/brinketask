# Review round 2 of PR #9 by GPT-6.2 Astra (Codex)

## Findings

**IMPORTANT — Tomorrow snooze can schedule a job in the past.** `packages/core/src/dates.ts:117`, `:129`, `:144`. The Tomorrow branch discards the action’s `now` and derives both the date and the clock time from `reminderFireAt`. I reproduced this through `computeSnoozeFireAt` with an all-day reminder fired March 1 at 06:00 UTC and acted on March 2 at 08:00 UTC. It returned March 2 at 06:00 UTC, two hours before the action. Pass both instants to `computeSnoozeTomorrow`. Derive tomorrow’s civil **date** from the action in the effective zone, and derive the timed reminder’s **clock time** from its firing instant. Keep the profile default for all-day reminders. Add a test where a reminder fires just before midnight and the user acts just after midnight.

**IMPORTANT — Valid regional time-zone links can be rejected before canonicalization.** `packages/core/src/time-zone.ts:116`. The validator checks the raw ICU result against `supportedValuesOf('timeZone')` before mapping it to an IANA primary. On Node 26, `EST5EDT` resolves through `Intl` as `EST5EDT`, Temporal accepts it, and the installed IANA data links it to `America/New_York`. The validator returns `null`. I reproduced the same failure for `CST6CDT`, linked to `America/Chicago`. This can reject an existing profile or configuration value that round 1 accepted. Resolve these links first, check the resulting primary against a correspondingly normalized supported set, and test both aliases through scheduling on Node 24 and 26. Retain the `SystemV/EST5` rejection test.

**MINOR — The report gives conflicting integration guidance.** `tasks/P1-T1-core-recurrence.REPORT.md:55` still describes snoozing at `task.dueTime`, and line 59 still endorses storing `Europe/Kiev` and `Asia/Calcutta`. The appended fix section supersedes both statements. Update those bullets or label them explicitly as the pre-fix behavior.

## Round 1 findings and fix brief

| Brief item | Previous finding | Status and evidence |
|---|---|---|
| 1. IANA primary IDs | Claude important 1 | **Partially resolved.** `df4bbdf` fixes the named CLDR aliases, including Kolkata, Kyiv, the Argentine zones and Kanton. The table-driven tests pass on both runtimes. The broader link-to-primary requirement still has the gap above. |
| 2. Temporal-compatible zones | GPT important 1 | **Resolved for the reported failure.** `4773f7a` rejects `SystemV/EST5` with `invalid_time_zone`. Tests carry accepted pinned and profile zones through instant resolution. Temporal construction occurs inside normalization. |
| 3. Overdue performance | Claude important 2, GPT important 4 | **Resolved.** `63970db` caches normalized zones, counts daily and weekly positions with civil arithmetic, and uses the validated resolver near the cutoff. The COUNT, UNTIL, skipped-position and weekly interval tests passed. Both runtimes passed the 150 ms ten-year guard and the one-second hundred-year guard. The report records before and after timings for both. |
| 4. Strict inputs | Claude minor 3, GPT important 2 | **Resolved.** `42f7f7d` makes task-date, recurrence and reminder inputs strict. Tests reject `timezone`, `bogus` and both mixed reminder shapes with stable codes. |
| 5. Tomorrow snooze | Claude minor 5, GPT important 3 | **Original clock-time finding resolved.** `00aee5f` preserves the reminder’s 08:30 firing time for a 09:00 task and covers both Madrid DST transitions. `DECISIONS.md:126` records the decision. The separate action-date regression above remains open. |
| 6. Custom preset | Claude minor 4 | **Resolved.** `8f034f2` removes the public `skip` override. Tests cover forced `BACKWARD` for monthly and yearly presets and omission of `RSCALE` and `SKIP` for daily and weekly presets. |
| 7. Stable discriminator errors | GPT minor 1 | **Resolved.** `a10df99` assigns `invalid_reminder_kind` to both literal discriminators. Tests exercise the directly exported schemas. |
| 8. Profile response parsing | Claude minor 6 | **Resolved.** `07e5730` makes the response zone a non-empty string and keeps regional validation on input. The web test renders a profile with a zone unknown to browser ICU. Server route code was unchanged in the fix range. |
| 9. Bundle baseline and delta | GPT minor 2 | **Resolved.** I reran the report’s command. Baseline was 673 B minified and 427 B gzipped. HEAD was 30,317 B and 8,649 B. The reported increases of 29,644 B and 8,222 B are correct. |
| 10. Fix report | Brief only | **Resolved.** `55ed303` adds the item-to-commit mapping, test coverage, before and after timings, and per-runtime counts. The stale earlier bullets are identified above. |

## Verification

- Reviewed the fix commits and diff from `4510d37` through `55ed303`, and checked the branch against `origin/main`.
- Frozen dependency installation, `pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build` and `pnpm lint` passed. Core passed **357/357** independently on Node 24 and Node 26. Server passed **147**, with **53 skipped**. Web passed **6/6**. The shared test pod was unused.
- `nix build --no-link .#brinketask` passed. `nix flake check` passed and reported zero checks requiring execution.
- `git diff --check origin/main...HEAD` passed. The core scan found no `new Date` or `Date.now` calls. The spike tree was unchanged and the working tree was clean after verification.

VERDICT: CHANGES_REQUESTED