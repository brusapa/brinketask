# P1-T3: Durable reminder scheduler + Web Push delivery + action tokens + snooze

Phase 1, task 3 of the Phase 1a vertical slice (plan in `tasks/P1-T1-core-recurrence.md`). Work on branch
`p1/scheduler-push` (from `main`, which already contains the P1-T1 engine and the P1-T2 task API with
`reminder_jobs` materialization). Critical area (reminders, scheduling, permissions, migrations, NixOS): two
cross-family reviewers.

## Read first
`SPEC-MVP.md` §4, §5.5, §5.6, §6 (env vars, `/healthz`), §8, Phase 1a exit criteria; `DATA-MODEL.md` ("Reminders and
notifications": `reminder_jobs`, `push_subscriptions`, `notification_deliveries`, `notification_action_tokens`, integrity
rules); `DECISIONS.md` (binding); `PROCESS.md`; `spikes/webpush/VERDICT.md` (what to copy and what NOT to copy: its
"Limitations" section is binding); `docs/api.md`; `apps/server/src/tasks/*` (service, `reminder-jobs.ts`, routes, clock,
snapshot), `apps/server/src/app.ts`, `apps/server/src/config.ts`, `apps/server/src/auth/*`, `nix/module.nix`.

Write everything in English. Never commit secrets (no VAPID private keys; test keys are generated at runtime), internal
IPs, hostnames, usernames or absolute home paths.

## Goal
Pending `reminder_jobs` are fired reliably: a durable in-process scheduler claims due jobs, sends encrypted Web Push to
every active subscription of the owner, retries failures, survives restarts without duplicates or losses, and the
notification actions (Complete, Snooze) work without a cookie through single-use action tokens. Snooze also works from
the app. No service worker or UI (P1-T4).

## Deliverables
1. **Migration `0003_push_and_notifications`** (Drizzle, forward-only, generated + reviewed SQL; do not edit 0001/0002):
   `push_subscriptions`, `notification_deliveries`, `notification_action_tokens` exactly per DATA-MODEL.md (indexes,
   UNIQUE(job_id, subscription_id), partial index on active subscriptions, `platform` default `webpush`). Add any index the
   scheduler needs (e.g. claimable deliveries) and on `reminder_jobs` only if missing.
2. **Configuration**: `BRINKETASK_VAPID_PUBLIC_KEY`, `BRINKETASK_VAPID_PRIVATE_KEY` (+ `_FILE`), `BRINKETASK_VAPID_SUBJECT`,
   `BRINKETASK_SCHEDULER` (default true), following the existing config/secret-file patterns (`secret-variables.json`,
   config tests). Partial VAPID configuration is a startup error naming the required pair. Without VAPID keys the server
   starts, the scheduler claims nothing, push endpoints return 503 `push_not_configured`, and `/healthz` reports it. Never
   generate keys at startup in production code. Document key generation and that rotating keys invalidates all
   subscriptions.
