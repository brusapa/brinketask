# BrinkeTask — Engineering Conventions

Imperative rules distilled from recurring findings and every `BLOCKING`/`IMPORTANT` finding across `reviews/`. Follow these during implementation and cross-review.

## 1. Concurrency and lock ordering

- **Follow one global lock order:** `users` (`FOR SHARE`/`FOR UPDATE`) → `folders` (`FOR SHARE`/`FOR UPDATE`) → `lists` (`FOR SHARE`/`FOR UPDATE`) → `tags` (`FOR SHARE`/`FOR UPDATE`) → parent task (`FOR SHARE`/`FOR UPDATE`) → target/child task (`FOR UPDATE`) → `reminder_jobs` (`FOR UPDATE` or `FOR SHARE SKIP LOCKED`) → `notification_action_tokens` → `notification_deliveries` (`FOR UPDATE SKIP LOCKED`). When locking several rows of the same kind (`lists`, `tags`, parent tasks, or subtasks), always lock in ascending `id` order (`ORDER BY id ASC`). Acquire per-owner collection sort-key advisory locks (`pg_advisory_xact_lock`) before any organization row locks. Never lock a delivery before its job; read `job_id` unlocked first, then lock job → delivery (`apps/server/src/org/service.ts`, `apps/server/src/tasks/service.ts`, `apps/server/src/scheduler/scheduler.ts`, `apps/server/src/push/action-tokens.ts`).
- **Never upgrade `FOR SHARE` to `FOR UPDATE` in the same transaction:** two concurrent holders will deadlock. Take `FOR UPDATE` up front (outcome path) or finalize in a separate `FOR UPDATE SKIP LOCKED` transaction (`apps/server/src/scheduler/scheduler.ts`).
- **Fence every async lease/delivery outcome `UPDATE`:** require `status = 'sending'` and the claimed `attempts` (or claim ID), and apply subscription stats or job finalization only when that update matched a row, so a stale worker cannot overwrite an `accepted` delivery (`apps/server/src/scheduler/scheduler.ts`).
- **Enforce concurrency cutoffs in SQL `WHERE` predicates:** put rate/bump cutoffs (e.g., `last_seen_at <= cutoff`) in the `UPDATE`, never only in application code after a `SELECT` (`apps/server/src/auth/sessions.ts`).
- **Use a single `REPEATABLE READ READ ONLY` snapshot for multi-query reads and create retries:** lookup, deletion/fingerprint check, and collection hydration must read one snapshot so concurrent moves or cascade deletes cannot produce torn DTOs (`apps/server/src/tasks/service.ts`).
- **Coalesce shared readiness probes:** cache one deadline-bound in-flight promise until the underlying query settles so DB stalls never pile up SQL queries or retained `Promise.race` reactions (`apps/server/src/db/client.ts`).
- **Emit scheduler progress heartbeats:** update `lastProgressAt` per claim batch and processed delivery so `/healthz` distinguishes a busy tick from a stalled loop (`apps/server/src/scheduler/health.ts`).

## 2. Retries and idempotency

