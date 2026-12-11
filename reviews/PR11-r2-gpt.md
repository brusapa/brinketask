# Review round 2 of PR #11 by GPT-6 Codex

All 655 workspace tests passed against an isolated PostgreSQL instance. Additional API tests reproduced two cases the suite misses. A date edit can reset a finite series without changing its recurrence rule, and duplicate inline UUIDs that differ only in letter case return the wrong HTTP status.

## IMPORTANT

1. **Moving the due date before the series start resets COUNT.** At `apps/server/src/tasks/service.ts:1018` and `apps/server/src/tasks/service.ts:1034`, PATCH resets `seriesStart` and `occurrenceCount` when the new due date precedes the original start. I created a `COUNT=3` daily series starting June 1, completed it once, then patched its due date to May 30 with the same rule and `repeatFrom`. The counter went from 1 to 0. Brief item 5 reserves a restart for a change to the canonical rule or `repeatFrom`. Preserve the anchor and consumed count on a date-only edit. Add regression cases for both omitting and re-sending the unchanged recurrence fields.

2. **Duplicate inline UUIDs can return `404` instead of `400`.** At `packages/core/src/task-schemas.ts:205` and `packages/core/src/task-schemas.ts:222`, duplicate detection compares UUID strings case-sensitively. PostgreSQL treats the uppercase and lowercase spellings as the same UUID. I submitted both spellings of a fresh ID in one checklist and repeated the test with reminders. Both requests returned `404` even though no foreign row existed. Normalize validated UUIDs to lowercase before duplicate detection and fingerprinting. Test both collections for their documented `400` duplicate-ID codes.

## MINOR

- **Completion reads parent metadata before checking membership.** `apps/server/src/tasks/service.ts:1377` selects `parentId` by task ID alone. The subsequent scoped locks still produce the expected `404`, but this new query reads a foreign task’s metadata contrary to the task brief’s query-scoping requirement. Apply the active-list membership predicate to the metadata lookup and retain the parent-before-child lock order.

## Round-one findings and fix brief

| Brief item | Status | Evidence |
|---|---|---|
| 1. Foreign task ID on create — GPT blocking, Claude 7 | Resolved | The existing-task lookup checks membership. Only a `tasks_pkey` collision enters task-ID recovery. The isolation test covers the caller’s own Inbox plus a foreign ID, verifies `404`, and checks that nothing was created. `docs/api.md` records the existence signal. |
| 2. Nested client-ID collisions — GPT and Claude 1 | Partially resolved | The integration test at `apps/server/src/tasks/tasks.integration.test.ts:1448` covers idempotent retry, visible conflict, foreign collision, and identical-string duplicates. The mixed-case duplicate case still fails for both inline collections. |
| 3. Identical task-create retry — GPT | Resolved | Creation stores a fingerprint of the original request. The test at `apps/server/src/tasks/tasks.integration.test.ts:385` retries reverse-sorted checklist entries and multiple reminders created together and gets `200` with the same body. |
| 4. Undated subtask completion across occurrences — GPT | Resolved | Child history uses the recurring parent’s occurrence date and time. The test at `apps/server/src/tasks/tasks.integration.test.ts:1643` completes the child across successive occurrences and verifies the appended reversal and subsequent completion. |
| 5. Unchanged recurrence PATCH — Claude 2 | Partially resolved | The test at `apps/server/src/tasks/tasks.integration.test.ts:1741` preserves the count through a title edit with an equivalent rule, ends at three completions, and verifies that changing `repeatFrom` restarts the series. Backdating still resets it. |
| 6. UUIDv7 on client-generated IDs — GPT and Claude 8 | Resolved | Task, checklist, and reminder create schemas require UUIDv7. Schema and HTTP tests distinguish create IDs from generic UUID lookups. |
| 7. Restore after independent child deletion — GPT | Resolved | Restore selects children by deletion batch. The same-instant regression at `apps/server/src/tasks/tasks.integration.test.ts:874` verifies that the independently deleted child stays deleted and has no pending jobs. |
| 8. Hydration after a cross-list move — GPT | Resolved | Both GET paths use read-only repeatable-read transactions. Child hydration also checks membership. The stale-parent-row test at `apps/server/src/tasks/tasks.integration.test.ts:1824` returns no child data to a nonmember. |
| 9. Undo after subtask creation — Claude 5 | Resolved | Undo checks the active child count, IDs, and versions before writing a reversal. The test at `apps/server/src/tasks/tasks.integration.test.ts:1873` verifies `409 cannot_undo` and unchanged state. |
| 10. Job generation after non-schedule edits — Claude 3 | Resolved | `DATA-MODEL.md` and `docs/api.md` specify job liveness by status and action-token version at send time. The title-edit test at `apps/server/src/tasks/tasks.integration.test.ts:1927` verifies that the task version advances and the pending job stays unchanged. |
| 11. Series end with open subtasks — Claude 4 | Resolved | The test at `apps/server/src/tasks/tasks.integration.test.ts:1962` verifies `400 complete_subtasks_not_allowed` on a recurring parent and preservation of the open child and its jobs at series end. The API reference documents both behaviors. |
| 12. Skip and profile job assertions — GPT | Resolved | The tests at `apps/server/src/tasks/tasks.integration.test.ts:429` and `apps/server/src/tasks/tasks.integration.test.ts:653` check the complete pending sets after skip and zone change, including pinned job identity and a second user’s floating job. |
| Nested optimistic concurrency — Claude 6 | Deferred by arbitration | Optional `taskVersion` on nested mutations was explicitly excluded from this fix round. The task report records the deferral. |

## Verification

- Reviewed the fix commits from `b6c09df` through `4c154cb`, including the migration, schema, service, routes, tests, API documentation, and item-to-commit report. `git diff --check origin/main...HEAD` passed.
- `pnpm install --frozen-lockfile`, `pnpm -r typecheck`, `pnpm lint`, `pnpm -r build`, and `drizzle-kit check` passed.
- `pnpm -r test` passed with PostgreSQL enabled: 418 core, 231 server, and 6 web tests. A separate temporary HTTP integration test confirmed both IMPORTANT findings. Both database instances were stopped, the temporary test was removed, and `git status --porcelain` was empty.
- Explicit Nix builds for `quality`, `nixos`, and `nixos-login` succeeded. `nix flake check -L` evaluated the flake and reported **zero checks run** in this invocation.

VERDICT: CHANGES_REQUESTED