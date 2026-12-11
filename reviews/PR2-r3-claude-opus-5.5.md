# Review round 3 of PR #2 by Claude Opus 5.5

## Summary

Fix round 2 implements all seven brief items, and it resolves every finding from both round-2 reviews.

- **Tests:** 202/202 pass on Node 26.12.1 (native Temporal) and on stock Node 24.22.3 (guarded polyfill).
- **Typecheck:** clean.
- **Eval:** reproduces the recorded matrix under `TZ=UTC` and `TZ=Europe/Madrid`. It also labels the Temporal source correctly when the polyfill is preloaded on Node 24.

I found no regressions. Two new minor points remain; neither blocks the spike.

## Status of previous findings and brief items

| Item | Status | Evidence |
|---|---|---|
| **Brief 1 / GPT-1 / Claude-M2**: exhaustion ends the series on complete/skip; INTERVAL × FREQ capped at the horizon; `assertHasOccurrence`; VERDICT "maps to 400" text | **Resolved** | See the breakdown below this table. |
| **Brief 2 / GPT-2**: unconditional `RSCALE=GREGORIAN;SKIP=BACKWARD` on monthly and yearly presets | **Resolved** | `rrule.ts:590-690`. `{preset:'monthly'}` gives `RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY`. Through `nextOccurrence`, Jan 31 2026 → `2026-02-28` and Feb 29 2028 yearly → `2029-02-28`. Tests are at `recurrence.test.ts:241,248`. The weekday presets also emit the parts. This is harmless: `5MO` from 2026-03-30 still skips Apr/May and gives `2026-06-29`, so SKIP is not applied to BYDAY. |
| **Brief 3 / Claude-M1**: timed "N days before" built from civil parts | **Resolved** | `recurrence.ts:569-575`. Probe: due 2026-03-29 02:30 `Europe/Madrid` with 1440 min gives `2026-03-28T01:30:00Z`, as SPEC §5.5 requires. Offset 0 still gives `01:30Z`, the shifted gap time. The test is at `recurrence.test.ts:1447`. The DECISIONS wording has been updated. |
| **Brief 4 / Claude-M3**: canonical `timeZoneId`; reject `Etc/GMT±N` | **Resolved** (see M1 about scope) | `recurrence.ts:204,219-265`. `utc` → `UTC` and `europe/madrid` → `Europe/Madrid`. `Etc/GMT+5`, `etc/gmt-2`, `GMT+0` and `GMT-0` are rejected. A pinned task's `timeZone` comes back canonicalized from `nextOccurrence` (`america/new_york` → `America/New_York`). Tests are at `recurrence.test.ts:1113-1152`. |
| **Brief 5 / Claude-M4 / GPT-3**: completion-mode allowlist and documentation of `constrain` arithmetic | **Resolved** | See the breakdown below this table. |
| **Brief 6 / GPT-4**: native / polyfill / pre-existing label | **Resolved** (see M2 for a corner case) | See the breakdown below this table. |
| **Brief 7 / GPT-5**: narrow the interoperability claim; document `.ics` `UNTIL` translation | **Resolved** | `VERDICT.md:101` now limits the claim to RFC 7529 missing month-day handling. It cites RFC 5545 §3.3.10 and describes how to translate the inclusive civil `UNTIL` for a timed `DTSTART` (UTC end-of-day, or floating `T235959`). |
| Brief: DECISIONS "Recurrence engine (P0-S1 review)" section and REPORT "Fix round 2" table | **Resolved** | DECISIONS has updated bullets for clamping, completion mode and reminders. It adds new bullets for horizon/exhaustion and regional zones. The REPORT table maps each item to its change and named tests, and records the command results. Neither file contains absolute paths, hostnames or `file://` links. |

**Brief 1 breakdown:**
- **Parse-time cap:** `MAX_RRULE_INTERVAL_BY_FREQ` (`rrule.ts:634-639`) limits YEARLY to 200. `buildEditorRRule` uses the same cap.
- **Brief's original regression rules no longer parse:** `FREQ=YEARLY;INTERVAL=400;BYMONTH=2;BYDAY=5MO;COUNT=2` and `FREQ=YEARLY;INTERVAL=300;COUNT=5` now raise `RRuleParseError`. That is acceptable, because the cap the brief asked for makes those rules unparseable.
- **Substitute regressions:**
  - In-bounds `INTERVAL=200;…;BYDAY=5MO;COUNT=2` gives `ended/count` with `occurrenceCount 1`.
  - `INTERVAL=4;BYMONTH=2;BYDAY=5SU` from 2027 gives `ended/exhausted` on completion, and `ended/count` with COUNT.
  - Both are tested at `recurrence.test.ts:599-760`.
- **Catch scope:** `nextOccurrence` catches only `RecurrenceExhaustedError` (`recurrence.ts:515-528`). The trailing throw is replaced by `ended/exhausted`.
- **`assertHasOccurrence` (`rrule.ts:1018-1036`):**
  - Rejects `…BYDAY=5SU` from 2027.
  - Accepts the same rule from 2028.
  - Also rejects `UNTIL` before the anchor and `BYMONTH=2;BYMONTHDAY=30` without SKIP.
- **VERDICT:** `VERDICT.md:234` now restricts the HTTP 400 mapping to create/update.

