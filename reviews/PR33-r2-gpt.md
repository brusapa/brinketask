# Review round 2 of PR #33 by GPT-6

## Round 1 findings and fix brief

| Fix brief item | Status | Evidence |
| --- | --- | --- |
| 1. Legacy all-day reminders · GPT I-1, Claude I-1 | Resolved | `apps/server/drizzle/0007_user_preferences_version.sql:5` backfills implicit times from the list owner without joining reminder jobs. The upgrade test in `apps/server/src/db/db.integration.test.ts:223` covers reminders with and without a job, preserves explicit and offset reminders, and verifies that changing the default to `09:00` and then changing zone keeps the legacy job at `06:00` local. |
| 2. Idempotent reminder creation · GPT I-2, Claude m-4 | Resolved | Both retry paths call `matchesReminderCreate` at `apps/server/src/tasks/service.ts:3106` and `:3179`. An omitted time matches the stored time under the arbitrated contract. An explicit time must match after normalization. The integration test at `apps/server/src/tasks/preferences.integration.test.ts:1419` checks the original response on retry and `409 id_conflict` for a different explicit time or day offset. |
| 3. Delivery guarantee · GPT minor | Resolved | `docs/api.md:25` and the task report distinguish the unique delivery row from a provider send. A concurrent profile update cannot create a second row. Lease recovery can resend after provider acceptance and before database commit. |
| 3. Tomorrow snooze · Claude m-2 | Resolved | `DATA-MODEL.md:151` and `docs/api.md:25` describe the instant fixed at snooze time. The integration assertion at `apps/server/src/tasks/preferences.integration.test.ts:524` checks that the same pending child keeps its original UTC fire time after the zone change. |
| 3. Completion lock order · Claude m-3 | Resolved | `apps/server/src/tasks/service.ts:1751` reads settings under the user lock before acquiring either task lock. The integration test at `apps/server/src/tasks/preferences.integration.test.ts:1519` probes the target task with `FOR UPDATE NOWAIT` while completion waits on the profile update, then checks that the next occurrence uses the committed zone. |
| 4. Forward-compatible preference reads · Claude m-5 | Resolved | `packages/core/src/me.ts:65` accepts future nonempty strings for `weekStart`, `dateFormat`, and `theme`, while retaining integer `weekStart` support. `packages/core/src/schemas.test.ts:100` exercises future values on read, with corresponding rejection assertions for writes. |

## New finding

**MINOR** — `apps/server/src/tasks/preferences.integration.test.ts:1567`. If the profile update rejects before `afterUserLocked` runs, `userLocked` never settles and the test times out instead of reporting the database error. If the `NOWAIT` probe fails, cleanup also closes connections before awaiting the two operations. Race the lock signal against early settlement of the update, retain both operation promises for cleanup, and release the gate and await their settlement before closing connections.

## Verification

Reviewed `80c2b1a..0ff6afd`, starting at the round 1 reviews commit. The four fix items have separate commits, migration `0007` was edited in place, the migration count remains eight, and the task report includes the requested fix-round section. `git diff --check 80c2b1a..HEAD` passed. The repository evidence records passing Nix quality and Drizzle checks at `0ff6afd`. I made no tracked changes and did not rerun the broad checks.

VERDICT: APPROVE