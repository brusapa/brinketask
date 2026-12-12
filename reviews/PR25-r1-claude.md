# Review of PR #25 by Claude Opus 5.5

## Summary

PR #25 builds the smart-lists backend from P1-T7. In `packages/core` it adds a pure classifier (`smart-lists.ts`), along with sort comparators and strict Zod response schemas. It adds the Today, Tomorrow, Next 7 Days, Completed and tag views in `apps/server/src/tasks/views.ts`, plus an optional `?sort=` parameter on those views and on `GET /lists/:id/tasks`. Migration `0005` adds three partial indexes. Docs, the `AGENTS.md` map and the NixOS migration count are updated.

I focused on time-zone civil-day classification, authorization and 404 scoping, pagination and sort stability, SQL correctness with index use, and the brief's acceptance criteria. I found no blocking or important defects:

- **Civil-day classification** follows SPEC §5.3 exactly:
  - Floating datetimes are resolved in the profile zone, using `compatible` disambiguation.
  - Pinned tasks go through `dueAt`, converted into the profile zone.
  - All-day tasks are overdue when the date is before today; timed tasks are overdue when their instant is strictly in the past.
  - "Now" comes from the injected clock. The zone comes from `users.time_zone`, never from the request.
- **The ±2-day SQL pre-filter is wide enough.** I checked it against every zone the runtime supports (below).
- **Completed-view keyset cursor is correct.** The order is `(completed_at DESC, source_rank DESC, entry_id DESC)`. Each branch's cursor predicate gives exactly the strict "after" set for both kinds of cursor (`c` and `t`).
  - Each branch has its own `LIMIT n+1` before the outer `LIMIT`, so pages are complete.
  - Deduplication works: a one-off task is skipped when a matching non-reverted completion row has the same `completed_at`. Subtasks completed via `completeSubtasks` (which write no completion row) are still included.
  - Skipping a non-recurring task is rejected upstream (`service.ts:1647`), so the "excludes skips" claim holds.
- **Scoping is correct.**
  - Smart views filter by the caller's `list_members` on non-deleted lists.
  - The tag view requires `tags.owner_id = caller` and returns 404 otherwise.
  - Parent references are filtered by membership as well.
  - The completed view's tag lookup is scoped by membership.

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **`manual` sort in cross-list views compares unrelated sort keys.** Files: `apps/server/src/tasks/views.ts:229` (also used by tomorrow, next7 and tag views) and `docs/api.md:62`.
   - Today, Tomorrow, Next 7 and the tag view mix tasks from different lists, and subtasks whose `sortKey` only ranks them among their siblings.
   - The default `manual` order is therefore deterministic but has no meaning to the user.
   - **Fix:** say in `docs/api.md` that `manual` in aggregate views is only a stable order, not a user-meaningful one. Or make `date` the default for smart lists and leave the decision to T8.

2. **The Completed item schema is looser than the other strict DTOs.** File: `packages/core/src/smart-lists.ts:372-374`.
   - `occurrenceDate`, `occurrenceTime` and `completedAt` are plain `z.string()`.
   - **Fix:** refine them with the existing validators: `isValidIsoPlainDateString` for the date, the time validator for the time, and an ISO-instant refinement for `completedAt`. The web client then gets the same guarantees as for `TaskDto`.

3. **The completions index is global, not per user.** Files: `apps/server/drizzle/0005_smart_lists_indexes.sql:1` and `apps/server/src/tasks/views.ts:472`.
   - The completions branch walks `task_completions_completed_at_id_idx` across all users and filters by membership through joins.
   - That is fine for single-user. Once there are several users, a user with few completions could end up scanning everyone else's.
   - The Today view's overdue pre-filter (`views.ts:197`) also has no lower bound and no row limit.
   - **Fix:** note this as a known follow-up in the report. Later options are a list-scoped path (e.g. a lateral join per accessible list on `(task_id, completed_at)`) or denormalising `list_id` into `task_completions`. Consider a sanity limit on overdue rows.

4. **One bad stored zone breaks the whole view.** File: `apps/server/src/tasks/views.ts:205` (and the matching loops).
   - `classifyTaskForSmartList` throws `RecurrenceValidationError` if a stored pinned zone stops normalising, for example after a tzdata link removal.
   - Because it throws mid-loop, one such row turns the whole view into a 500.
   - **Fix:** catch the error per row, log it, and skip that row (or treat it as floating), so one bad record can't blank Today.

5. **The diff is slightly over the brief's size guideline.** Excluding tests, snapshot JSON and Markdown, it is about 1,167 lines against the brief's "< ~1000". It is cohesive and splitting it wouldn't help; mention it in the report's deviations section.

## Acceptance criteria check

| Criterion | Status |
| --- | --- |
| Pure core classifier `{bucket, civilDay}`, no `Date`, injected `Temporal.Instant` | ✅ `smart-lists.ts` |
| Table-driven tests: DST gap/overlap, midnight, pinned ≠ profile in both directions, zone change, all-day vs timed, overdue earlier today | ✅ `smart-lists.test.ts` (33 tests) |
| `today` / `tomorrow` / `next7` (7 entries, empty days) / `completed` / `tags/:id/tasks` endpoints | ✅ `routes.ts`, `views.ts` |
| Open-only; recurring tasks by current occurrence; subtasks with own date plus `parent {id,title}`; undated subtasks excluded | ✅ |
| `?sort=manual\|date\|priority` on all list endpoints plus `/lists/:id/tasks`, `id` tie-break, documented | ✅ (see MINOR 1) |
| SQL pre-filter widened, justified in report; pinned edge cases correct | ✅ ±2 days, verified below |
| Strict Zod schemas, stable error codes (`invalid_sort`, `invalid_cursor`, `invalid_limit`, `not_found`) | ✅ (see MINOR 2) |
| DB tests: buckets, subtasks, pinned boundary, zone change, completed N+M with paging, tag, sort, soft-delete, two-user isolation on every endpoint | ✅ `views.integration.test.ts` |
| Index map in report; migration `0005`; `nixos.nix` count updated to 6 | ✅ |
| `docs/api.md`, `AGENTS.md` map, report with CONVENTIONS self-review | ✅ |

## What I verified

- I read the full `git diff origin/main...HEAD`: `smart-lists.ts`, `views.ts`, the `routes.ts` and `service.ts` changes, migration and schema, docs, and the integration test structure. I also cross-checked how `service.ts` writes completions:
  - non-recurring tasks always insert a completion row;
  - `completeSubtasks` inserts none;
  - skip is rejected for non-recurring tasks;
  - undo inserts a `reverted` row.
- `nix develop -c pnpm --filter @brinketask/core exec vitest run src/smart-lists.test.ts` → **1 file, 33 tests passed.**
- **Padding check:** a standalone Node script went through all 418 runtime-supported zones. The extreme offsets are `Pacific/Midway` (−11) and `Pacific/Kiritimati` (+14). Converting wall-clock times at day edges between the two shifts the civil date by at most **2 days**, for example 2026-01-15 00:00 Kiritimati → 2026-01-13 Midway. `PINNED_DATE_PADDING_DAYS = 2` is enough.
- I read the cursor predicates against the outer `ORDER BY` for both cursor kinds; they match the strict keyset successor in each case.
- `.review-evidence.md` shows the `quality` Nix check (typecheck, lint, unit plus Postgres integration tests, build) and `drizzle-kit check` passing. Following the verification policy, I did not re-run the full suite.

VERDICT: APPROVE
