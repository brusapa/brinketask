# Review of PR #9 by GPT-6 Codex

The recurrence port preserves the frozen spike’s tested behavior for Madrid DST gaps and overlaps, day-31 clamping and omission, COUNT consumption, inclusive UNTIL, stored-rule leniency, and completion-based plain intervals. The weekly task with two reminders passes on both runtimes. Changes are needed at the API boundary, where accepted inputs can produce an unschedulable zone or silently change when a reminder fires.

## BLOCKING

None.

## IMPORTANT

- **An accepted time zone can fail during scheduling.** `packages/core/src/time-zone.ts:61` returns any identifier that survives the `Intl.DateTimeFormat` checks. On Node 26, `taskDateInputSchema` accepted `SystemV/EST5` as a pinned zone, then `computePinnedDueAt` threw a native `RangeError` for that same value. This can also admit an unusable profile zone for floating tasks. After resolving links and UTC aliases, require the result to belong to the runtime’s supported primary zone set. Add a test that carries the parsed zone through to instant resolution on both runtimes.
- **The API schemas silently discard conflicting or misspelled scheduling fields.** At `packages/core/src/schemas.ts:62`, a datetime payload with `timezone: 'US/Eastern'` parsed successfully with `timeZone: null`, turning a pinned task into a floating one. At `packages/core/src/schemas.ts:142`, `{ kind: 'offset', offsetMinutes: 0, daysBefore: 2 }` parsed as an at-time reminder despite the data model’s mutually exclusive fields. Use strict objects for the task-date, recurrence and reminder inputs, emit a stable error code for unknown keys, and test both examples.
- **Tomorrow snooze loses the firing time of an offset reminder.** `packages/core/src/dates.ts:112` always schedules timed tasks at `task.dueTime`. For a 10:00 task whose notification fires at 09:00, choosing Tomorrow on that notification schedules 10:00 the following day. SPEC-MVP §5.5 describes snoozing that reminder occurrence at the same wall-clock time. Pass the reminder job’s firing instant into the helper, derive its wall-clock time in the effective zone, and resolve it on tomorrow’s civil date. Keep the profile default for all-day reminders. Cover a nonzero offset across DST.
- **Advancing a long-overdue timed task blocks the server event loop.** `packages/core/src/recurrence.ts:276` resolves every missed civil date to an instant, and each resolution constructs a new `Intl.DateTimeFormat` for the same zone. A valid unbounded daily Madrid task advanced from January 1926 to January 2026 took **3.9 seconds** synchronously on Node 26. Resolve the zone once and count candidates before the completion date using civil arithmetic, reserving instant comparisons for dates near the cutoff. Preserve COUNT and `skippedOverdueCount` in a regression test.

## MINOR

- **Exported reminder schemas leak English Zod messages.** At `packages/core/src/schemas.ts:144` and `packages/core/src/schemas.ts:157`, the literal discriminators lack an error override. Calling `offsetReminderInputSchema.safeParse` directly with `kind: 'allday'` produced `Invalid input: expected "offset"`. Set `invalid_reminder_kind` on both literals and test the directly exported schemas.
- **The bundle report overstates the baseline.** At `tasks/P1-T1-core-recurrence.REPORT.md:76`, the baseline is listed as 1,499 B minified and 845 B gzipped. Bundling the public core source entry from `origin/main` and HEAD with Rolldown 1.4.0, ESM minification, external Zod and Node 24 `gzipSync` gave **673 / 427 B** and **26,662 / 7,572 B** respectively. The measured increase is **25,989 B minified and 7,145 B gzipped**. Update the baseline and delta and include the exact measurement command.

## What I verified

- Inspected `git diff origin/main...HEAD`, the task brief, report, domain documentation and binding decision/specification files. Compared the production engine and tests with `spikes/recurrence`. The spike tree is unchanged.
- `nix develop -c pnpm install --frozen-lockfile` passed. In that shell, `pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build` and `pnpm lint` all passed, including ESLint and Prettier. Core had 298 passes, server had 147 passes and 53 skips, and web had 5 passes.
- Ran the core Vitest suite directly on native Node **26.12.1** and through `nix shell nixpkgs#nodejs_24` on Node **24.22.3**. Both passed **298/298**. Coverage includes floating-zone changes, completion in the profile zone, civil-day reminders across DST, IANA links, UTC aliases and fixed-offset rejection.
- `nix build --no-link .#brinketask` and `nix flake check` passed. The flake check reported zero checks requiring execution, so I also explicitly built the `nixos` and `nixos-login` check outputs successfully. Those results were cached. The server build emitted the separate 178.66 kB polyfill chunk, and the web build reproduced 431.38 kB minified and 132.78 kB gzipped.
- `git diff --check origin/main...HEAD` passed. Static checks found no `new Date`, `Date.now` or `Temporal.Now` calls in core, and no matches in the added-line scan for private keys, common access-key patterns, IP addresses or home paths. The working tree remained clean.

VERDICT: CHANGES_REQUESTED