# Review of PR #52 by Claude Opus 5.5

## Summary

This PR adds `GET /api/v1/counts` (`apps/server/src/tasks/counts.ts`), a strict shared `CountsResponse` Zod schema in `packages/core`, a typed `api.counts()` web client, docs in `docs/api.md`, and integration tests for parity, DST and isolation. It adds no migration, no schema change and no dependencies.

I compared every count against its view endpoint line by line and found no correctness or authorization problems:

- **Today, Tomorrow and Next 7.** One candidate query fetches open, non-deleted, dated tasks from accessible lists, up to `today+6+PINNED_DATE_PADDING_DAYS`, with no lower bound. Each row is classified once through the shared `classifyRowSafely`.
  - The candidate set is a superset of what each view fetches. Classification is deterministic, so the buckets match: Today = `overdue|today`, Tomorrow = `tomorrow`, Next 7 = `isCivilDayInNext7Days`.
  - The views' 2-day padding argument (2 days on each side) also covers the missing lower bound.
  - Recurring tasks are classified by their stored current occurrence (`dueDate`/`dueAt`), the same way the views do it.
- **Subtask/parent visibility.** The views drop subtasks in `hydrateViewTasks` when the parent is not active or its list is not accessible. The counts do this in SQL: a `LEFT JOIN` on the parent with `deleted_at IS NULL`, plus `parent_id IS NULL OR parent.id IS NOT NULL`. The parent's list is not checked separately, but that is safe: the composite FK `(parent_id, list_id) → tasks(id, list_id)` in DATA-MODEL.md guarantees a subtask is in its parent's list, which the query already requires to be accessible.
- **Lists and Inbox.** These match `listOpenTasksInList`: open, top-level, non-deleted tasks, grouped per accessible list. Empty lists report 0. Inbox is the caller-owned list with `kind = 'inbox'`.
- **Tags.** These match `listTagTasks`: tags the caller owns and has not deleted; open, non-deleted tasks and subtasks; list access through `inArray(accessibleListIds)`, which is equivalent to joining `list_members` and `lists`; and the same parent rule.
- **Authorization and isolation.** Lists come only from `list_members` for the caller with `lists.deleted_at IS NULL`; tags only from `owner_id = caller` and not deleted. Another user's IDs never appear as keys. The endpoint is also in the exhaustive isolation route table.
- **Performance.** It uses a constant 6 queries (profile zone; lists and tags; list aggregate, tag aggregate and smart candidates) in one `REPEATABLE READ READ ONLY` transaction. The smart query selects only the 6 date columns, and nothing is hydrated. There is no N+1.
- **Brief compliance.**

  | Brief requirement | Status |
  | --- | --- |
  | Response shape, no Completed count | Met |
  | Helpers reused rather than reimplemented | Met (`classifyRowSafely`, `readUserTimeZone`, `loadAccessibleLists`/`loadAccessibleListIds`, `PINNED_DATE_PADDING_DAYS`) |
  | Core schema | Met |
  | Web client, no UI changes | Met |
  | Docs | Met |
  | Tests: every key compared with its endpoint, DST, invalid stored task/profile zone, deleted tasks/lists/tags, other user, 401, empty account | Met |
  | REPORT with coverage table | Met |
  | Conventional Commits | Met |
  | Size under ~600 non-test lines | Met (about 255) |

## Findings

### BLOCKING

None.

### IMPORTANT

None.

### MINOR

1. **Parent-visibility rule depends on an unstated invariant.** `apps/server/src/tasks/counts.ts:104` and `:129`: the parent `LEFT JOIN` only checks `deleted_at`, while `hydrateViewTasks` also checks that the parent's list is accessible. This is correct only because of the same-list FK invariant. If that invariant ever changed (for example, cross-list subtasks), counts and views would silently drift apart.
   - **Fix:** add a one-line comment citing the DATA-MODEL invariant, or factor out an "active parent" predicate that both `views.ts` and `counts.ts` use.
2. **Two import paths for the same client function.** `apps/web/src/api/views.ts:41` re-exports `counts` from `./tasks`, and the test asserts the two are identical.
   - **Fix:** keep a single home (either `views.ts` or `tasks.ts`) so T22a has one obvious import.
3. **Redundant conversion.** `apps/server/src/tasks/counts.ts`: `Number(row.count)` is redundant because the SQL already casts with `COUNT(*)::int` (typed `sql<number>`).
   - **Fix:** drop one of the two. This is cosmetic.
4. **Long docs table cell.** `docs/api.md`: the `/api/v1/counts` cell is a single very long paragraph.
   - **Fix:** move the per-key parity rules into a short bullet list under the table to make it easier to read.

## What I verified

- Read `git diff origin/main...HEAD` in full.
- Cross-checked the counts logic against `listTodayView`, `listTomorrowView`, `listNext7View`, `listTagTasks`, `hydrateViewTasks`, `listOpenTasksInList` and `hydrateTasks`.
- Confirmed the subtask same-list invariant in `DATA-MODEL.md` (composite FK `(parent_id, list_id)`).
- Ran the targeted integration tests against a throwaway private-socket PostgreSQL (inside `nix develop`):
  - `vitest run src/tasks/counts.integration.test.ts src/isolation.integration.test.ts` → 2 files, **9/9 passed**.
- Ran `pnpm --filter @brinketask/web exec vitest run src/api/views.test.ts` → **4/4 passed**.
- `git diff --check origin/main...HEAD` → clean.
- `git diff --name-only` → no drizzle migrations, `schema.ts`, `package.json` or lockfile changes.
- Checked `.review-evidence.md`: the orchestrator reports the full quality check passed, and its greps for internal IPs, absolute paths and `file://` links found nothing.
- Per policy, I did not run the full suite, `nix flake check`, smoke or e2e.

VERDICT: APPROVE
