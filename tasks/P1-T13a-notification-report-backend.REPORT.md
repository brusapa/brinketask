# P1-T13a: Notification report and delivery latency (backend) — Report

Branch: `p1/notification-report-backend`

## What was built

### 1. Migration and schema (`0008_notification_report_and_tokens.sql`)
- **`apps/server/src/db/schema.ts`**, **`apps/server/drizzle/0008_notification_report_and_tokens.sql`**, **`apps/server/drizzle/meta/`**, **`DATA-MODEL.md`**:
  - Added nullable `notification_deliveries.first_attempt_at timestamptz` to record the timestamp of the first send claim (`COALESCE(first_attempt_at, now)` on delivery claim in `apps/server/src/scheduler/scheduler.ts`), complementing `reminder_jobs.fire_at` (due time) and `notification_deliveries.sent_at` (provider acceptance time).
  - Added nullable `notification_deliveries.actioned_at timestamptz` (backfilling legacy pre-0008 rows with `action IS NOT NULL` from `clicked_at` and clearing `clicked_at`) so notification body-click telemetry (`clicked_at`) and action-button telemetry (`actioned_at`, `action`) are stored and reported independently regardless of event order.
  - Kept hash-only token storage and allowed earlier-attempt action tokens for the same `(job, subscription)` delivery to remain valid across retries (relaxed the r1 partial unique index in place; total migration count remains `9`), so a notification already delivered on an ambiguous earlier attempt stays usable even if a later retry fails, while using any token invalidates all unused sibling tokens of the same job (both other attempts of that delivery and other devices).
  - Added composite index `reminder_jobs_user_id_fire_at_idx` on `reminder_jobs(user_id, fire_at)` for caller-scoped notification report range queries across all job statuses.
  - Updated migration count assertions (`8` -> `9`), index/column checks, and added a real-PostgreSQL `0007` -> `0008` upgrade test in `apps/server/src/db/db.integration.test.ts` (verifying retry-token preservation and `clicked_at` -> `actioned_at` backfill) and `nix/tests/nixos.nix`.

### 2. Shared strict Zod schemas (`packages/core/src/push-schemas.ts`)
- Exported from `@brinketask/core`:
  - `NOTIFICATION_REPORT_DEFAULT_DAYS` (`14`), `NOTIFICATION_REPORT_MAX_DAYS` (`90`), `NOTIFICATION_SLA_THRESHOLD_MS` (`60000`).
  - `notificationClickRequestSchema` (`z.strictObject({ token })`) and `notificationClickResponseSchema` (`{ status: 'recorded' | 'already_recorded' }`).
  - `notificationReportQuerySchema` (`z.strictObject({ from?, to? })` using `isoPlainDateSchema` with `unknown_field` and `invalid_date` error codes).
  - `notificationReportResponseSchema` (`range`, `counts`, `latency`, `daily`, keeping `range.timeZone` as `z.string().min(1)` so browser ICU skew cannot break reads), including per-delivery `expiredDeliveries` in both `counts` and `daily` and JSDoc documenting job-level vs delivery-level count units and independent `clicked`/`actioned` flags.
- Added unit tests in `packages/core/src/push-schemas.test.ts`.