- **Fingerprint only the canonical normalized request payload:** persist `create_fingerprint` from request fields alone (preserving omitted `listId` as `null`, never folding in mutable parent list or collection sort order) so retries survive edits, moves, and reordered inline arrays (`apps/server/src/tasks/service.ts`).
- **Resolve explicit client IDs before new-create validation and handle `23505` identically:** check membership-visible rows (including soft-deleted ones) first, and handle primary-key collisions through the same scoped helper: `200` on identical visible active retry, `409 id_conflict` on visible mismatch or deleted row, `404 not_found` on foreign ID — never `500` (`apps/server/src/tasks/service.ts`).
- **Deduplicate push sends per `(job_id, subscription_id)` and respect `handled_at`:** enforce `UNIQUE(job_id, subscription_id)`, never re-send terminal deliveries (`accepted`/`gone`/`failed`), and check `reminder_jobs.handled_at` under the job lock before minting action tokens or dispatching retries (`apps/server/src/scheduler/scheduler.ts`).
- **Make snooze idempotent with and without `jobId`:** lock root firings and walk `snoozed_from_job_id` chains with `FOR UPDATE`; return `200 already_handled` if the tail is an unfired pending snooze child, snooze the latest fired job (even when a newer future generation exists), and reject unfired sources with `409 not_fired` (`apps/server/src/tasks/service.ts`).
- **Consume OIDC login states atomically and reject replays with `400`:** consume `oidc_login_states` via `DELETE ... RETURNING` and fail any repeated, expired, or unknown callback with `400` (`apps/server/src/auth/login-states.ts`, `apps/server/src/auth/routes.ts`).
- **Consume notification action tokens atomically with idempotent replay:** consume `notification_action_tokens` via `UPDATE ... WHERE used_at IS NULL RETURNING`, invalidate sibling tokens of the same job, and replaying a previously used token returns `200 already_handled` (including after expiry) (`apps/server/src/push/action-tokens.ts`).

## 3. Transactions and state consistency

- **Mutate domain state and `reminder_jobs` in one transaction:** create, edit, delete, restore, complete, skip, undo, and profile time-zone changes must atomically cancel/regenerate pending jobs and mark non-terminal deliveries of cancelled/handled jobs `failed` (`apps/server/src/tasks/reminder-jobs.ts`).
- **Group cascade deletes by `delete_batch_id`, never timestamp equality:** two deletes in the same millisecond share a timestamp; restore must resurrect only subtasks carrying the parent's `delete_batch_id` (`apps/server/src/tasks/service.ts`).
- **Keep `task_completions` append-only and guard undo completely:** record `kind = 'reverted'` rows instead of mutating history, stamp undated subtasks of recurring parents with the parent's occurrence `(due_date, due_time)` so reopened children can complete across occurrences, and reject `undo` with `409 cannot_undo` if active subtasks were added, deleted, or modified since completion (`apps/server/src/tasks/service.ts`).
- **Restart recurring series only on genuine rule edits:** re-sending an equivalent canonical `rrule` and `repeatFrom`, or backdating `due_date`, must preserve `occurrence_count` (backdating only re-anchors `series_start`) (`apps/server/src/tasks/service.ts`).
- **Preserve original errors and FK history:** wrap `pg_advisory_unlock` in `try/catch` inside `finally` so disconnect errors never mask migration failures (`apps/server/src/db/migrate.ts`), and revoke `push_subscriptions` via `revoked_at` with a partial unique active-endpoint index rather than deleting rows (`apps/server/src/push/subscriptions.ts`).

## 4. Authorization and authentication

