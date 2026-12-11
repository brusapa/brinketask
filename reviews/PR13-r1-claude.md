# Review of PR #13 by Claude Opus 5.5

## Summary

This PR adds migration 0003, VAPID and scheduler configuration, the push subscription API, a Web Push provider with a pinned-IP outbound policy, the durable scheduler, cookie-free action tokens, app and notification snooze, `/healthz` scheduler states, and the NixOS module options. Overall it is careful work:

- **Claiming and leases.** Jobs are claimed with `FOR UPDATE SKIP LOCKED` and the claim and delivery fan-out commit in one transaction. Deliveries are leased one by one, and the `accepted` guard is enforced both in the SQL and again after the row lock. Job liveness is decided by `status`, not `generation`, as required.
- **Action tokens.** Tokens are stored only as SHA-256 hashes, are bound to `tasks.version` at send time, and are consumed with the atomic `UPDATE … RETURNING` under the job lock. Sibling tokens are invalidated, a used token returns `already_handled` even after expiry, and `needs_app` rolls back without consuming the token.
- **Outbound (SSRF) policy.** Every resolved address must be public. IPv6 only allows `2000::/3`, minus Teredo, 6to4 and documentation ranges. IPv4-mapped addresses are checked, the connection is pinned to the validated IP, redirects are refused, and size and timeouts are capped.
- **VAPID config.** Base64url input must be canonical, the key pair must match, and the private key never appears in error messages.

One deployment-path defect in the NixOS module and a few smaller spec gaps keep me from approving.

## Findings

### BLOCKING
None.

### IMPORTANT

1. **`push.vapidPrivateKeyFile` is very likely unreadable by the hardened service.** (`nix/module.nix:166-178`, `nix/module.nix:58-60`, `nix/module.nix:263`, `docs/deployment.md` NixOS example)
   - The option only exports `BRINKETASK_VAPID_PRIVATE_KEY_FILE=<path>` into the environment. The service runs with `DynamicUser = true` and `PrivateUsers = true`.
   - A secret written by sops-nix or agenix (the documented example is `/run/secrets/brinketask-vapid-private-key`, default `root:root 0400`) cannot be read by the dynamic UID. With `PrivateUsers=true`, group permissions cannot help either, and secret managers cannot chown a file to a dynamic user ahead of time.
   - The server would then fail at startup with an unreadable-secret-file config error. The VM test only covers the unconfigured path, so `nix flake check` does not catch this.
   - **Fix:** use systemd credentials:
     - set `serviceConfig.LoadCredential = [ "vapid-private-key:${cfg.push.vapidPrivateKeyFile}" ];`;
     - set `BRINKETASK_VAPID_PRIVATE_KEY_FILE = "%d/vapid-private-key"` (or `/run/credentials/brinketask.service/vapid-private-key`);
     - extend `nix/tests/nixos.nix` with a root-owned 0400 key file, using a runtime-generated test key pair, and assert `/healthz` reports `scheduler.status == "ok"`.
   - Consider the same `LoadCredential` pattern for the existing `*_FILE` secrets.

### MINOR

2. **The 1 h expiry rule is skipped when a stuck job is reclaimed after downtime.** (`apps/server/src/scheduler/scheduler.ts:268-284`, `findClaimableDeliveryIds` at `:349-363`)
   - When a `dispatching` job whose lease expired is reclaimed more than 1 h after `fire_at` and already has deliveries, it is re-claimed and its `pending`/expired-`sending` deliveries are sent.
   - Example: a crash mid-dispatch followed by 6 h of downtime sends a 6 h-old reminder. The brief says jobs overdue by more than 1 h at claim time get no send.
   - **Fix:** in that branch, mark the non-terminal deliveries `failed` (`error='expired'`) and the job `expired`. Alternatively, add `AND j.fire_at > now - 1h` to the delivery candidate query, and add a test.

3. **App snooze can move a reminder that has not fired yet *earlier*.** (`apps/server/src/tasks/service.ts:2037-2044`)
   - Without `jobId`, the source job can be a future `pending` job, and the same is true with an explicit `jobId`.
   - `snooze 10m` at 09:00 on an 18:00 reminder cancels the 18:00 job and fires at 09:10.
   - **Fix:** accept only jobs that have fired (`status IN ('dispatching','done')`, or `pending AND fire_at <= now`); otherwise return 409 `stale_occurrence` or `not_fired`.