### 3. Notification delivery report & body-click tracking
- **`apps/server/src/push/report.ts`** & **`apps/server/src/push/routes.ts`**:
  - Added `GET /api/v1/notifications/report?from=&to=` (`Cache-Control: no-store`, session-authenticated, available even when VAPID is unconfigured).
  - Runs in a single `REPEATABLE READ READ ONLY` transaction strictly scoped to `reminder_jobs.user_id = caller`.
  - Evaluates `from`/`to` as inclusive civil days in the caller's profile time zone (`users.time_zone`): defaults to the last 14 civil days inclusive ending today; `from` only -> `[from, today]`; `to` only -> 14 civil days ending at `to`; max 90 civil days inclusive; rejects inverted ranges and resolved UTC bounds outside PostgreSQL's supported `timestamptz` range (`0001-01-01T00:00:00Z`..`9999-12-31T23:59:59.999999Z`, including `to`-only derived bounds) with `400 invalid_date_range` (`400 invalid_date`, `400 date_range_too_large`, `400 unknown_field`).
  - Returns:
    - `counts`: job-level `scheduled`, `expired` (jobs discarded > 1 h late with zero accepted deliveries), `cancelled`, `clicked` (jobs with `clicked_at IS NOT NULL`), `actioned` (jobs with applied `action IS NOT NULL`), and `actionedByAction` (`complete`, `snooze_10m`, `snooze_1h`, `snooze_tomorrow`); plus delivery-level `accepted`, `failed` (provider/transport 4xx/5xx/network failures after retries, excluding internal lifecycle closures `expired`, `job_cancelled`, `job_handled`, `task_unavailable`), `gone` (OS/browser-side 404/410 or revoked subscription, counted separately from `failed`), and `expiredDeliveries` (per-device deliveries discarded > 1 h late, including inside mixed-set `done` jobs where another device was accepted). `clicked` and `actioned` are independent flags, so a single job can be counted in both.
    - `latency`: `sampleCount`, `p50Ms`, `p95Ms`, `maxMs` (`sent_at - fire_at` over accepted deliveries, clamped `>= 0`, `null` when `sampleCount === 0`), `slaThresholdMs: 60000`, `within60sCount`, `eligibleCount`, `within60sShare`, and `slaMet` (both `null` when `eligibleCount === 0`). Enforces SPEC §9's strict `< 60 s` delivery target while **excluding** OS/browser-side `gone` failures, `cancelled` jobs (filtered out of both numerator and denominator while preserving historical delivery counts), zero-subscription `done` jobs, future pending jobs, and still-in-flight jobs `< 60 s` past `fire_at`, and counting slow accepted deliveries (`>= 60 s`), provider `failed` deliveries, `expired` deliveries/jobs, and overdue (`>= 60 s`) unclaimed/in-flight jobs against the target.
    - `daily`: dense per-civil-day series across the full requested range (including `expiredDeliveries`).
- **`apps/server/src/push/action-tokens.ts`**, **`apps/server/src/push/routes.ts`**, **`apps/server/src/http/origin.ts`**, **`apps/web/src/sw/logic.ts`**:
  - Added cookie-free `POST /api/v1/notification-clicks` authenticated by the device's action token (same CSRF model as `/api/v1/notification-actions`: allows absent `Origin` for Service Worker calls while rejecting foreign `Origin` with `403 invalid_origin`, rejects cross-user session cookies with `401 invalid_token`, rejects unknown fields with `400 unknown_field`).
  - Idempotent per `(job, device)` delivery and stored independently from action telemetry (`clicked_at` vs `actioned_at`/`action`): works in either order (click then action, or action then click on the same delivery) while the token is unexpired; repeat clicks (even after 24 h token expiry) preserve the first `clicked_at` and return `200 { status: 'already_recorded' }`. Never consumes `used_at` or invalidates sibling action tokens.
  - Stale actions (`200 { status: 'stale' }`) invalidate sibling tokens and leave `action` and `actioned_at` null so stale actions are never counted as `actioned`.
  - Updated Service Worker body-click handler (`apps/web/src/sw/logic.ts`, tested in `apps/web/src/sw/logic.test.ts`) to start `deps.open(url)` immediately and only close the notification and send best-effort `/api/v1/notification-clicks` telemetry after navigation succeeds (rejected navigation neither closes the notification nor sends click telemetry).
- **`apps/server/src/push/notification-report.integration.test.ts`** & **`apps/server/src/isolation.integration.test.ts`**:
  - Real-PostgreSQL integration tests covering every status and metric on a seeded fixture (including a mixed-set `done` job with `expiredDeliveries`), the strict `< 60 s` SLA boundary (`59,999 ms` vs `60,000 ms`), exclusion of OS/browser `gone` failures and `cancelled` jobs (including cancelled jobs with terminal deliveries + cancelled siblings), both click/action event orders on the same delivery, stale-action exclusion from `actioned`, DST spring-forward civil-day bucketing, SW body-click idempotency without consuming sibling action tokens, two-user isolation (including router-enumerated isolation audit entries for both `GET /api/v1/notifications/report` and `POST /api/v1/notification-clicks`), authentication, range and PostgreSQL `timestamptz` boundary validation (both ends including `to`-only), and operation when VAPID is unconfigured.

