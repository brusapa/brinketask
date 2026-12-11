# P1-T3 Report: Durable Reminder Scheduler, Web Push Delivery, Action Tokens, and Snooze

Branch: `p1/scheduler-push`

## What was built

1. **Migration `0003_push_and_notifications`** (`apps/server/src/db/schema.ts`, `apps/server/drizzle/0003_push_and_notifications.sql`):
   - Forward-only Drizzle migration adding `push_subscriptions`, `notification_deliveries`, and `notification_action_tokens` (leaving `0000`–`0002` untouched).
   - Constraints and indexes per `DATA-MODEL.md`: `platform` default `'webpush'`, `UNIQUE(job_id, subscription_id)`, partial index on active `push_subscriptions(user_id) WHERE revoked_at IS NULL`, scheduler claim indexes (`notification_deliveries_pending_retry_idx`, `notification_deliveries_sending_claim_expires_idx`, `reminder_jobs_dispatching_claim_expires_idx`, `reminder_jobs_dispatching_task_id_idx`), action-token lookup/purge indexes, and partial unique indexes on active endpoints and `snoozed_from_job_id`.
2. **Configuration** (`apps/server/src/config.ts`, `apps/server/src/secret-variables.json`):
   - Added `BRINKETASK_VAPID_PUBLIC_KEY`, `BRINKETASK_VAPID_PRIVATE_KEY` (+ `_FILE` via `secret-variables.json`), `BRINKETASK_VAPID_SUBJECT`, and `BRINKETASK_SCHEDULER` (default `true`).
   - Startup fails with a `ConfigError` naming the required pair and subject on partial VAPID configuration, invalid key/subject format, or public/private key mismatch, without ever logging or echoing the private key.
   - Without VAPID keys, the server starts cleanly, the scheduler claims nothing, push endpoints return `503 push_not_configured`, and `/healthz` reports `scheduler.status = "unconfigured"`. Production code never generates VAPID keys at startup.
3. **Provider abstraction + Web Push sender + outbound SSRF policy** (`apps/server/src/push/provider.ts`, `outbound-policy.ts`, `web-push-provider.ts`):
   - `PushProvider` interface (`send(subscription, payload, options) -> accepted | gone | retryable | failed` with status code) supporting future FCM and UnifiedPush providers.
   - Pinned `web-push` to exact version `3.6.7`. Uses `webPush.encrypt(..., 'aes128gcm')` and `webPush.getVapidHeaders(...)` combined with a pinned-IP `node:https` transport.
   - Production outbound policy: `https://` only, no embedded credentials, no hostname allowlist, DNS lookup rejecting loopback/private/link-local/CGNAT/multicast/ULA/reserved/Teredo/6to4/NAT64/documentation addresses for IPv4 and IPv6 (including IPv4-mapped IPv6), custom `lookup` pinned to the already-validated IP (zero DNS re-resolution between validation and connect), redirects refused (`3xx -> failed`), payload size capped (`3800` B plaintext / `4096` B encrypted), short connect (`5 s`) and total (`10 s`) timeouts.
   - Test-only loopback policy lives in `apps/server/src/test/fake-push-provider.ts` and cannot be enabled via production configuration.
4. **Push subscription API & cookie-free action endpoint** (`apps/server/src/push/routes.ts`, `subscriptions.ts`, `action-tokens.ts`, `payload.ts`, `apps/server/src/http/origin.ts`):
   - `GET /api/v1/push/config`, `POST /api/v1/push/subscriptions`, `GET /api/v1/push/subscriptions`, `DELETE /api/v1/push/subscriptions/:id`, `POST /api/v1/push/test`.
   - `POST /api/v1/notification-actions`: cookie-free, rejects foreign `Origin` headers while allowing an absent `Origin`, atomically consumes the single-use SHA-256-hashed token in one transaction, checks `generation === tasks.version`, executes `complete` (via shared `advanceOrCompleteTaskInTx`) or `snooze_*` (via shared `snoozeFromJobInTx`), invalidates sibling tokens of the same job, and records `clicked_at`/`action` on the clicked delivery.
5. **Snooze service & app endpoint** (`apps/server/src/tasks/service.ts`, `apps/server/src/tasks/routes.ts`, `packages/core/src/push-schemas.ts`):
   - `POST /api/v1/tasks/:id/reminders/:reminderId/snooze` (`preset: '10m' | '1h' | 'tomorrow'`, optional `jobId`).
   - Uses `@brinketask/core`'s `computeSnoozeFireAt` (no ad-hoc date math). Enforces current-occurrence check (`409 stale_occurrence`), concurrency-safe single child job (`already_handled` on repeat/race), invalidation of sibling notification tokens, and unchanged `tasks.version`.