4. **`DATA-MODEL.md` was not updated for the flagged schema deviations.** (`apps/server/drizzle/0003_push_and_notifications.sql`)
   - The deviations are the partial unique `endpoint WHERE revoked_at IS NULL` (the doc says `endpoint UNIQUE`), the new `notification_action_tokens.delivery_id`, and the partial unique `snoozed_from_job_id`.
   - DATA-MODEL is the source of truth, so either update it in this PR or get the deviation explicitly approved.
   - Also missing are supporting indexes for the FK cascade and lookup paths: `notification_action_tokens(delivery_id)` and `notification_deliveries(subscription_id)`.

5. **Tokens are issued once per attempt, not once per (job, subscription).** (`apps/server/src/scheduler/scheduler.ts:492-499`)
   - Each retry inserts a new token. Sibling invalidation still covers them, so this is harmless, but it deviates from the brief.
   - **Fix:** reuse or invalidate the delivery's previous unused token on retry, or document the choice.

6. **Deliveries of cancelled jobs stay `pending` forever.** (`apps/server/src/scheduler/scheduler.ts:349-363`)
   - The candidate query requires `j.status='dispatching'`, so the `job_cancelled` branch (`:413-424`) is almost never reached.
   - **Fix:** have `cancelPendingReminderJobs` (or a scheduler sweep) mark non-terminal deliveries of cancelled jobs `failed`/`job_cancelled`.

7. **Some test gaps around the restart and staleness paths.** (`scheduler/scheduler-push.integration.test.ts:732-855`)
   - The "cancelled during dispatch" case cancels the job *before* candidate selection, so the pre-send re-check in `processOneDelivery` is not what blocks the send.
   - The mutation evidence in the REPORT covers the delivery lease and the `accepted` guard, but not the *job* `claim_expires_at` reclaim.
   - The "stale token after advance" case for a non-sibling token (the other reminder's job) is not exercised.
   - **Fix:** add a test that cancels between `findClaimableDeliveryIds` and `processOneDelivery`, for example by calling `processOneDelivery` through a test hook.

8. **`/healthz` reports `scheduler_stalled` during a legitimately long tick.** (`apps/server/src/scheduler/health.ts:52-62`)
   - A single tick can run for minutes: up to 20 × 50 deliveries with a 10 s timeout each. During it, `/healthz` returns `scheduler_stalled` 503.
   - **Fix:** record a heartbeat (`lastProgressAt`) per processed batch or delivery, or cap the delivery work per tick.

## What I verified

- `git diff origin/main...HEAD --stat` and a full read of:
  - `scheduler/scheduler.ts`, `scheduler/health.ts`
  - `push/action-tokens.ts`, `push/outbound-policy.ts`, `push/web-push-provider.ts`, `push/subscriptions.ts`, `push/payload.ts`, `push/routes.ts`
  - `http/origin.ts`, `config.ts`, the `main.ts`/`app.ts` diffs
  - snooze and reminder-job code in `tasks/service.ts` and `tasks/reminder-jobs.ts`
  - migration 0003, `nix/module.nix`, the Nix tests, the deployment docs, the REPORT, and the relevant integration tests
- Checked against the brief, `DATA-MODEL.md`, `DECISIONS.md` (Snooze Tomorrow rule) and `PROCESS.md`.
- `pnpm install --frozen-lockfile`, then `vitest run` on `outbound-policy.test.ts`, `web-push-provider.test.ts`, `config.test.ts` and `app.test.ts` (Node 26): **5 files, 116 tests passed**. That count includes the throwaway probe below.
- A throwaway probe test (since removed) of `isDisallowedIp` and `resolveAndValidate`:
  - **Rejected:** `::ffff:7f00:1`, `0:0:0:0:0:ffff:127.0.0.1`, `::127.0.0.1`, `64:ff9b::7f00:1`, `64:ff9b:1::a00:1`, `fe80::1`, `fc00::1`, `::`, `::1`, `2001:db8::1`, `2002:7f00:1::1`, `ff02::1`, a Teredo address, `100.100.1.1`, `192.0.0.9`.
  - **Allowed:** `8.8.8.8`, `1.1.1.1`, `2606:4700::1111`, `::ffff:8.8.8.8`.
  - **URLs rejected:** `https://0x7f.1/`, `https://2130706433/`, `https://[::ffff:127.0.0.1]/`, port 0, and zone-scoped IPv6.
- `git diff --check origin/main...HEAD`: clean.
- I did not run the Postgres integration suite or Nix checks, per the verification policy. `.review-evidence.md` reports the quality check passing (server: 325 tests) and `drizzle-kit check` clean.

VERDICT: CHANGES_REQUESTED