3. **Push subscription API** (`/api/v1`, session auth, Origin check): `GET /push/config` (public key + configured flag),
   `POST /push/subscriptions` (endpoint, keys, user agent, optional device label; idempotent on `endpoint`; an endpoint
   previously owned by another user is re-assigned only through a fresh authenticated subscribe by the new user, and the old
   row is revoked), `GET /push/subscriptions` (own devices), `DELETE /push/subscriptions/:id` (revoke), `POST /push/test`
   (send test notification to the caller's devices through the same delivery pipeline, no job). Other users'
   subscriptions behave as nonexistent (404).
4. **Provider abstraction + Web Push sender** (`apps/server/src/push/`): an interface (`send(subscription, payload, options)
   -> accepted | gone | retryable | failed`, with status code) and a Web Push implementation using the `web-push` library
   (spike choice; pin the version, check it on Node 24 and 26 and in the Nix build; note maintenance concerns in the
   report). **Outbound policy (approved by Bruno 2026-12-11)**: https only; no hostname allowlist; resolve the host and reject
   loopback, private, link-local, reserved/multicast/unique-local addresses for IPv4 and IPv6 (including IPv4-mapped IPv6);
   connect only to the validated address (no re-resolution between check and connect); redirects disabled; payload size
   capped; short connect and total timeouts. Unit-test the validation with a table of addresses. A test-only injection
   point may relax the policy for a local fake provider but must be impossible to enable via production configuration.
5. **Scheduler** (`apps/server/src/scheduler/`, started from `main.ts` when enabled, stopped cleanly on shutdown):
   - Poll every 15 s (configurable for tests) and immediately at startup. Claim due jobs with
     `SELECT … WHERE status='pending' AND fire_at <= now() ORDER BY fire_at FOR UPDATE SKIP LOCKED LIMIT n`; set
     `status='dispatching'`, `claimed_at`, `claim_expires_at` (now + 2 min). A job whose claim expired is claimable again.
   - Jobs overdue by more than 1 h at claim time become `expired` (logged, no send).
   - For each claimed job create one `notification_deliveries` row per active subscription of the owner (`ON CONFLICT DO
     NOTHING` on (job_id, subscription_id)) with a stable `tag` per job, then send. A job becomes `done` when all its
     deliveries are terminal (accepted/gone/failed). A job with zero active subscriptions becomes `done` and is logged.
   - Deliveries are the unit of sending and retry (`sending` with `claim_expires_at` 2 min, `attempts`, `next_retry_at`):
     up to 3 attempts with exponential backoff on 5xx/429/network errors; 404/410 → `gone` and set
     `push_subscriptions.revoked_at` (never delete); other 4xx → `failed`. Record `status_code`, `error` (no secrets, no full
     endpoint URLs in logs), `sent_at`, `last_success_at`, `failure_count`.
   - Restart safety: a delivery already `accepted` is never sent again even if the job claim expired; a crash between
     provider acceptance and the DB write may produce at most a duplicate with the same `tag` (document this window; do not
     claim exactly-once).
   - Staleness: right before sending, re-check in a transaction that the job is still claimed (a concurrent
     complete/edit/delete cancels pending jobs; a cancelled job must not be sent). Liveness is decided by `status`, NOT by
     comparing `generation` with `tasks.version` (see DATA-MODEL).
   - Inject the clock everywhere; no `Date.now()` in scheduler logic that tests need to control.
6. **Action tokens**: when building a delivery payload issue one token per (job, subscription) with `allowed_actions`
   (`complete`, `snooze_10m`, `snooze_1h`, `snooze_tomorrow`; the payload also tells the SW which two to show if only two
   fit), `generation` = `tasks.version` **at send time**, `expires_at` = now + 24 h; store only the SHA-256 hash. The push
   payload carries: title/body (task title as plain text), `tag`, task id, token, `actions`, URL path to open; nothing
   else personal. Endpoint `POST /api/v1/notification-actions` (NO cookie; protected by the token; reject if an Origin
   header is present and is not the app origin): body `{token, action}`. In ONE transaction: consume the token atomically
   (`UPDATE … SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at>now() RETURNING …`), verify
   `generation` equals the current `tasks.version` (else no effect, answer `stale`), apply the effect, mark all sibling
   tokens of the same job used, record `clicked_at`/`action` on the delivery. A used token → 200 `already_handled` with no
   effects, even after expiry. Unknown/malformed token → 401; unsupported or not-allowed action → 400.
   - `complete` = the same code path as `POST /tasks/:id/complete` (recurring advance, jobs cancelled/regenerated in the same
     transaction); it does not use `version`; for a parent with open subtasks answer `needs_app` without consuming effects.
   - `snooze_*` per item 7.
7. **Snooze** (service + app endpoint, e.g. `POST /tasks/:id/reminders/:reminderId/snooze`, documented; session auth):
   creates a new pending job (`snoozed_from_job_id` set, deterministic `idempotency_key`, same occurrence); **exactly one**
   new job even if two devices snooze concurrently (second → `already_handled`). +10 min and +1 h are relative to the action
   instant. **Tomorrow** = the civil day after the ACTION, at the wall-clock time the reminder FIRED (all-day reminders: the
   user's default time, 06:00), resolved in the task's effective zone with the core engine's DST rules (use `packages/core`,
   no ad-hoc date math; recorded in DECISIONS.md). App snooze needs the job to be the task's current occurrence, otherwise
   409 `stale_occurrence`. A snooze does not change `tasks.version`.
8. **Health**: `/healthz` includes DB and scheduler state; 503 when a pending job is > 120 s overdue and unclaimed while the
   scheduler is enabled and configured, or the loop has not completed a tick for > 60 s. `/livez` unchanged. With
   `BRINKETASK_SCHEDULER=false` it reports `disabled` and does not fail.
9. **Maintenance**: periodic, batched, idempotent purge of expired action tokens (and used ones older than 7 days) in the
   scheduler loop.
10. **NixOS module / OCI**: add the VAPID and scheduler options to `services.brinketask` (private key only via
    `environmentFile` or `*_FILE` credentials, never plain options or the store; subject and PUBLIC key may be options),
    update OCI/compose docs, keep `nix flake check` (incl. `nixos`, `nixos-login`) green, do not weaken hardening.
11. **Tests** (vitest; real Postgres as existing tests; a fake push provider HTTP server on loopback through the test-only
    injection point; deterministic clock; exact counts, never "at least"):
    - weekly task with 2 reminders: advancing the clock fires exactly 2 jobs → exactly 2 deliveries per subscription, stable
      tags, payload decrypts (use the library in the test) to the expected content;
    - snooze +10 min from a notification → exactly one new pending job that fires once; two concurrent snoozes → exactly one
      effect and one `already_handled`; Tomorrow across a DST change and for an all-day reminder;
    - complete from a notification → previous occurrence has 0 pending jobs, exactly 2 for the next; action on a stale token
      (task edited or advanced) → no effect; replay → `already_handled`; expired unused token → 401; sibling token of the
      other device → `already_handled`;
    - restart safety: stop the scheduler mid-way (claimed job, `sending` delivery with expired claim), start a new one → no
      duplicate for `accepted` deliveries, no lost job; overdue > 1 h → `expired`; a job cancelled during dispatch is not sent;
    - retry/backoff: 503 then 201 → one accepted delivery with `attempts=2`; permanent 500 → `failed` after 3 attempts;
      404/410 → `revoked_at` set and later jobs skip it; user without subscriptions → job `done`;
    - outbound policy table (IPv4/IPv6 private, loopback, link-local, mapped; redirects refused; non-https refused);
    - cross-user isolation: a second user gets 404 on every subscription/snooze endpoint of the first user and cannot use
      the first user's tokens;
    - config tests (partial VAPID, `_FILE`), health states, migration applies on an empty DB and on a DB at 0002 with data.
12. **`tasks/P1-T3-scheduler-push.REPORT.md`**: what you built, endpoints, decisions you took (flag them), commands run with
    output tails and test counts, known limitations (e.g. the crash window between provider acceptance and the DB write).

## Acceptance criteria (measurable)
- `pnpm -r typecheck`, `pnpm -r test`, `pnpm -r build`, `pnpm lint` pass; `nix flake check` passes (incl. `quality` with
  Postgres and the VM checks).
- The exact-count scenarios pass in automated tests; the restart-safety tests demonstrably fail if the claim expiry or the
  `accepted` guard is removed (state in the report how you checked).
- Every new session-authenticated endpoint has a cross-user 404 test; the cookie-free endpoint has the token tests above.
- No secrets, VAPID private keys, tokens or full push endpoint URLs in logs or in the repo.
- `git diff --check origin/main...HEAD` clean; greps for secrets, IPs, home paths clean.
- Do not use the shared Podman test pod (`dev/testenv/up.sh`); use the test DB mechanism the repo already has.

## Out of scope
Service worker, subscribe UI, settings screens, notification click routing (P1-T4); FCM/UnifiedPush providers (only the
abstraction); tags, search, quick-add (Phase 1b); location/wifi triggers; new rate-limit infrastructure.