6. **Durable scheduler, maintenance purge & `/healthz`** (`apps/server/src/scheduler/scheduler.ts`, `health.ts`, `apps/server/src/app.ts`, `apps/server/src/main.ts`):
   - Polls immediately on startup and every `15 s` (configurable), stops cleanly on `SIGTERM`/`SIGINT` before closing Postgres.
   - Claims due `pending` jobs and expired `dispatching` leases (`claim_expires_at` = 2 min) via `FOR UPDATE SKIP LOCKED`, expires jobs > 1 h overdue, creates one `notification_deliveries` row per active subscription (`ON CONFLICT DO NOTHING`) with stable tag `reminder:<jobId>`, marks zero-subscription jobs `done`.
   - Pre-send liveness transaction re-checks `reminder_jobs.status = 'dispatching'` (not `generation = tasks.version`), issues per-(job, delivery) action tokens bound to `tasks.version` at send time, sends outside the transaction, retries 5xx/429/network errors up to 3 attempts with exponential backoff (`30 s`, `120 s`), revokes subscriptions on 404/410 without deleting rows, and runs periodic batched (500-row) purges of expired unused tokens and used tokens older than 7 days.
   - `/healthz` reports database and scheduler states (`ok`, `disabled`, `unconfigured`, `scheduler_stalled` > 60 s, `overdue_jobs` > 120 s); `/livez` is unchanged.
7. **NixOS module, package & documentation** (`nix/module.nix`, `nix/package.nix`, `nix/tests/module-eval.nix`, `nix/tests/nixos.nix`, `compose.yaml`, `docs/deployment.md`, `docs/api.md`, `README.md`):
   - Added `services.brinketask.scheduler.enable`, `push.vapidPublicKey`, `push.vapidSubject`, and `push.vapidPrivateKeyFile` (`types.externalPath`, rejecting path literals and Nix store paths); `BRINKETASK_VAPID_PRIVATE_KEY` is blocked in `settings` via `secret-variables.json`. All systemd hardening options remain unchanged.
   - Updated `pnpmDeps.hash`, VM migration/health checks, compose template, API reference, and deployment docs (including VAPID key generation and rotation warning).

## Endpoints added

