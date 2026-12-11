# Review round 2 of PR #13 by GPT-6 Codex

## New findings

- **IMPORTANT — Cancellation and delivery preparation can deadlock.** `apps/server/src/tasks/reminder-jobs.ts:118` closes deliveries while holding the job lock. Concurrently, `apps/server/src/scheduler/scheduler.ts:502` can lock a delivery and then wait for a share lock on its job. If cancellation has already locked that job, each transaction waits for the other. `SKIP LOCKED` on the delivery does not protect the subsequent job lookup. PostgreSQL must abort one transaction, which can fail a user’s task mutation. The new snooze cleanup at `apps/server/src/tasks/service.ts:2007` has the same lock order as cancellation. Acquire locks consistently in job-then-delivery order in scheduler preparation and outcome recording, retaining the attempt fence. Add a two-connection regression test that overlaps cancellation with delivery preparation and verifies both transactions finish.
- **IMPORTANT — App snooze can overlook the most recent firing.** `apps/server/src/tasks/service.ts:2102` orders source jobs by generation first, then picks the first matching occurrence time before checking whether the job fired. A completed firing and a newer future pending job can coexist for the same reminder and occurrence after rescheduling. An omitted-`jobId` request then returns `409 not_fired` even though the completed firing is eligible. Select the most recent eligible non-child by `fire_at`, including a handled source for replay. Return `not_fired` only when there is no eligible firing and a future pending source exists. Add a regression test with both generations present.

## Round-one findings and fix brief

| Brief item | Status | Evidence |
|---|---|---|
| 1. Fence delivery outcomes | Resolved | All four outcome branches match `sending` and the claimed attempt. A zero-row update skips subscription changes and finalization. The two-worker regression checks the accepted row, provider count, and final job state. |
| 2. Enforce the one-hour cutoff | Resolved | Both dispatch recovery and pre-send preparation check expiry. The recovery test at `apps/server/src/scheduler/scheduler-push.integration.test.ts:1400` checks zero sends, expired unfinished work, and preserved terminal history. |
| 3. Prevent usable tokens after snooze | Resolved | Snooze persists `handled_at`, invalidates sibling tokens, and closes unfinished deliveries in one transaction. Token consumption checks the marker under the job lock. The delayed-sibling regression checks send count, token issuance, and task effects. |
| 4. Make app snooze idempotent without `jobId` | Partially resolved | The lookup excludes snooze children and recognizes an existing child before rejecting its cancelled source. The repeat-request test covers both request forms. Selection among multiple source generations still fails as described above. |
| 5. Reject snooze before firing | Resolved | Future pending sources return `409 not_fired`. Both request forms have regression coverage, and `docs/api.md` documents the response. |
| 6. Include DNS in the send deadline | Resolved | The deadline starts before lookup. DNS timeout returns a retryable result, and transport receives the remaining budget. Provider tests cover a stalled lookup and a subsequent send. |
| 7. Reject the IPv6 documentation prefix | Resolved | The classifier excludes the RFC 9637 range. The address table covers its first and last addresses and an adjacent address outside it. |
| 8. Load the VAPID key through systemd credentials | Resolved | The module uses `LoadCredential` and points the service at the credential copy. The VM test generates a key pair at runtime, installs an owner-read-only private key, and checks scheduler health. The deployment example was updated. |
| 9. Synchronize the data model and indexes | Resolved | `DATA-MODEL.md` describes active-only endpoint uniqueness, retained revoked rows, the token’s delivery reference, and snooze-child uniqueness. Migration 0003 and the Drizzle schema contain both requested foreign-key indexes. |
| 10. Close deliveries on cancellation | Partially resolved | The transaction marks pending and sending deliveries `failed` with `job_cancelled` and preserves terminal rows. The regression checks the resulting state. Concurrent cancellation remains vulnerable to the lock-order issue above. |
| 11. Record scheduler progress | Resolved | Health uses a heartbeat updated after each claim batch and processed delivery. The fake-clock test covers both a long progressing tick and a genuine stall. |
| 12. Tighten reassignment history assertion | Resolved | `apps/server/src/scheduler/scheduler-push.integration.test.ts:1114` requires exactly one historical row, the original subscription ID, and the exact revocation time. |

Two prior minor findings were outside the fix brief:

- **Token issuance per attempt remains open.** A retry can still mint another token for the same delivery before the job is handled. The new handled-state check addresses post-snooze effects. The report still describes issuance as per delivery.
- **Restart and staleness test coverage improved but remains partial.** The new live-worker race and overdue-recovery tests exercise reclamation. The diff adds no test that cancels between candidate selection and preparation, no isolated mutation of the job-lease predicate, and no stale-token case from a different reminder after advancement.

## Verification

Reviewed `c8677a4..7d5b23d`, starting at the last round-one review commit. Traced the conflicting database lock acquisitions and used a two-row SQL probe to confirm that the new ordering selects the future pending generation. The probe checked ordering only. Both the round-two and PR-wide `git diff --check` passed, and the working tree was clean.

`.review-evidence.md` was absent. The task report records 767 passing tests, successful NixOS and quality checks, and a clean `drizzle-kit check`. Those results are author-reported.

VERDICT: CHANGES_REQUESTED