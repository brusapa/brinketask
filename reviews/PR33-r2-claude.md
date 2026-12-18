# Review round 2 of PR #33 by Claude Opus 5.5

## Scope

- **Previous round:** `80c2b1a` (docs: add PR 33 round 1 reviews).
- **Reviewed range:** `80c2b1a..0ff6afd`, five commits:
  - `38af336` migration backfill
  - `b54290e` retry match
  - `c52843f` lock order and docs
  - `d0ad634` loose read schema
  - `0ff6afd` report
- **Files touched:** 10 files.
  - Code: `0007_user_preferences_version.sql`, `tasks/service.ts`, `tasks/reminder-jobs.ts` (comment only), `core/src/me.ts`.
  - Tests: `db.integration.test.ts`, `preferences.integration.test.ts`, `schemas.test.ts`.
  - Docs: `docs/api.md`, `DATA-MODEL.md`, the P1-T9a report.

## (1) Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| Brief 1 / GPT I-1 / Claude I-1 | Legacy `at_time IS NULL` all-day reminders follow a later default change | ✅ Resolved | See below |
| Brief 2 / GPT I-2 / Claude m-4 | Idempotent reminder-create retry returns 409 after a default change | ✅ Resolved | See below |
| Brief 3 / GPT minor | `docs/api.md` promised at-most-once delivery | ✅ Resolved | See below |
| Brief 3 / Claude m-2 | `tomorrow` snoozes were misdescribed | ✅ Resolved | See below |
| Brief 3 / Claude m-3 | Lock order in `advanceOrCompleteTaskInTx` | ✅ Resolved (code fix, not just rewording) | See below |
| Brief 4 / Claude m-5 | Read schema too strict on enums | ✅ Resolved | See below |

**Brief 1: legacy `NULL` all-day reminders.**
- `0007` now ends with an `UPDATE reminders … FROM tasks JOIN lists JOIN users ON owner_id`, guarded by `days_before IS NOT NULL AND at_time IS NULL`.
- The update is not limited to reminders with a pending job.
- The existing statement now ends with a `statement-breakpoint` marker.
- New upgrade test `db.integration.test.ts` ("upgrades from 0006 to 0007…"):
  - It stages migrations 0000–0006 with a truncated journal, seeds legacy `NULL` rows (one with a job, one without), an explicit 07:30 row and an offset row, then upgrades.
  - It asserts that the `NULL` rows are backfilled to `06:00:00`, the explicit row is kept and the offset row stays `NULL`.
  - After changing the default to 09:00 and then the zone to New York, the legacy job moves to `10:00Z` (06:00 EDT), not `13:00Z`.
  - This is exactly the round-1 reproduction scenario.

**Brief 2: idempotent retry.**
- `matchesReminderCreate` no longer takes the current default.
- For all-day reminders it first checks `offsetMinutes === null` and an equal `daysBefore`.
- If the input `atTime` is `null` (omitted; the schema parses the omitted field as `null`, and the `null` check runs before any normalization, so there is no `undefined` path), it returns true. An explicit time is compared exactly with the stored value.
- Both call sites were updated: the in-transaction lookup and the `reminders_pkey` 23505 handler.
- The 23505 path no longer takes `users FOR SHARE` because the value is no longer needed.
- The new integration test covers these cases:
  - omitted retry after 06:00→09:00 returns 200 with an identical body;
  - explicit `null` returns 200;
  - explicit 09:00 returns 409 `id_conflict`;
  - explicit 06:00 returns 200;
  - a different `daysBefore` returns 409;
  - a legacy `NULL` row returns 200 when omitted and 409 when explicit.

**Brief 3: delivery wording.**
- The `PATCH /me` row in `docs/api.md` now says that a concurrent profile update "cannot create a second delivery row or reset the claimed job".
- It also says that scheduler delivery remains at-least-once across crashes, with 2-minute lease recovery that may re-send.

**Brief 3: `tomorrow` snoozes.**
- `docs/api.md`, `DATA-MODEL.md` and the JSDoc in `reminder-jobs.ts` now say that `10m`/`1h` snoozes keep their relative offset and `tomorrow` snoozes are frozen instants.
- The round-trip integration test adds a `tomorrow`-snoozed floating task and asserts that its pending child job stays at `2026-06-02T07:00:00Z` after the switch to New York.