| Method | Path | Auth | Summary |
| --- | --- | --- | --- |
| `GET` | `/api/v1/push/config` | Session | `{ configured, publicKey }` |
| `POST` | `/api/v1/push/subscriptions` | Session + Origin | Register/update subscription (idempotent on active endpoint; revokes prior user's row on reassignment) |
| `GET` | `/api/v1/push/subscriptions` | Session | List caller's active subscriptions (without key material) |
| `DELETE` | `/api/v1/push/subscriptions/:id` | Session + Origin | Revoke own subscription (`404` for foreign/missing) |
| `POST` | `/api/v1/push/test` | Session + Origin | Send test push through the delivery pipeline (no job) |
| `POST` | `/api/v1/notification-actions` | Action token (cookie-free) | Execute `complete`, `snooze_10m`, `snooze_1h`, `snooze_tomorrow` (rejects foreign `Origin`) |
| `POST` | `/api/v1/tasks/:id/reminders/:reminderId/snooze` | Session + Origin | App snooze for current occurrence (`409 stale_occurrence` otherwise) |

## Flagged decisions

1. **Partial unique index on active `push_subscriptions.endpoint` (`WHERE revoked_at IS NULL`)**: `DATA-MODEL.md` specifies `endpoint UNIQUE` and non-destructive revocation (`revoked_at`, keeping delivery history FKs intact), while Deliverable 3 requires reassigning an endpoint previously owned by another user while revoking the old row. Using `UNIQUE(endpoint) WHERE revoked_at IS NULL` satisfies both invariants simultaneously without corrupting User A's delivery history when User B subscribes from the same browser.
2. **`delivery_id` column on `notification_action_tokens`**: Added `delivery_id uuid NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE` so a multi-device action token uniquely identifies the exact `notification_deliveries` row to stamp `clicked_at` and `action` on.
3. **Partial unique index on `reminder_jobs(snoozed_from_job_id) WHERE snoozed_from_job_id IS NOT NULL`**: Enforces at the database level that a reminder job can produce at most one snoozed child job (1-to-1 snooze chain), complementing the deterministic `idempotency_key`.
4. **Cancelling `dispatching` jobs alongside `pending` jobs**: `cancelPendingReminderJobs` cancels jobs in `status IN ('pending', 'dispatching')` so concurrent task edits, completions, or deletions cause the scheduler's pre-send `status = 'dispatching'` check to abort delivery before calling the provider.
5. **Global lock hierarchy for action tokens**: `executeNotificationAction` acquires locks in the order `parent task -> task -> reminder_jobs -> notification_action_tokens -> notification_deliveries`, matching task mutations and preventing deadlocks when two sibling devices race on tokens of the same job.
6. **Direct `webPush.encrypt` + `webPush.getVapidHeaders` with custom pinned-IP `node:https` transport**: Avoids `web-push-lib.js`'s legacy `url.parse()` (which triggers Node deprecation warnings), avoids mutable module-global VAPID state, and enforces pinned-IP SSRF protection, zero redirects, and connect/total timeouts cleanly.
7. **Token purge preserves recently used tokens**: Unused expired tokens are purged after `expires_at` (24 h); used tokens are retained for 7 days (`used_at <= now - 7 days`) so replays return `200 already_handled` even after the 24 h expiry.
8. **Cross-user session guard on `/api/v1/notification-actions`**: Normal Service Worker calls send no cookie (`sessionUserId = null`); if a request includes a session cookie for a different user than `token.userId`, it is rejected with `401`.

## `web-push` runtime & maintenance notes

- Pinned to `web-push@3.6.7`, verified on **Node 24.22.3** (Nix devShell / package build), **Node 26.12.1** (host runtime), and inside the **Rolldown** production bundle and Nix sandbox (`nix flake check`). Zero deprecation warnings were emitted because `web-push`'s legacy `url.parse()` wrapper is bypassed.
- **Maintenance concern**: `web-push@3.6.7` has had infrequent upstream releases and depends on older CJS packages (`asn1.js`, `jws`, `http_ece`, `https-proxy-agent`). Because all Web Push logic is isolated behind the `PushProvider` interface (`WebPushProvider`), replacing `web-push` with a small native WebCrypto / `node:crypto` RFC 8291 + RFC 8292 implementation in a future phase requires zero schema, scheduler, or API changes.

## Restart-safety mutation verification

To prove the restart-safety test (`restart safety: mid-way crash recovers expired sending delivery without duplicating accepted delivery...`) catches regressions in both guards:

1. **Mutation A (removed `claim_expires_at` delivery reclaim)**: Replaced `OR (d.status = 'sending' AND d.claim_expires_at <= ${nowIso}::timestamptz)` in `findClaimableDeliveryIds` with `AND FALSE`. Running the restart-safety test failed at `expect(decryptCapturedPayloads(devB)).toHaveLength(1)` (expected `1`, received `0`).
2. **Mutation B (removed `accepted` delivery guard)**: Included `OR d.status = 'accepted'` in `findClaimableDeliveryIds` and disabled the `TERMINAL_DELIVERY_STATUSES` guard in `processOneDelivery`. Running the restart-safety test failed at `expect(decryptCapturedPayloads(devA)).toHaveLength(0)` (expected `0`, received `1` duplicate push).

Both mutations were immediately reverted via `git checkout -- apps/server/src/scheduler/scheduler.ts`.

## Verification commands and results

| Check | Result | Summary / Output tail |
| --- | --- | --- |
| `pnpm -r typecheck` | Pass | `packages/core`, `apps/server`, `apps/web` clean (`tsc --noEmit`) |
| `pnpm lint` | Pass | `eslint . && prettier --check .` — 0 errors, 0 warnings |
| `pnpm -r test` (with throwaway local Postgres) | Pass | **753 passed (0 failed, 0 skipped)**: `@brinketask/core` 10 files / 422 tests; `@brinketask/server` 20 files / 325 tests (including 68 outbound-policy tests, 5 `WebPushProvider` tests, 23 config tests, 18 app/healthz tests, 4 DB migration tests incl. `0002 -> 0003`, and 8 scheduler/push/action/snooze integration tests); `@brinketask/web` 2 files / 6 tests |
| Node 26 check (`node -v` -> `v26.12.1`) | Pass | `outbound-policy.test.ts` + `web-push-provider.test.ts`: 2 files / 73 passed, 0 warnings |
| `pnpm -r build` | Pass | `core` (`tsc`), `server` (`rolldown v1.4.0`), `web` (`vite v8.4.2`) |
| `nix flake check -L` | Pass | `all checks passed!` (25 flake checks including `brinketask`, `quality` with Postgres, `nixos` VM, `nixos-login` VM, `format`, `shellcheck`, and 13 `module-eval` cases) |
| `git diff --check origin/main...HEAD` | Pass | Clean (no whitespace issues, no secrets, no home paths) |

## Known limitations

- **Narrow crash window (at-least-once delivery)**: If the server crashes strictly after the push provider accepts the HTTP request (`2xx`) and before the post-send transaction commits `notification_deliveries.status = 'accepted'`, the delivery remains `sending` until `claim_expires_at` (2 min), after which a restarted worker may send one duplicate notification carrying the same stable `tag` (`reminder:<jobId>`) so the browser replaces it. Delivery is therefore at-least-once, not exactly-once.
- **No Service Worker or browser UI**: Out of scope for P1-T3 (planned for P1-T4).
- **FCM / UnifiedPush**: Only the `PushProvider` abstraction and `platform` schema column are in place; concrete Android/UnifiedPush implementations come in a later phase.

## Fix round 1

Addressed all 12 items from the PR #13 review round 1 (GPT-6 Codex and Claude Opus 5.5), each with a regression test verified to fail before the fix:

1. **Delivery outcome fencing (`apps/server/src/scheduler/scheduler.ts`)**: All outcome updates (`accepted`, `gone`, `retryable`, `failed`) are conditional on `status = 'sending' AND attempts = claimedAttempts` (`RETURNING id`). Subscription updates, job lease extension, and job finalization execute only when the conditional update matches a row. Verified with a two-worker lease-reclaim race test.
2. **1 h overdue cutoff during recovery (`apps/server/src/scheduler/scheduler.ts`)**: Overdue `dispatching` jobs and deliveries past `fire_at + 1 h` at claim or send time mark unfinished (`pending` / expired-`sending`) deliveries `failed` (`error = 'expired'`), preserve terminal delivery history, mark the job `expired`, and log the discard with zero provider requests.
3. **Durable handled state on snooze (`apps/server/src/db/schema.ts`, migration `0003`, `tasks/service.ts`, `push/action-tokens.ts`, `scheduler.ts`)**: Added `reminder_jobs.handled_at` in migration `0003`. Snooze (notification or app) and notification completion set `handled_at` under the job lock, close remaining non-terminal deliveries (`failed` / `job_handled`), prevent subsequent retries from minting tokens or sending, and re-check `handled_at` during token consumption (`already_handled` with zero task effects).
4. **Idempotent app snooze without `jobId` (`apps/server/src/tasks/service.ts`)**: Omitted `jobId` resolves the canonical non-snooze source firing (`snoozed_from_job_id IS NULL`) of the current occurrence and recognizes an existing non-cancelled child before rejecting a source cancelled by its own first snooze.
5. **Fired-only app snooze (`apps/server/src/tasks/service.ts`, `docs/api.md`)**: Rejects not-yet-fired `pending` jobs (`fire_at > now`) with `409 not_fired` (with or without `jobId`), accepting only `dispatching`, `done`, or `pending` with `fire_at <= now`.
6. **DNS lookup inside send deadline (`apps/server/src/push/web-push-provider.ts`)**: Starts the 10 s total deadline before `resolveAndValidate`, returns a retryable `timeout` on expiry, and passes only the remaining deadline budget to `sendPinnedRequest`.
7. **RFC 9637 IPv6 documentation range (`apps/server/src/push/outbound-policy.ts`)**: Rejected `3fff::/20` with first/last/adjacent boundary tests.
8. **NixOS `vapidPrivateKeyFile` via `LoadCredential` (`nix/module.nix`, `nix/tests/module-eval.nix`, `nix/tests/nixos.nix`, `docs/deployment.md`)**: Loads `push.vapidPrivateKeyFile` via `serviceConfig.LoadCredential` and sets `BRINKETASK_VAPID_PRIVATE_KEY_FILE=/run/credentials/brinketask.service/vapid-private-key`. Extended `checks.nixos` with a runtime-generated P-256 key pair stored `root:root 0400` in `/run/secrets`, asserting `scheduler.status == "ok"` on `/healthz` and confirming the private key never reaches the journal.
9. **`DATA-MODEL.md` & FK indexes (`DATA-MODEL.md`, `apps/server/src/db/schema.ts`, migration `0003`)**: Synced `DATA-MODEL.md` with migration `0003` (partial unique active `endpoint` with retained revoked rows, `notification_action_tokens.delivery_id`, partial unique `snoozed_from_job_id`, `reminder_jobs.handled_at`) and added `notification_action_tokens_delivery_id_idx` and `notification_deliveries_subscription_id_idx`.
10. **Cancelled jobs close deliveries (`apps/server/src/tasks/reminder-jobs.ts`)**: `cancelPendingReminderJobs` marks non-terminal (`pending`, `sending`) deliveries of cancelled jobs `failed` / `job_cancelled` in the same transaction while preserving terminal history.
11. **`/healthz` progress heartbeat (`apps/server/src/scheduler/scheduler.ts`, `health.ts`)**: Records `lastProgressAt` per processed job batch and delivery so long legitimate ticks remain `200 ok`, while genuine hangs still trigger `503 scheduler_stalled`.
12. **Tightened reassignment assertion (`apps/server/src/scheduler/scheduler-push.integration.test.ts`)**: Asserts exactly one historical row for the prior user with the original subscription ID and exact `revoked_at` timestamp.

### Fix round 1 verification

- `nix build .#checks.x86_64-linux.quality --no-link -L`: pass (`pnpm typecheck`, `pnpm lint`, `pnpm test` with Postgres: **767 passed / 0 failed / 0 skipped** — `@brinketask/core` 422, `@brinketask/server` 339, `@brinketask/web` 6; `pnpm build`).
- `nix flake check -L`: pass (including `brinketask`, `quality`, `nixos` VM with `LoadCredential` VAPID key, `nixos-login` VM, `format`, `shellcheck`, and `module-eval`).
- `drizzle-kit check` (in `apps/server`): clean.
- `git diff --check origin/main...HEAD`: clean.

## Fix round 2

Addressed all 3 items from PR #13 review round 2 (GPT-6 Codex and Claude Opus 5.5), each with real Postgres regression tests verified to fail before the fix:

1. **Scheduler lock-order deadlock (`apps/server/src/scheduler/scheduler.ts`)**: Aligned both scheduler delivery transactions with the global lock hierarchy (`task -> reminder_jobs -> notification_action_tokens -> notification_deliveries`). Prepare now reads `notification_deliveries.job_id` without a lock, locks `reminder_jobs` first (`FOR SHARE SKIP LOCKED`, skipping cleanly if locked), then locks `notification_deliveries` (`FOR UPDATE SKIP LOCKED`), re-checks delivery state and attempt fence, and delegates any post-close job finalization to a follow-up `FOR UPDATE SKIP LOCKED` transaction (avoiding `FOR SHARE` -> `FOR UPDATE` lock upgrades). Outcome locks `reminder_jobs` (`FOR UPDATE`) before the fenced delivery `UPDATE`, retryable lease extension, and finalization. Verified all other job/delivery paths (`cancelPendingReminderJobs`, `snoozeReminder`/`snoozeFromJobInTx`, `executeNotificationAction`, `claimDueJobsBatch`) follow the same order. Added a deterministic two-connection regression test covering prepare + complete, prepare + snooze, outcome + complete, outcome + snooze, and `SKIP LOCKED` skip behavior (failed with `40P01` deadlock / 500 before the fix; passes cleanly after).
2. **App snooze source selection & chain resolution (`apps/server/src/tasks/service.ts`, `docs/api.md`)**: Without `jobId`, `snoozeReminder` now locks each root firing (`snoozed_from_job_id IS NULL`) for the current occurrence in deterministic order and walks its `snoozed_from_job_id` chain locking each link `FOR UPDATE`. Selects the latest fired job (`dispatching`/`done`, or `pending` with `fire_at <= now`, including a completed firing even when a newer future pending generation exists for the same occurrence), returns `200 already_handled` when the chain ends in an unfired pending snooze child (`fire_at > now`), and returns `409 not_fired` when no job has fired and a future pending source exists. Updated `docs/api.md` and added regression tests for multi-generation rescheduling and multi-step `root -> C1 -> C2` snooze chains (both failed before the fix; pass after).
3. **Log and count `job_handled` in claim path (`apps/server/src/scheduler/scheduler.ts`)**: Added `info`-level logging (`jobId`, `taskId`, `closedDeliveries`, no secrets) and a `handledJobs` counter on `SchedulerTickSummary` when `claimDueJobsBatch` closes deliveries of an already-handled job. Added a regression test verifying the counter, structured info log, and preserved terminal deliveries.

### Fix round 2 verification

- `pnpm -r typecheck`: pass (`packages/core`, `apps/server`, `apps/web`).
- `pnpm lint`: pass (`eslint . && prettier --check .`, 0 errors/warnings).
- `pnpm -r test` (with throwaway local Postgres): pass — **771 passed / 0 failed / 0 skipped** (`@brinketask/core` 10 files / 422, `@brinketask/server` 20 files / 343, `@brinketask/web` 2 files / 6).
- `pnpm -r build`: pass (`core`, `server`, `web`).
- `drizzle-kit check` (in `apps/server`): clean.
- `git diff --check origin/main...HEAD` and secret/path greps: clean.
