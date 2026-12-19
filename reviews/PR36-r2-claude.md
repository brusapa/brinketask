# Review round 2 of PR #36 by Claude Opus 5.5

## Scope

This round covers the 7 commits from `122f09c` (the r1 reviews commit) to `52a6daf`:
- `2e9f2c1` — migration 0008
- `67d82c7` — action tokens
- `927cb23` — report
- `a2ec663` — Service Worker
- `7436be0` — tests
- `8f9ef74` and `52a6daf` — docs and the REPORT

I did not re-review unchanged code from round 1.

## Part 1: Status of previous findings and brief items

| # | Finding / brief item | Status | Evidence |
| --- | --- | --- | --- |
| GPT I-1 / Claude m-4 | A retry replaced the earlier attempt's token | **Resolved** | <ul><li>`issueActionTokenInTx` no longer deletes the earlier unused token (`apps/server/src/push/action-tokens.ts:46-70`).</li><li>The partial unique index is gone from 0008 (edited in place), from `schema.ts`, from the snapshot, from the db index lists and from `nix/tests/nixos.nix`.</li><li>Using any token invalidates every unused token of the job (`invalidateSiblings`, keyed on `job_id`). That is a superset of the brief's "siblings of that delivery".</li><li>Tokens are still stored as hashes only.</li><li>Test `scheduler-push.integration.test.ts:2756`: attempt 1 gets a 503, the retry gets a 400, and attempt 1's token still records a click and completes the task. Afterwards the attempt-2 token and devB's token both return `already_handled`. The migration count in `nixos.nix` is unchanged at 9.</li></ul> |
| GPT I-2 | Cancelled jobs affected the SLA | **Resolved** | <ul><li>Both `within_60s_count` and `eligible_count` now use `FILTER (WHERE wj.status <> 'cancelled')` (`report.ts:218-242`).</li><li>The delivery counts are not filtered, so history is kept.</li><li>Test `notification-report.integration.test.ts:708` uses three cancelled two-device jobs (slow accepted, fast accepted, 503) next to a cancelled sibling. It expects `slaMet: true` with 1/1 and keeps `accepted`/`failed`.</li></ul> |
| GPT I-3 | A later action hid an earlier body click | **Resolved** | <ul><li>New `actioned_at` column (migration 0008 plus `schema.ts:510`).</li><li>Actions now write `actioned_at`/`action` and no longer touch `clicked_at` (`action-tokens.ts:223-231`).</li><li>The report uses `BOOL_OR(d.clicked_at IS NOT NULL)` (`report.ts:193`).</li><li>Test `:883` covers both orders on the same delivery.</li><li>The migration backfill moves existing `clicked_at` values to `actioned_at` where `action IS NOT NULL`. The upgrade test checks this (`db.integration.test.ts`).</li></ul> |
| GPT I-4 | A failed navigation still counted as an app open | **Resolved** | <ul><li>`handleClick` now awaits `deps.open(url)` and returns early if it rejects. It calls `close()` and then the best-effort telemetry POST only after navigation succeeds (`apps/web/src/sw/logic.ts:61-80`).</li><li>`worker.ts` `open()` throws when `openWindow` returns null, so a failed navigation does reject.</li><li>Tests for the deferred-open order and for rejected navigation are at `logic.test.ts:103-148`. I ran them: 25/25 passed.</li></ul> |
| Claude I-1 | Expired deliveries in `done` jobs were not counted; count units undocumented | **Resolved** | <ul><li>`expiredDeliveries` is now in `counts` and in `daily`, in the core schema, in `report.ts` and in `docs/api.md`.</li><li>The units (job vs delivery) are documented in the core schema JSDoc (`push-schemas.ts:252-340`) and in `docs/api.md`.</li><li>Tests: the mixed-set fixture J11 in the main test (`:430`, expects `expiredDeliveries: 1`) and a dedicated test at `:828`.</li></ul> |
| Claude m-5 | A job can count as both clicked and actioned | **Resolved** | Stated in `docs/api.md`, in the schema JSDoc and in the `report.ts` header comment. |
| GPT m-1 | Out-of-range dates caused a PostgreSQL error | **Resolved** | <ul><li>The resolved UTC bounds are checked against `0001-01-01T00:00Z` and `9999-12-31T23:59:59.999999Z`; values outside give `400 invalid_date_range` (`report.ts:141-148`).</li><li>Tests (`:1419-1445`) cover both ends, including bounds derived from a `to`-only request and an upper bound past year 9999 caused by the `America/New_York` offset.</li></ul> |
| Claude m-2 | Stale actions were counted as actioned | **Resolved** | <ul><li>The stale path now calls only `invalidateSiblings()` (`action-tokens.ts:249`).</li><li>Test `scheduler-push.integration.test.ts:668` checks that `action`, `actioned_at` and `clicked_at` are all null, and that the sibling token returns `already_handled`.</li></ul> |
| Claude m-3 | Two time-zone databases decide the civil days | **Deferred as instructed** (partly) | <ul><li>There is a code comment (`report.ts:154-156`) and a note in the REPORT.</li><li>Issue #14 has no comment about it yet; `gh issue view 14 --comments` shows none. See new finding 1.</li></ul> |