**Brief 5 breakdown:**
- `presentParts` is recorded by the parser (`rrule.ts:417`). The allowlist is in `recurrence.ts:206-211,276-306`.
- Rejected with typed errors: `WKST=SU`, `WKST=MO`, and `RSCALE=GREGORIAN;SKIP=OMIT`.
- Accepted: `FREQ=MONTHLY;INTERVAL=2;COUNT=3` and `FREQ=DAILY;UNTIL=…`.
- Completion from Jan 31 monthly gives `2026-02-28`.
- `constrain` is documented in DECISIONS, at `VERDICT.md:84,238`, and in a code comment.

**Brief 6 breakdown:**
- Detection is in `ensure-temporal.ts:35-101`.
- Labels I observed:
  - Node 26: `Temporal=native`.
  - Stock Node 24: `Temporal=polyfill`.
  - Node 24 with `--import=temporal-polyfill/global`: `Temporal=polyfill`. Round 2 printed `native` here.
  - Node 26 with that preload: `native`. This is correct, because the global shim doesn't override native Temporal.
- The unit test is at `recurrence.test.ts:1743`.

## BLOCKING

None.

## IMPORTANT

None.

## MINOR

### M1. "Canonical" zone id only normalizes case; it does not resolve links
- **Where:**
  - `spikes/recurrence/src/recurrence.ts:242,264`
  - `DECISIONS.md` ("Regional IANA time zones (canonicalized)")
  - `spikes/recurrence/VERDICT.md:235`
- **What happens:** Temporal's `timeZoneId` keeps the caller's link name and only normalizes its case:
  - `US/Eastern` → `US/Eastern`, while `Intl.DateTimeFormat` resolves it to `America/New_York`.
  - `Europe/Kiev` and `Asia/Calcutta` come back unchanged.
  - The UTC aliases `GMT`, `Etc/UTC`, `Etc/GMT0`, `UCT` and `Universal` are all accepted, and each is returned under its own name rather than as `UTC`.
- **Consequence:** `users.time_zone` / `tasks.time_zone` can still store several spellings of the same zone. This is only a storage-deduplication concern; the recurrence results are correct.
- **Fix:** Either reword the docs to say "case-normalized `timeZoneId`, not link-resolved", or resolve to the primary id in `packages/core` and add tests for the three link examples. For the second option, use `Temporal.TimeZone`-equivalent primary-id resolution, or `Intl.DateTimeFormat(…).resolvedOptions().timeZone`, and map the UTC aliases to `UTC`.

### M2. `classifyExistingTemporal` reports bound-function wrappers as `native`
- **Where:** `spikes/recurrence/src/ensure-temporal.ts:35-46,61-68`.
- **Reproduced:** I passed a hand-built object whose `PlainDate`, `PlainDate.from`, `ZonedDateTime` and `Instant` are `.bind()` wrappers around `temporal-polyfill` classes. The result was `native`, because V8 prints bound functions as `function () { [native code] }`.
- **Impact:** None of the known polyfills hit this, so the current labels are correct. The point is that the "native only when…" guarantee in `VERDICT.md:53` is a heuristic.
- **Fix:** Two options:
  - Also require `Function.prototype.toString.call(Temporal.PlainDate.prototype.add)` to match native code, and that `Temporal.PlainDate.name === 'PlainDate'`. Bound functions are named `bound …`.
  - Or soften the VERDICT sentence to "heuristically".

### Nit
`ParsedRRule.presentParts` is optional (`rrule.ts:653`). A hand-built `ParsedRRule` without it falls back to value checks, so `WKST=MO` would pass completion validation. Every production path parses from a string, so this does not occur in practice. Consider making the field required once the engine moves into `packages/core`.

## What I verified

| Command / check | Result |
|---|---|
| `git log 180bdf7..HEAD`, `git diff --stat` | 4 commits, 10 files. I reviewed every source, test, VERDICT, REPORT and DECISIONS change against both round-2 reviews and the fix brief. |
| `pnpm install --frozen-lockfile` (pnpm 12.15.0) | OK |
| `pnpm typecheck`, Node 26.12.1 | exit 0 |
| `pnpm test`, Node 26.12.1 (native) | **202/202 passed** (2 files) |
| `pnpm test`, Node 24.22.3 (`typeof Temporal === 'undefined'`) | **202/202 passed** |
| `TZ=UTC pnpm eval` and `TZ=Europe/Madrid pnpm eval`, Node 26 | Exit 0, `Temporal=native`, `identical = true`. The PASS/FAIL/NOT COMPARABLE matrix matches VERDICT and REPORT; the only differences between the two zones are the floating-UTC columns. |
| `node src/eval-candidates.ts`, Node 24, stock and with `--import=temporal-polyfill/global` | Both print `Temporal=polyfill`, `identical = true` |
| `node --import=temporal-polyfill/global src/eval-candidates.ts`, Node 26 | `Temporal=native` (correct) |
| Scratch probes of the public API, kept outside the repo | Every case quoted in the status table and in M1/M2. Also checked: a daily all-day task 26 years overdue still yields the next day (9841 skipped), with no false `exhausted`. `MONTHLY;INTERVAL=999` in completion mode stays within the horizon. |
| `git diff --check origin/main...HEAD` | clean |
| Added lines grepped for absolute paths, `file://`, emails and IPs | none |
| Working tree after review | clean, no tracked files modified |

No Node segfaults occurred.

VERDICT: APPROVE