**Brief 3: lock order.**
- `readUserSettingsForShare` now runs first in `advanceOrCompleteTaskInTx` (`service.ts:1751`), before the parent and task locks.
- In the action-token caller (`push/action-tokens.ts:117-123`) `users FOR SHARE` is already held before the task and job locks, so the repeated `FOR SHARE` is a no-op and introduces no inversion.
- A new deterministic test runs `completeTask` while `PATCH /me` holds the user lock. It waits for the blocked state via `pg_blocking_pids`, then proves the task is not locked with `FOR UPDATE NOWAIT`. After release, both transactions commit and the advanced job uses the new zone (`13:00Z`).

**Brief 4: read schema.**
- `meResponseSchema` now uses `dateFormat: string.min(1)`, `theme: string.min(1)` and `weekStart: int | string.min(1)`.
- `meInputSchema` is still strict.
- `schemas.test.ts` adds acceptance of unknown read values, rejection of empty or non-integer values, and strict write rejections (`'auto'`, `'dd.MM.yyyy'`, `'high-contrast'`).
- Only `apps/web/src/api.ts` consumes the schema, and no web code narrows on these fields yet.

## (2) Review of new changes

### BLOCKING
None.

### IMPORTANT
None.

### MINOR

1. **`weekStart` on read accepts arbitrary strings** (`packages/core/src/me.ts:65`).
   - `z.union([z.number().int(), z.string().min(1)])` makes `Me['weekStart']` the type `number | string`.
   - `weekStart` is documented as an ISO integer (1..7), and any plausible future value is still an integer.
   - The string branch adds no forward compatibility, but it forces every future consumer (the upcoming settings UI) to narrow a string case that cannot occur.
   - **Fix (optional):** use `weekStart: z.number().int()` on read and drop the string case from the test. It is fine to defer this to the web-preferences task.

### Notes (no action required)

- **Owner used for the backfill.** It derives the default from the list owner, as the arbitration decided. For shared lists this can differ from the snapshot used for new reminders, which takes the acting user's default. That is irrelevant while the app is single-user, and it matches the brief.
- **Polling in the lock-order test.** It waits on a condition (`pg_blocking_pids`) in 10 ms steps, the same pattern as the existing concurrency tests. It is not a sleep used for ordering.
- **Wait on the `users` lock.** `advanceOrCompleteTaskInTx` now takes `users FOR SHARE` before the membership and not-found checks. A complete/skip call on a task that is missing or foreign therefore waits briefly behind a concurrent `PATCH /me`. It reads only the caller's own row, so nothing is disclosed.

## What I verified

- **Read the diffs:** the full `git diff 80c2b1a..HEAD` for the code, the tests, the docs and the "Fix round 1" section of the report.
- **Brief and prior findings:** cross-checked against both round-1 reviews and the arbitration brief.
- **Call sites:**
  - Confirmed `createAllDayReminderInputSchema` reuses `allDayReminderInputSchema.shape.atTime`, which is what makes omitted `atTime` arrive as `null` in the retry check.
  - Traced every caller of `advanceOrCompleteTaskInTx` (`completeTask`, `skipTask`, `executeNotificationAction`) and its lock sequence.
  - Checked the remaining `readUserSettingsForShare` use on the in-transaction retry path, where it is still needed for creation.
- **Migration:** the backfill SQL respects `reminders_time_trigger_xor_check` (only rows with `days_before` set get a time); a `statement-breakpoint` separates the statements; the migration count stays 8.
- **Hygiene:** `git diff --check 80c2b1a..HEAD` is clean, and a grep of the added lines found no absolute paths, `file://` links, internal IPs or emails. The commits follow Conventional Commits, one per brief item.
- **Not run, per the verification policy:** the full suite, `nix flake check`, smoke and e2e. `.review-evidence.md` records `nix build .#checks.x86_64-linux.quality` passing and a clean `drizzle-kit check` on head `0ff6afd`. That run covers the new integration and unit tests, so I did not rerun them on their own.

VERDICT: APPROVE