## Part 2: New findings in the r1→r2 changes

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **The deferral was never written on issue #14** (`apps/server/src/push/report.ts:154`)
   - The code comment says the tzdata skew between ICU and PostgreSQL, and the unknown-zone 500, "stay tracked in issue #14".
   - The issue itself has no comment saying so, so the follow-up could get lost.
   - **Fix:** before merging, the orchestrator (or the implementer, if allowed to post) should add a short comment to issue #14 that describes both items.

2. **Latency percentiles still include cancelled jobs** (`apps/server/src/push/report.ts:251-268`)
   - The SLA sums now leave out cancelled jobs, but `sampleCount`, `p50Ms`, `p95Ms` and `maxMs` still include accepted deliveries of cancelled jobs.
   - With a cancelled 90 s acceptance next to a passing SLA, a reader sees `maxMs = 90000` with `slaMet: true`.
   - This can be defended as historical latency, but it is not documented.
   - **Fix:** either add `AND j.status <> 'cancelled'` to the latency query, or state in `docs/api.md` that the percentiles cover every accepted delivery, including those of cancelled jobs.

3. **The range-error docs blame the wrong limit** (`docs/api.md`, report row; `report.ts:19-20`)
   - The docs call `0001-01-01..9999-12-31` "PostgreSQL's supported `timestamptz` range".
   - PostgreSQL actually accepts 4713 BC to 294276 AD. The real limit is that `Temporal.Instant#toString()` produces year-0, negative-year and `+0YYYYY` strings that PostgreSQL rejects.
   - The behaviour is correct and conservative; only the wording is off.
   - **Fix:** describe it as "the range the server can serialize to PostgreSQL (years 0001–9999 UTC)".

4. **The backfill keeps legacy stale actions as "actioned"** (migration `0008`, `UPDATE … WHERE action IS NOT NULL`)
   - Before 0008, the stale path also wrote `action`. Those historical rows now get `actioned_at` and count as actioned.
   - Pre-0008 data cannot tell stale actions from applied ones, and the effect is limited to history.
   - **Fix:** no code change needed. Optionally add one line to the REPORT or `DATA-MODEL.md` saying that pre-0008 `actioned` history may include stale actions.

5. **A weak hash-only assertion in a test** (`scheduler-push.integration.test.ts`, the `storedTokens.every(t => t.token_hash !== attemptNToken)` check)
   - It only proves the raw token is not stored as-is.
   - **Fix (optional):** also assert `token_hash === sha256base64url(attempt1Token)` for one row.

### Other things I checked and found correct

- No code relied on the dropped unique index (no `ON CONFLICT` on `delivery_id`).
- The scheduler's check for a used token per delivery (`scheduler.ts:655`) still works when several tokens exist per delivery. Once any token of the job is used, all are invalidated, and retries stop with `job_handled`.
- `recordNotificationClick` is not affected by having several tokens per delivery: it is idempotent through `clicked_at`, and an expired token gives 401 only when the delivery has not been clicked.
- With several tokens per delivery, unused token rows grow at most to `max_attempts` per delivery. The existing purge removes them on expiry, and the docs mention this.
- The report's `expired` CASE (+1 only when a job has zero deliveries) does not double-count against `expired_deliveries`.

## What I verified

- I read the brief and both r1 reviews, and diffed `122f09c..HEAD` across every changed source, test, migration, schema, doc and Nix file.
- `.review-evidence.md`: the orchestrator's quality check at head `52a6daf` passed (typecheck, lint, unit and PostgreSQL integration tests, build), `git diff --check` was clean, and the `nixos.nix` migration count is 9. Following the policy, I did not rerun the full suite, `nix flake check`, smoke or e2e.
- `drizzle-kit check`: "Everything's fine".
- `vitest run src/sw/logic.test.ts` (web): 25/25 passed.
- `git diff --check origin/main...HEAD`: clean.
- `gh issue view 14 --comments`: no comment about the tzdata or unknown-zone deferral (finding 1).
- The commits follow Conventional Commits, and the tracked tree is clean.

VERDICT: APPROVE