- **Scope list-owned queries by active `list_members` membership and push subscriptions by authenticated user:** for list-owned resources (reads, writes, `parentId` pre-lookups, hydration, and create ID collisions), require active `list_members` (`lists.deleted_at IS NULL`) and return `404` for foreign IDs (never `403`/`409`); scope push subscription reads and revocations to the authenticated user (`user_id`), even when two users share a list (`apps/server/src/tasks/service.ts`, `apps/server/src/push/subscriptions.ts`).
- **Validate OIDC `state` before side effects:** consume the browser-bound `state` first; never clear the transient `__Host-` login cookie or trust an IdP `error=` query param before state validation succeeds (`apps/server/src/auth/routes.ts`).
- **Mount session resolution on `/api/*` only:** `/auth/*` routes read cookies directly so a denied callback cannot bump timestamps on an existing session (`apps/server/src/app.ts`).
- **Re-validate `redirect_to` after URL normalization:** check `!url.pathname.startsWith('//')`, reject `\` and `/auth/*`, and verify `new URL(normalized, BASE)` is idempotent so dot segments (`/.//evil.example`, `/%2e%2e//evil.example`) cannot open-redirect (`apps/server/src/auth/redirect.ts`).
- **Fail closed on `groups` claims and CSRF:** query userinfo only when `groups` is absent (denying unauthorized or malformed `null`/object/mixed claims with `403` consumes the login state and creates no user, Inbox, membership, or session), and enforce `Origin === BRINKETASK_PUBLIC_URL` on all mutating routes (only `/api/v1/notification-actions` allows an absent `Origin`, still rejecting foreign origins) (`apps/server/src/auth/routes.ts`, `apps/server/src/http/origin.ts`).

## 5. Input validation and API contracts

- **Use `z.strictObject` with stable snake_case error codes:** reject unknown/misspelled keys (`unknown_field`) and mixed shapes (`invalid_reminder_shape`) without leaking raw Zod English text; keep response schemas decoupled from strict input validators so browser ICU skew cannot break reads (`packages/core/src/schemas.ts`, `packages/core/src/task-schemas.ts`, `packages/core/src/me.ts`).
- **Validate and lowercase UUIDs before dedup or hashing:** require `z.uuidv7()` on client-generated create IDs (generic `z.uuid()` on lookup/path params) and `.transform((v) => v.toLowerCase())` so mixed-case duplicates return `400`, never `404`/`500` (`packages/core/src/task-schemas.ts`).
- **Return `400` on malformed client input, never `500`:** guard JSON parsing, URL parsing, and inline duplicate checks before DB or provider calls.
- **Keep validation symmetric across overloads and lenient on stored data:** enforce strict per-frequency RRULE interval caps on both string and `ParsedRRule` inputs in `assertHasOccurrence`, validate `horizonYears` in `1..1000` before Temporal math, and keep `nextOccurrence` lenient (`mode: 'stored'`) so stored rules end cleanly instead of throwing (`packages/core/src/rrule.ts`, `packages/core/src/recurrence.ts`).
- **Validate IPs before stripping IPv6 `%zone` suffixes:** require `isIP(addr) === 6` before stripping `%...` and reject `%` in `BRINKETASK_TRUST_PROXY` so malformed hops never reach PostgreSQL `inet` (`apps/server/src/http/client-ip.ts`).

## 6. Time zones, DST, and clock handling

- **Never use `Date` or `Date.now()` for calendar math:** use Temporal civil dates/times in `packages/core` and inject fixed `InstantClock`s in tests (`packages/core/src/temporal.ts`, `apps/server/src/tasks/clock.ts`).
- **Normalize regional zones through one memoized IANA-primary validator:** map the versioned tzdata link table (`packages/core/src/zone-links.generated.ts`) and UTC aliases *before* Temporal/`Intl` validation; reject fixed offsets, `Etc/GMT±N`, and `SystemV/*`; return IANA primary IDs (`Asia/Kolkata`, `Europe/Kyiv`), never CLDR aliases (`packages/core/src/time-zone.ts`).
- **Compute civil dates before resolving instants:** timed "N days before" subtracts whole civil days before exact remaining minutes; Tomorrow snooze takes its civil date from `now` in the effective zone and falls back from `compatible` to `later` (then next day) on midnight rollbacks so the result is always strictly `> now` (`packages/core/src/dates.ts`, `packages/core/src/reminders.ts`).
- **Fast-skip long-overdue series with civil arithmetic:** avoid per-day instant resolution across years of overdue occurrences so synchronous API handlers stay sub-millisecond (`packages/core/src/recurrence.ts`).
- **Bound recurrence iteration to the inclusive civil `UNTIL` cutoff:** pass the inclusive `UNTIL` date into period iteration so recurrence terminates cleanly (`ended` / `until`) even when the final period has no matching date (`packages/core/src/rrule.ts`, `packages/core/src/recurrence.ts`).
- **Enforce the 1-hour overdue cutoff everywhere:** apply the discard threshold in both job claim/lease recovery and pre-send delivery preparation (`apps/server/src/scheduler/scheduler.ts`).

## 7. Secrets, logging, and error hygiene

- **Never log raw Drizzle or Postgres errors:** bound parameters (PKCE verifiers, nonces, states, token hashes) appear in driver messages; wrap sensitive DB calls in `dbOperation()` and log `summarizeError()` (`apps/server/src/db/errors.ts`, `apps/server/src/app.ts`).
- **Sanitize public error payloads:** `/healthz` and unhandled error responses return stable error codes only; detailed errors go to structured logs (`apps/server/src/app.ts`).
- **Never pass secrets in process `argv`:** read secrets via `jq --rawfile`, stdin (`curl --data-binary @-`), or `0600` files in `umask 077` temp dirs (`dev/testenv/lib.sh`, `dev/testenv/seed.sh`).
- **Redact test diagnostics and verify journal scans thoroughly:** never print cookie values, `Set-Cookie` headers, redirect query params, or tokens in assertion failures; scan VM journals for plaintext, Base64 Basic-auth, and URL-encoded forms of every secret (`nix/tests/nixos-login.nix`).
- **Centralize secret env names and treat empty strings as unset:** keep `apps/server/src/secret-variables.json` shared between server config and `nix/module.nix`, and validate paired env vars (`VAPID_*`) after trimming blanks (`apps/server/src/config.ts`).

## 8. Outbound HTTP and SSRF policy

- **Enforce HTTPS + public-IP pinning without static hostname allowlists:** resolve DNS, require every IP to be public (blocking private, loopback, link-local, CGNAT, multicast, IPv4-mapped IPv6, 6to4, Teredo, and `2001:db8::/32` + `3fff::/20` documentation prefixes), connect to the validated IP, refuse redirects, and cap payload size (`apps/server/src/push/outbound-policy.ts`).
- **Include DNS lookup inside the total send timeout:** start the deadline before resolution, race lookup against the timer, swallow late rejections, and pass only remaining budget to the transport (`apps/server/src/push/web-push-provider.ts`).
- **Validate all discovered OIDC endpoints under loopback HTTP:** when `allowInsecureRequests` is active for a loopback issuer, enforce `isSecureOrLoopback` on `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, and `jwks_uri` before caching (`apps/server/src/auth/oidc.ts`, `apps/server/src/http/secure-url.ts`).

## 9. Shell scripts error handling

- **Use strict mode and keep ShellCheck clean:** start scripts with `set -euo pipefail` + `shopt -s inherit_errexit` and verify with `nix build --no-link .#checks.x86_64-linux.shellcheck` (`dev/testenv/lib.sh`).
- **Never equate command failure with "absent":** distinguish exit `1` (missing) from other non-zero statuses (e.g., Podman `125`) via helpers like `podman_exists` before creating or overwriting state (`dev/testenv/lib.sh`).
- **Check prerequisites before mutating state and verify cleanup restores:** validate all secrets required by existing volumes before generating/rewriting files (`dev/testenv/up.sh`), and verify restored backups with `cmp` before deleting temp copies in traps (`dev/testenv/smoke.sh`).
- **Cache container image loads by archive path and image ID:** checking only a mutable tag can silently run another checkout's build (`dev/testenv/up.sh`).

## 10. Nix and NixOS modules

- **Keep secrets out of `/nix/store`:** type runtime secret-file options as `types.externalPath` (never `types.path`), reject `secret-variables.json` keys and reserved dedicated options in `services.brinketask.settings`, and assert both in `nix/tests/module-eval.nix` (`nix/module.nix`).
- **Deliver secret files via `LoadCredential`:** `DynamicUser` + `PrivateUsers` services cannot read root-owned `0400` sops-nix/agenix files directly; mount them through `serviceConfig.LoadCredential` and test with `0400` files and `PrivateUsers=yes` in `nix/tests/nixos.nix` (`nix/module.nix`).
- **Keep runtime closures minimal and checks in parity:** use `makeBinaryWrapper` so no shell enters `packages.brinketask` or the OCI image (`nix/package.nix`), align `nix/tests/quality.nix` filesets with local `pnpm lint`, run `nix fmt`, and pin GitHub Actions to full commit SHAs (`.github/workflows/ci.yml`).

## 11. Tests

- **Assert complete, exact state and counts:** verify full pending-job sets (e.g., `0` old / `2` next, unchanged pinned IDs, untouched second user) and exact row identity/timestamps — never `.not.toBeNull()` on an optional chain that passes on `undefined` (`apps/server/src/tasks/tasks.integration.test.ts`, `apps/server/src/scheduler/scheduler-push.integration.test.ts`).
- **Never pass vacuously:** do not silently return green on timeout or network errors (fail by default or use explicit opt-in `t.skip`), assert the *reason* for errors (code/log message, not HTTP status alone), and require positive traffic logs before asserting zero secret leaks (`nix/tests/nixos-login.nix`).
- **Make concurrency tests deterministic without sleep ordering:** coordinate via row locks + `pg_blocking_pids` (capturing the holder's backend PID) or promise hooks, and always release gates and `Promise.allSettled` in `finally` so errors are never hidden by timeouts (`apps/server/src/auth/auth.integration.test.ts`).
- **Verify fixes with negative controls and dual runtimes:** confirm new regression tests fail when the guard is reverted, and run `packages/core` tests on both Node 24 (polyfill) and Node 26 (native Temporal) when changing domain/time logic.
- **Test both `404` and `410` push revocation through a follow-up send:** verify that provider `404` and `410` responses each revoke the subscription and prevent another send on a subsequent send attempt (`apps/server/src/scheduler/scheduler-push.integration.test.ts`).

## 12. Docs and report hygiene

- **Sync binding docs in the same PR:** update `DATA-MODEL.md`, `DECISIONS.md`, `docs/api.md`, and `docs/deployment.md` whenever schema, API, or module behavior changes, and scope claims strictly to what is enforced and tested.
- **Keep reports accurate and durable:** paste command output verbatim, cite commit subjects (or update hashes after rebase), label superseded earlier sections as historical, and run `git diff --check` for trailing whitespace.
- **Zero leakage and frozen trees:** never commit secrets, internal IPs, hostnames, usernames, personal emails, absolute paths, or `file://` links; leave `research/` and `spikes/` untouched.

## Self-review against `docs/CONVENTIONS.md` before finishing

- [ ] Lock order holds (`users` → `folders` → `lists` → `tags` → parent task → target/child task → `reminder_jobs` → tokens → deliveries, with multi-row locks ordered `id ASC`); no `FOR SHARE` → `FOR UPDATE` upgrade; async lease/delivery updates fenced on status + attempt.
- [ ] Multi-query reads and create retries run in one `REPEATABLE READ READ ONLY` snapshot; create fingerprints depend only on normalized request fields; client IDs are lowercased UUIDv7 and never `500` on collision.
- [ ] List-owned queries (including pre-lookups and hydration) are scoped by active `list_members`, push subscription reads/revocations by the authenticated user, and foreign IDs return `404`; no OIDC bypass or pre-validation state/cookie side effects.
- [ ] Input schemas use `z.strictObject` + stable error codes; no `Date` calendar math; zones go through `normalizeRegionTimeZone`; DST/rollback/1 h cutoff cases covered with fixed clocks.
- [ ] No raw DB errors, secrets, cookie values, or tokens in logs, HTTP responses, `argv`, or test failure messages; outbound URLs/endpoints enforce SSRF + DNS-included timeouts.
- [ ] Nix secret options use `types.externalPath` + `LoadCredential` + `module-eval`/`nixos` tests; shell scripts pass `shellcheck` and distinguish exit `1` from command errors.
- [ ] Tests assert exact counts/state with negative controls and deterministic lock/hook coordination (no sleep ordering).
- [ ] Binding docs updated; `git diff --check` clean; diff scan confirms no secrets, internal IPs, hostnames, usernames, personal emails, absolute home paths, or `file://` links; `pnpm typecheck`, `pnpm lint`, `pnpm test` (with DB), and Nix checks verified.