### 4. Issue #14 items covered (ready for Hermes to close)
- [x] **Retry action-token lifecycle and sibling invalidation**: earlier-attempt tokens for the same `(job, subscription)` delivery stay valid across retries (so an ambiguous earlier send followed by a failed retry still works for both click and action) while hash-only storage is preserved and using any token invalidates all unused sibling tokens of the same job (other attempts of the same delivery and other devices); guarded against retrying deliveries that already have a used token in `apps/server/src/scheduler/scheduler.ts`; verified with ambiguous-send + failed-retry + sibling-invalidation test in `apps/server/src/scheduler/scheduler-push.integration.test.ts` and `0007` -> `0008` upgrade test in `apps/server/src/db/db.integration.test.ts`.
- [x] **Job status `done` vs `expired` with a mixed delivery set (DATA-MODEL rule)**: decided and documented in `DATA-MODEL.md` (`done` when all sends finish and at least one delivery was `accepted` even if another device's retry later expired; `expired` only when overdue `> 1 h` with zero `accepted` deliveries); enforced consistently across `finalizeJobIfAllDeliveriesTerminal`, `claimDueJobs` overdue recovery, and `finalizeCompletedJobs` in `apps/server/src/scheduler/scheduler.ts`; tested for both mixed-with-accepted (`done`) and zero-accepted (`expired`) cases in `apps/server/src/scheduler/scheduler-push.integration.test.ts`, with per-delivery `expiredDeliveries` surfaced in `GET /api/v1/notifications/report`.
- [x] **Extra scheduler/token test seams**:
  - Cancel between candidate selection and `processOneDelivery` / preparation (`afterCandidatesSelected` hook; both API task completion and direct status flip pre-send guard tested with zero provider calls).
  - Stale non-sibling token after recurring task advancement (two independent reminders fired for one occurrence; completing via reminder 1 makes reminder 2's unused token return `200 { status: 'stale' }` without double-advancing or writing `action`, invalidating siblings, and replay returns `200 { status: 'already_handled' }`).
  - Job lease reclaim mutation (`claim_expires_at <= now` strictly verified at `07:01:59Z` -> no reclaim vs `07:02:00Z` -> reclaim, send once, finalize `done`).
- [x] **Lock-wait gate on `pg_blocking_pids` of the scheduler backend**: `beforePrepareSecondLock` and `beforeOutcomeSecondLock` hooks report `pg_backend_pid()`; `waitForBlockedByPid` in `apps/server/src/scheduler/scheduler-push.integration.test.ts` uses a recursive CTE over `pg_blocking_pids` keyed to the scheduler backend PID.
- [x] **Document snooze-chain multi-generation tie-break**: documented `rankFireAt DESC`, `generation DESC`, `id DESC` tie-break semantics for `POST /api/v1/tasks/:id/reminders/:reminderId/snooze` in `docs/api.md` (along with `GET /api/v1/notifications/report` and `POST /api/v1/notification-clicks`, plus `AGENTS.md` subsystem map).
- [x] **NixOS module `LoadCredential` for remaining `*_FILE` secrets**: `nix/module.nix` automatically passes non-reserved `<SECRET>_FILE` settings (`DATABASE_URL_FILE`, `BRINKETASK_OIDC_CLIENT_SECRET_FILE`) through systemd `LoadCredential` and rewrites their environment variables to `/run/credentials/brinketask.service/<name>`, rejecting path literals, store paths, relative paths, and `DATABASE_URL_FILE` + `database.createLocally`; tested in `nix/tests/module-eval.nix`, verified in the NixOS VM test (`nix/tests/nixos.nix`) with root-owned `0400` `/run/secrets/brinketask-oidc-client-secret` under `DynamicUser` + `PrivateUsers=yes`, and documented in `docs/deployment.md`.
- **Deferred to issue #14 (explicitly tracked, not implemented in this PR)**: tzdata-version skew between Temporal (ICU tzdata, used for window bounds) and PostgreSQL `AT TIME ZONE` (PG tzdata, used for SQL civil-day bucketing), as well as unknown-zone PostgreSQL 500 handling (documented via code comment in `apps/server/src/push/report.ts`).

## EXPLAIN output (12,000 jobs / 23,400 deliveries)

Seeded a throwaway PostgreSQL 18.7 database (migrated through `0008_notification_report_and_tokens.sql`) with 2 users, 12,000 `reminder_jobs` (6,000 per user spanning 180 days), and 23,400 `notification_deliveries` (2 devices per non-expired job across accepted, gone, failed, and cancelled statuses with clicks/actions), ran `VACUUM ANALYZE`, and executed `EXPLAIN (ANALYZE, BUFFERS)` for both queries of `getNotificationReport` on the default 14-day civil window (`Europe/Madrid`):

```text
=== QUERY 1 (14-day window): daily report aggregation ===
                                                                                                          QUERY PLAN
-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Sort  (cost=1299.99..1300.49 rows=200 width=92) (actual time=4.591..4.593 rows=14.00 loops=1)
   Sort Key: wj.civil_day
   Sort Method: quicksort  Memory: 26kB
   Buffers: shared hit=519
   CTE window_jobs
     ->  Bitmap Heap Scan on reminder_jobs j  (cost=26.19..265.61 rows=463 width=33) (actual time=0.032..0.211 rows=463.00 loops=1)
           Recheck Cond: ((user_id = '01950000-0000-7000-8000-000000000001'::uuid) AND (fire_at >= '2026-06-01 00:00:00+02'::timestamp with time zone) AND (fire_at < '2026-06-15 00:00:00+02'::timestamp with time zone))
           Heap Blocks: exact=9
           Buffers: shared hit=15
           ->  Bitmap Index Scan on reminder_jobs_user_id_fire_at_idx  (cost=0.00..26.07 rows=463 width=0) (actual time=0.022..0.022 rows=463.00 loops=1)
                 Index Cond: ((user_id = '01950000-0000-7000-8000-000000000001'::uuid) AND (fire_at >= '2026-06-01 00:00:00+02'::timestamp with time zone) AND (fire_at < '2026-06-15 00:00:00+02'::timestamp with time zone))
                 Index Searches: 1
                 Buffers: shared hit=6
   ->  HashAggregate  (cost=1016.74..1026.74 rows=200 width=92) (actual time=4.580..4.585 rows=14.00 loops=1)
         Group Key: wj.civil_day
         Batches: 1  Memory Usage: 32kB
         Buffers: shared hit=519
         ->  Hash Right Join  (cost=943.82..986.64 rows=463 width=78) (actual time=4.249..4.444 rows=463.00 loops=1)
               Hash Cond: (d.job_id = wj.id)
               Buffers: shared hit=519
               ->  HashAggregate  (cost=928.77..954.23 rows=926 width=50) (actual time=3.864..3.967 rows=452.00 loops=1)
                     Group Key: d.job_id
                     Batches: 1  Memory Usage: 185kB
                     Buffers: shared hit=504
                     ->  Hash Join  (cost=15.05..850.06 rows=926 width=104) (actual time=0.094..3.360 rows=904.00 loops=1)
                           Hash Cond: (d.job_id = wj_1.id)
                           Buffers: shared hit=504
                           ->  Seq Scan on notification_deliveries d  (cost=0.00..738.00 rows=23400 width=64) (actual time=0.002..1.219 rows=23400.00 loops=1)
                                 Buffers: shared hit=504
                           ->  Hash  (cost=9.26..9.26 rows=463 width=56) (actual time=0.090..0.090 rows=463.00 loops=1)
                                 Buckets: 1024  Batches: 1  Memory Usage: 36kB
                                 ->  CTE Scan on window_jobs wj_1  (cost=0.00..9.26 rows=463 width=56) (actual time=0.000..0.036 rows=463.00 loops=1)
                                       Storage: Memory  Maximum Storage: 45kB
               ->  Hash  (cost=9.26..9.26 rows=463 width=60) (actual time=0.383..0.383 rows=463.00 loops=1)
                     Buckets: 1024  Batches: 1  Memory Usage: 41kB
                     Buffers: shared hit=15
                     ->  CTE Scan on window_jobs wj  (cost=0.00..9.26 rows=463 width=60) (actual time=0.034..0.325 rows=463.00 loops=1)
                           Storage: Memory  Maximum Storage: 45kB
                           Buffers: shared hit=15
 Planning:
   Buffers: shared hit=79
 Planning Time: 0.422 ms
 Execution Time: 4.657 ms

=== QUERY 2 (14-day window): latency percentiles ===
                                                                                                               QUERY PLAN
-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Aggregate  (cost=1147.24..1147.26 rows=1 width=28) (actual time=4.915..4.916 rows=1.00 loops=1)
   Buffers: shared hit=527
   ->  Hash Join  (cost=269.08..1122.24 rows=833 width=16) (actual time=0.146..4.364 rows=864.00 loops=1)
         Hash Cond: (d.job_id = j.id)
         Buffers: shared hit=519
         ->  Seq Scan on notification_deliveries d  (cost=0.00..796.50 rows=21577 width=24) (actual time=0.003..2.718 rows=22380.00 loops=1)
               Filter: ((sent_at IS NOT NULL) AND (status = 'accepted'::text))
               Rows Removed by Filter: 1020
               Buffers: shared hit=504
         ->  Hash  (cost=263.29..263.29 rows=463 width=24) (actual time=0.141..0.141 rows=463.00 loops=1)
               Buckets: 1024  Batches: 1  Memory Usage: 34kB
               Buffers: shared hit=15
               ->  Bitmap Heap Scan on reminder_jobs j  (cost=26.19..263.29 rows=463 width=24) (actual time=0.026..0.085 rows=463.00 loops=1)
                     Recheck Cond: ((user_id = '01950000-0000-7000-8000-000000000001'::uuid) AND (fire_at >= '2026-06-01 00:00:00+02'::timestamp with time zone) AND (fire_at < '2026-06-15 00:00:00+02'::timestamp with time zone))
                     Heap Blocks: exact=9
                     Buffers: shared hit=15
                     ->  Bitmap Index Scan on reminder_jobs_user_id_fire_at_idx  (cost=0.00..26.07 rows=463 width=0) (actual time=0.020..0.020 rows=463.00 loops=1)
                           Index Cond: ((user_id = '01950000-0000-7000-8000-000000000001'::uuid) AND (fire_at >= '2026-06-01 00:00:00+02'::timestamp with time zone) AND (fire_at < '2026-06-15 00:00:00+02'::timestamp with time zone))
                           Index Searches: 1
                           Buffers: shared hit=6
 Planning:
   Buffers: shared hit=49
 Planning Time: 0.239 ms
 Execution Time: 4.962 ms
```

Both queries isolate the caller's jobs in the requested window via `Bitmap Index Scan on reminder_jobs_user_id_fire_at_idx` (`0.02 ms`, `15` shared buffers), completing in `4.66 ms` and `4.96 ms` respectively (`< 10 ms` total; on the maximum 90-day window over the same 23,400 deliveries, Query 1 and Query 2 complete in `12.71 ms` and `9.38 ms`). At 23,400 rows (`504` heap pages), PostgreSQL's planner intentionally chooses a hash join against `notification_deliveries` rather than 463 random index probes, while `notification_deliveries_job_subscription_key` (`job_id` leading column) remains available for nested-loop index probes as the table grows further or under lower `random_page_cost`.

## Verification commands and results

All local commands were executed inside `nix develop` (Node `v24.22.3`, pnpm `12.9.0`, PostgreSQL `18.7`), plus Node `v26.12.1` (native Temporal) for `@brinketask/core`, and `nix flake check`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass (0 errors/warnings) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `pnpm build` | Pass (`packages/core`, `apps/server`, `apps/web`) |
| `pnpm -r test` (with throwaway PostgreSQL `BRINKETASK_TEST_DATABASE_URL`) | Pass: `@brinketask/core` 14 files / 595 tests; `@brinketask/web` 12 files / 226 tests; `@brinketask/server` 27 files / 413 tests (0 failed, 0 skipped) |
| `pnpm --filter @brinketask/core test` (Node `v26.12.1`, native Temporal) | Pass: 14 files / 595 tests |
| `nix fmt -- --fail-on-change` | Pass (`formatted 0 files (0 changed)`) |
| `nix flake check --no-write-lock-file -L` | Pass (`all checks passed!` in `2m46s`: `brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`) |
| `git diff --check` | Pass (clean) |

## Self-review against `docs/CONVENTIONS.md`

- [x] **§1 Concurrency and lock ordering**: `getNotificationReport` runs in a single `REPEATABLE READ READ ONLY` snapshot; `recordNotificationClick` follows `reminder_jobs FOR SHARE -> notification_deliveries FOR UPDATE`; no `FOR SHARE` -> `FOR UPDATE` upgrades; scheduler prepare/outcome paths preserve global lock order and fenced status+attempt updates.
- [x] **§2 Retries and idempotency**: earlier-attempt action tokens remain valid across retries while using any token invalidates all unused siblings of the job (other attempts of the same delivery and other devices); `POST /api/v1/notification-clicks` is idempotent per `(job, device)` delivery and stored independently (`clicked_at` vs `actioned_at`/`action`) without consuming `used_at` or invalidating sibling tokens; stale actions invalidate siblings and leave `action`/`actioned_at` null.
- [x] **§3 Transactions and state consistency**: `first_attempt_at` is stamped atomically on claim; mixed delivery sets finalize `reminder_jobs.status` consistently (`done` if any delivery `accepted`, `expired` only if overdue `> 1 h` with zero `accepted`), with per-delivery `expiredDeliveries` reported in both `counts` and `daily`; cancelled jobs are excluded from both SLA sums while preserving historical delivery counts.
- [x] **§4 Authorization and authentication**: `GET /api/v1/notifications/report` requires session auth and scopes strictly by `reminder_jobs.user_id`; `POST /api/v1/notification-clicks` validates action token + optional session user match and rejects foreign `Origin` headers with `403 invalid_origin`; both routes covered in the router-enumerated two-user isolation audit.
- [x] **§5 Input validation and API contracts**: strict `z.strictObject` schemas in `@brinketask/core` with stable snake_case error codes (`unknown_field`, `invalid_date`, `invalid_date_range`, `date_range_too_large`), including PostgreSQL `timestamptz` range validation on both ends (`from`/`to` and `to`-only); response `timeZone` decoupled from strict IANA validation; count units (job-level vs delivery-level) documented in core JSDoc and `docs/api.md`.
- [x] **§6 Time zones, DST, and clock handling**: no `Date` calendar math; report civil-day windows resolved via Temporal `PlainDate`/`ZonedDateTime` in the normalized profile time zone with fixed `InstantClock`s in tests, including DST spring-forward coverage; tzdata skew (PG vs ICU) explicitly commented and deferred to issue #14.
- [x] **§7 Secrets, logging, and error hygiene**: no tokens, secrets, endpoints, or raw DB errors logged or returned; `nixos.nix` asserts zero secret leaks in the service journal.
- [x] **§10 Nix and NixOS modules**: remaining `*_FILE` secrets loaded via systemd `LoadCredential`, rejecting store/path/relative inputs in `module-eval.nix` and verified with root-owned `0400` files under `PrivateUsers=yes` in `nixos.nix` (migration count remains `9`).
- [x] **§11 Tests**: exact counts and states asserted across all report statuses, mixed-set `expiredDeliveries`, cancelled-job SLA exclusion, both click/action orders on the same delivery, stale-action null `action`, ambiguous-send + failed-retry token usability, SW navigation-first click telemetry (including rejected navigation), PostgreSQL `timestamptz` bounds, issue #14 test seams, `0007` -> `0008` migration upgrade, and deterministic `pg_blocking_pids` lock-wait coordination keyed to the scheduler backend PID.
- [x] **§12 Docs and hygiene**: `DATA-MODEL.md`, `docs/api.md`, `docs/deployment.md`, `AGENTS.md`, and this report updated; `git diff --check` clean; diff scan confirmed zero secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or local file URI links; `research/` and `spikes/` untouched.

## Commits

```text
feat(db): add first_attempt_at column, report index and active-token unique index
feat(core): add strict notification click and report schemas
feat(scheduler): track first_attempt_at, deduplicate tokens per delivery and fix mixed-set job finalization
feat(push): add notification delivery report and SW body-click tracking
feat(nix): load remaining *_FILE secrets via systemd LoadCredential
docs: document notification report, click telemetry and snooze chain tie-break
docs(tasks): add P1-T13a notification report backend report
docs(reviews): PR36 r1 reviews (GPT, Claude)
fix(db): relax active-token index and separate actioned_at in migration 0008
fix(push): keep retry tokens valid, separate click/action telemetry, leave action null on stale
fix(push): add expiredDeliveries, exclude cancelled from SLA, separate clicks, validate PG bounds
fix(web): wait for SW navigation before closing notification and sending click telemetry
test(push): match taskId in click/action order integration test and format
docs: document retry token retention, count units, independent clicks and PG bounds
docs(tasks): update P1-T13a report for PR36 r1 review fixes
```
