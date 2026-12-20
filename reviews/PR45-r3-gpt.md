# Review round 3 of PR #45 by GPT-6

## New findings

**IMPORTANT — Reopen can succeed without superseding a direct completion.** `apps/server/src/tasks/service.ts:1764` compares the completion’s PostgreSQL timestamp with `task.completedAt`, which Drizzle reads as a JavaScript `Date`. A valid stored timestamp ending in `.123456` comes back as `.123`. If the task and its direct completion both carry the original timestamp, the lookup misses. Reopen then returns success without inserting a marker. The old completion remains in Completed, and completing the reopened task on the same occurrence returns `409 already_completed`.

Compare `task_completions.completed_at` with the locked task’s `completed_at` inside PostgreSQL, preserving its full precision. Add an integration case that gives both rows the same microsecond timestamp and asserts the marker’s `reverts_id`, removal from Completed, and successful re-completion. The project already exercises stored timestamps at this precision in `apps/server/src/tasks/views.integration.test.ts:625`.

**MINOR — The task brief still specifies the superseded history contract.** `tasks/P1-T19a-reopen-duplicate-backend.md:19` says reopen “appends nothing” to history. Replace that clause with the accepted marker rule and its exception for cascade-completed subtasks. `DECISIONS.md:134` and `docs/api.md:108` already describe the intended behavior.

## Previous findings and fix-brief items

Test line references below are in `apps/server/src/tasks/reopen-duplicate.integration.test.ts` unless another file is named.

| Previous finding or brief item | Status and evidence |
|---|---|
| Round 1 B1 — genuine recurring history disappeared | **Resolved for both reported cases.** The view filters by reversal identity. The test at line 1016 checks early `repeatFrom=completion` and a backdated due-date edit, including the duplicate-occurrence rejection. |
| Round 1 B2 — dated subtask remained visible after reopen | **Resolved for the reported case.** Line 1095 checks the original completion disappears and only the fresh completion ID appears after re-completion. |
| Round 1 I1 — occurrence invariant relaxed without a decision | **Resolved.** `DECISIONS.md:134` records the design. The guard at `service.ts:2288` checks the occurrence against current completion and skip rows. |
| Round 1 I2 and round 2 I4 — incomplete spec coverage | **Resolved.** The report’s coverage table now includes dated subtasks in smart views, recurrence restarts, snooze, late delivery, and separate entries for prototype items 4–6. It explicitly assigns the outstanding Playwright flows to T19b. |
| Round 1 M1 and round 2 M1 — duplicate ordering | **Resolved.** The obsolete advisory lock is gone. The API and brief document placement after an existing tied group. Line 2042 checks the copy lands before the next strictly greater key. |
| Round 1 M2 — stale duplicate reminders | **Resolved.** Duplicate uses the strict future cutoff. Line 1793 checks reminder jobs on the copy. |
| Round 1 M3 — completed source subtasks | **Resolved.** The API specifies that all non-deleted subtasks are copied as open. Line 1793 covers a completed child and its unchecked copied checklist. |
| Round 1 M4 — weak reopen isolation probe | **Resolved.** `apps/server/src/isolation.integration.test.ts` sends the actual version and checks the owner’s task status, version, and completion count after the foreign request. |
| Round 2 B1, N1 and N2 — recurrence edits blocked completion or falsely implied reopen | **Resolved for the reported flows.** Line 573 exercises extending and clearing the rule after reopen, adding recurrence to a reopened one-off, and changing the rule without reopening. The guard and view both use `isCurrentCompletionSql`. |
| Round 2 B2 — superseded history reappeared | **Resolved for the reported flows.** Lines 573 and 817 check completion IDs after recurrence edits and after advancing a recurring parent without re-completing its reopened child. Earlier genuine occurrences remain visible. |
| Round 2 I1 — reopen overwrote a restarted series counter | **Resolved.** Reopen checks the rule, repeat mode, and counter before restoring the snapshot count. Line 894 edits the rule while completed and checks the restarted series receives its full `COUNT`. |
| Round 2 I2 — concurrent title-and-tag edit produced a partial copy | **Resolved.** Duplicate re-reads active owner-scoped attachments after locking the source tree and retries before writing if a lock is missing. Line 1900 forces the interleaving and checks both root and child copies. |
| Round 2 I3 — client-ID resolution preceded source authorization | **Resolved.** Both lookup paths call `resolveExistingDuplicate`, which checks active source write access in the same repeatable-read snapshot. Line 1963 covers a foreign source with an occupied ID, deletion before retry, and unique-violation recovery. |
| Fix brief — migration, marker fields, and append-only history | **Partially resolved.** Migration `0009` permits `reopened` and requires its reversal reference. The insert copies the occurrence, records caller and reopen time, and stores the pre-reopen version. The NixOS assertion expects ten migrations. The timestamp finding above leaves a direct-completion case without the required marker. |
| Fix brief — shared predicate, undo, re-completion, and documentation | **Resolved when the marker is written.** Reopen, undo, the occurrence guard, and Completed use the shared predicate. Lines 203 and 344 cover marker contents, `409 cannot_undo`, fresh completion IDs, and retained history. `DATA-MODEL.md` and `docs/api.md` describe those semantics. |

## Verification

- Reviewed the five implementation, test, migration, and documentation commits in `bbc7a3a..14ec147`, using the last round-two review commit as the boundary.
- Confirmed the timestamp precision loss with a targeted Node probe. Traced the missing-marker consequence through the lookup, insert condition, view, and guard. This was a conversion probe and code trace, not an end-to-end reproduction.
- Checked that the generated migration snapshot links to `0008` and changes only `task_completions`. Both the round diff and working-tree `git diff --check` passed. No tracked files changed.
- The supplied evidence records a passing Nix quality check with 597 core, 271 web, and 437 server tests including database integration. The implementation report records a passing full flake check. I did not rerun those checks, smoke, or E2E.

VERDICT: CHANGES_REQUESTED