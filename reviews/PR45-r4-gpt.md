# Review round 4 of PR #45 by GPT-6

The microsecond precision bug is resolved. Reopen compares the two stored timestamps inside PostgreSQL, and the regression test checks the marker’s `reverts_id`, removal from Completed, and successful re-completion on the same occurrence. I found one minor reporting omission and no blocking or important findings.

## New finding

**MINOR — The coverage table did not receive the requested update.** `tasks/P1-T19a-reopen-duplicate-backend.REPORT.md:130` is unchanged from round 3. The new tests and counts appear in the report body, but the table still points only to the integration test file. Add the microsecond reopen and undo-boundary case to the reopen and undo rows, and the deleted-source `23505` recovery case to the duplicate row. This is a traceability gap. Both cases have executable assertions.

## Round 3 findings and fix brief

| Finding or brief item | Status and evidence |
|---|---|
| GPT IMPORTANT / item 1 — direct completion missed at microsecond precision | **Resolved.** `apps/server/src/tasks/service.ts:1764` joins the already-locked task and compares `task_completions.completed_at` with `tasks.completed_at`. The `.123456` fixture at `apps/server/src/tasks/reopen-duplicate.integration.test.ts:344` verifies the original completion ID before reopen, the marker’s target, an empty Completed view after reopen, and only the fresh ID after re-completion. |
| Item 1 — audit undo, occurrence guard, shared predicate, and views | **Resolved.** Undo reads all six fractional digits into a `Temporal.Instant` at `apps/server/src/tasks/service.ts:3189`. The test rejects undo at 60 seconds plus one microsecond and accepts it at exactly 60 seconds. The occurrence guard uses occurrence fields and reversal identity. The shared predicate uses `reverts_id`, and the Completed fallback compares timestamps in SQL at `apps/server/src/tasks/views.ts:603`. |
| GPT MINOR / item 2 — stale history contract | **Resolved.** `tasks/P1-T19a-reopen-duplicate-backend.md:19` now requires a `reopened` row referencing the superseded completion and explains why a cascade-completed subtask has no marker. This matches `DECISIONS.md:134`. |
| Claude m-1 / item 3 — outdated DTO kind union | **Resolved.** `apps/server/src/tasks/service.ts:169` uses `CompletionDto['kind']`. |
| Claude m-2 / item 4 — misleading recovery comment and missing deleted-source case | **Resolved.** The test at `apps/server/src/tasks/reopen-duplicate.integration.test.ts:2131` forces the primary-key collision, deletes the source after rollback but before recovery, asserts the hook ran, and expects `404 not_found`. Separate assertions cover recovery with an active source and a retry that starts after deletion. |
| Claude m-3 / item 5 — lookup assumption undocumented | **Resolved.** `apps/server/src/tasks/service.ts:1751` states the one-completion-row-per-task-per-transaction assumption beside the lookup. |
| Report, verification, and commit scope | **Partially resolved.** The report updates the counts and records a negative control that fails on the missing marker when the old comparison is restored. The supplied evidence records a passing Nix quality check at `aa6ecf1`. The three commits separate implementation, tests, and documentation. The coverage-table edit remains outstanding as described above. |

## Earlier findings

These statuses carry forward the round 3 evidence. The review of new changes was limited to `266051b..aa6ecf1`.

| Finding | Status and evidence |
|---|---|
| R1 B1 — genuine recurring history disappeared | **Resolved.** The existing early-completion and backdated-due-date cases retain genuine history and enforce the duplicate-occurrence guard. |
| R1 B2 — dated subtask remained in Completed after reopen | **Resolved.** The dated-child case checks that the original ID disappears and only the fresh completion appears after re-completion. |
| R1 I1 — occurrence invariant weakened | **Resolved.** `DECISIONS.md:134` records the durable-marker rule. The occurrence guard counts only current completions and skips. |
| R1 I2 / R2 I4 — incomplete specification coverage | **Resolved.** The report maps the referenced specification and prototype requirements and identifies the UI and Playwright work assigned to T19b. The round 4 omission concerns only the new regression cases. |
| R1 M1 / R2 M1 — duplicate ordering and existing sort-key ties | **Resolved.** The obsolete advisory lock was removed. The documented tied-group placement has a regression test that checks the copy precedes the next strictly greater key. |
| R1 M2 — stale duplicate reminders | **Resolved.** Duplicate applies the strictly-future cutoff, with integration coverage for the copied reminder jobs. |
| R1 M3 — completed source subtasks | **Resolved.** The API specifies that non-deleted children copy as open. The deep-copy test includes a completed child and verifies its copied checklist is unchecked. |
| R1 M4 — weak isolation probe | **Resolved.** The isolation test uses the actual version and verifies the owner’s task status, version, and completion count after the foreign request. |
| R2 B1 / N1 — recurrence edits blocked re-completion | **Resolved.** Tests cover extending or clearing recurrence after reopen and adding recurrence to a reopened one-off. Each can complete again. |
| R2 N2 — recurrence edits falsely implied reopen | **Resolved.** Repeat-mode changes and rule round-trips preserve genuine history and still reject a second completion on the same occurrence. |
| R2 B2 — superseded history reappeared | **Resolved.** The view filters by reversal identity. Existing cases check completion IDs after recurrence edits and after a recurring parent advances past a reopened child. |
| R2 I1 — reopen overwrote a restarted series counter | **Resolved.** Reopen checks the rule, repeat mode, and count before restoring the snapshot count. The rule-edit test verifies the restarted series receives its full `COUNT`. |
| R2 I2 — concurrent title-and-tag edit produced a partial duplicate | **Resolved.** Duplicate re-reads active attachments after locking and retries if a required tag lock is missing. The deterministic interleaving test covers both root and child copies. |
| R2 I3 — client-ID resolution preceded source authorization | **Resolved.** Both lookup paths authorize the source. Round 4 adds direct evidence that a source deleted between the failed insert and recovery returns `404`. |
| Earlier brief — migration, marker contents, append-only history, and shared predicate | **Resolved.** Migration `0009` requires a reversal reference, the unique index permits one reversal per completion, and the upgrade test and NixOS count cover the migration. The round 4 precision fix closes the remaining direct-completion case. Reopen, undo, the occurrence guard, and Completed use the same current-completion predicate. |

## Verification

- Reviewed all four changed files across the three commits after `266051b`, the last round 3 review commit.
- Checked the report’s file counts against the checkout: 16 core, 15 web, and 31 server test files, with 19 cases declared in the reopen/duplicate integration file.
- Both the round-range and working-tree `git diff --check` passed. No tracked files changed during review.
- Runtime verification comes from the supplied head-specific quality evidence. I did not rerun the full suite, pod, smoke, E2E, or flake checks.

VERDICT: APPROVE