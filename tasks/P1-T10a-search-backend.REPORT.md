# P1-T10a: Search backend (Postgres FTS + trigram) — Report

Branch: `p1/search-backend`

## What was built

1. **Migration (`0006_search_indexes.sql`)**
   - `pg_trgm`, `tasks.search_vector` (`GENERATED ALWAYS AS (setweight(to_tsvector('simple', coalesce("title", '')), 'A') || setweight(to_tsvector('simple', coalesce("description", '')), 'B')) STORED NOT NULL`), `tasks_search_vector_idx` (GIN), and `tasks_title_trgm_idx` (GIN with `gin_trgm_ops`) already existed from `0002_tasks_and_reminders.sql` and were skipped cleanly.
   - Added a partial trigram GIN index `checklist_items_text_trgm_idx` on `checklist_items(text gin_trgm_ops) WHERE deleted_at IS NULL` in `apps/server/src/db/schema.ts` and generated Drizzle migration `apps/server/drizzle/0006_search_indexes.sql` (plus updated `apps/server/drizzle/meta/`).
   - Updated migration count assertions (`6` -> `7`) and index checks in `apps/server/src/db/db.integration.test.ts` and `nix/tests/nixos.nix`, and documented the index in `DATA-MODEL.md`.

2. **Shared strict Zod schemas (`packages/core/src/search-schemas.ts`)**
   - Exported from `@brinketask/core`:
     - `DEFAULT_SEARCH_LIMIT` (`20`), `MAX_SEARCH_LIMIT` (`50`), `MAX_SEARCH_QUERY_LENGTH` (`200`).
     - `searchQueryTextSchema`: rejects non-strings and NUL bytes (`invalid_query`), trims, requires `1..200` chars (`empty_query` / `query_too_long`).
     - `searchLimitSchema`: integer `1..50` (`invalid_limit`).
     - `searchQueryInputSchema`: `z.strictObject` (`unknown_field` on unrecognized keys) for `{ q, cursor?, limit }`.
     - `searchListRefSchema` (`{ id, name }`), `searchResultTaskSchema` (extends `viewTaskResponseSchema` with `list: searchListRefSchema`), and `searchResponseSchema` (`{ items, nextCursor }`).
   - Added unit tests in `packages/core/src/search-schemas.test.ts`.

3. **Search service & endpoint (`apps/server/src/tasks/search.ts`, `apps/server/src/tasks/routes.ts`)**
   - Added `GET /api/v1/search?q=&cursor=&limit=` returning `200 { items, nextCursor }` with `Cache-Control: no-store`, `401 { error: 'unauthenticated' }` when unauthenticated, and `400` with stable snake_case error codes (`empty_query`, `query_too_long`, `invalid_query`, `invalid_limit`, `invalid_cursor`) on invalid input.
   - Runs in a single `REPEATABLE READ READ ONLY` transaction: candidate matching, membership/soft-delete filtering, task loading, and `hydrateTasks` all observe one consistent snapshot.
   - Scopes strictly by active `list_members` membership (`lists.deleted_at IS NULL`), returns both `open` and `completed` tasks, and excludes soft-deleted tasks, soft-deleted subtasks (or subtasks whose parent is soft-deleted), soft-deleted checklist items, and tasks in soft-deleted lists.
   - Escapes `%`, `_`, and `\` via `escapeLikePattern` with `ESCAPE '\'` for all `ILIKE` predicates.
   - Encodes keyset pagination cursors as base64url JSON `{ v: 1, tier, r, u, id }` preserving 6-digit UTC microsecond precision (`YYYY-MM-DD"T"HH24:MI:SS.US"Z"`), validated strictly before querying.

4. **Tests & docs**
   - Added real-Postgres integration suite `apps/server/src/tasks/search.integration.test.ts` covering title/description/checklist matches, trigram substrings, open and completed tasks, list/date/parent refs, deterministic ranking and tie-breaking, accents and case (`café` / `CAFÉ` vs `cafe`), special characters `% _ \ ' "`, strict two-user isolation (including checklist-only matches), soft-deleted tasks/checklists/lists, keyset cursor pagination without duplicates or gaps under concurrent inserts (including microsecond timestamps and equal-timestamp `id DESC` tie-breaks), and 400/401 validation.
   - Updated `nix/tests/quality.nix` to initialize its throwaway PostgreSQL cluster with `--encoding=UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8` so sandboxed Unicode case-folding and `simple` FTS tokenization match UTF-8 deployments.
   - Documented `GET /api/v1/search` in `docs/api.md` and updated the subsystem map in `AGENTS.md`.

## Decisions

### Text search configuration (`simple`) & accents
- Kept PostgreSQL's `simple` text search configuration (already used by `tasks.search_vector` from migration `0002`). BrinkeTask's UI language is configurable and task titles/descriptions mix languages (e.g., English and Spanish); language-specific stemmers drop stopwords and mangle mixed-language words.
- Under `simple` with a UTF-8 locale (`en_US.UTF-8` or PG 18 builtin `C.UTF-8`), matching is **case-insensitive and accent-preserving**: `CAFÉ` matches `café` and `Café`, while unaccented `cafe` matches `cafe`/`CAFE` and does not match `café`.
- `unaccent` was intentionally not added because PostgreSQL's `unaccent()` function is `STABLE` (not `IMMUTABLE`), so it cannot be referenced directly inside a `GENERATED ALWAYS AS (...) STORED` column expression without custom `IMMUTABLE` wrapper functions, a full column rebuild, and parallel normalized trigram indexes.

### Query structure & index utilization
- Putting `OR EXISTS (SELECT 1 FROM checklist_items ...)` directly in the `WHERE` clause on `tasks` prevents PostgreSQL from combining the checklist lookup with `tasks_search_vector_idx` and `tasks_title_trgm_idx`, forcing a sequential scan over `tasks`.
- Instead, the query computes candidate IDs via a `UNION` of three indexed branches:
  1. `tasks` matching `search_vector @@ websearch_to_tsquery('simple', $q)` (`tasks_search_vector_idx`);
  2. `tasks` matching `title ILIKE '%<escaped>%' ESCAPE '\'` (`tasks_title_trgm_idx`);
  3. `checklist_items` matching `deleted_at IS NULL AND text ILIKE '%<escaped>%' ESCAPE '\'` (`checklist_items_text_trgm_idx`).
- Candidate IDs are then joined back to `tasks`, `lists`, `list_members`, and optional parent `tasks` via primary-key index scans with strict `lm.user_id = $userId`, `l.deleted_at IS NULL`, `t.deleted_at IS NULL`, and `(t.parent_id IS NULL OR p.id IS NOT NULL)` filtering.
- Note on short (1–2 character) queries: `pg_trgm` requires at least 3 characters to extract trigrams for `ILIKE '%...%'`, so 1–2 character queries still use `tasks_search_vector_idx` for FTS and fall back to scanning for `ILIKE`; typical queries (>= 3 characters) use all three GIN indexes with zero sequential scans on `tasks` or `checklist_items`.

### Deterministic ranking & cursor stability
- Results are ordered by `(title_tier DESC, fts_rank DESC, updated_at DESC, id DESC)`:
  - `title_tier`: `2` for exact case-insensitive title match, `1` for prefix title match, `0` otherwise.
  - `fts_rank`: `LEAST(ROUND(ts_rank(search_vector, websearch_to_tsquery('simple', $q))::numeric * 1000000)::bigint, 9007199254740991::bigint)` when the task matches FTS, else `0`. Scaling `float4` `ts_rank` to exact integer micro-units eliminates floating-point JSON/SQL round-trip drift in keyset comparisons.
  - `updated_at DESC` (with microsecond cursor formatting) and `id DESC` form a strict total order, enabling a single tuple keyset predicate `(title_tier, fts_rank, updated_at, id) < (...)` that never duplicates or skips rows under concurrent inserts.

## EXPLAIN output (6,000 seeded tasks + 6,000 checklist items)

Seeded a throwaway PostgreSQL 18.7 database (migrated through `0006_search_indexes.sql`) with 6,000 tasks (5,000 owned by Alice across 2 lists + 1,000 owned by Bob) and 6,000 checklist items, ran `VACUUM ANALYZE`, and executed `EXPLAIN (ANALYZE, BUFFERS)` for the main search query (`q = 'invoice'`, `limit = 20` -> `LIMIT 21`):

```text
 Limit  (cost=282.10..282.13 rows=10 width=157) (actual time=0.210..0.213 rows=12.00 loops=1)
   Buffers: shared hit=88
   ->  Sort  (cost=282.10..282.13 rows=10 width=157) (actual time=0.209..0.211 rows=12.00 loops=1)
         Sort Key: (CASE WHEN (t.title ~~* 'invoice'::text) THEN 2 WHEN (t.title ~~* 'invoice%'::text) THEN 1 ELSE 0 END) DESC, (CASE WHEN (t.search_vector @@ '''invoice'''::tsquery) THEN LEAST((round(((ts_rank(t.search_vector, '''invoice'''::tsquery))::numeric * '1000000'::numeric), 0))::bigint, '9007199254740991'::bigint) ELSE '0'::bigint END) DESC, t.updated_at DESC, t.id DESC
         Sort Method: quicksort  Memory: 26kB
         Buffers: shared hit=88
         ->  Nested Loop Left Join  (cost=161.52..281.94 rows=10 width=157) (actual time=0.122..0.198 rows=12.00 loops=1)
               Filter: ((t.parent_id IS NULL) OR (p.id IS NOT NULL))
               Buffers: shared hit=85
               ->  Nested Loop  (cost=161.24..276.17 rows=10 width=322) (actual time=0.071..0.110 rows=12.00 loops=1)
                     Join Filter: (l.id = t.list_id)
                     Rows Removed by Join Filter: 14
                     Buffers: shared hit=85
                     ->  Nested Loop  (cost=0.00..2.14 rows=2 width=37) (actual time=0.008..0.011 rows=2.00 loops=1)
                           Join Filter: (l.id = lm.list_id)
                           Rows Removed by Join Filter: 1
                           Buffers: shared hit=2
                           ->  Seq Scan on list_members lm  (cost=0.00..1.04 rows=2 width=16) (actual time=0.003..0.004 rows=2.00 loops=1)
                                 Filter: (user_id = '01950000-0000-7000-8000-000000000001'::uuid)
                                 Rows Removed by Filter: 1
                                 Buffers: shared hit=1
                           ->  Materialize  (cost=0.00..1.04 rows=3 width=21) (actual time=0.002..0.002 rows=1.50 loops=2)
                                 Storage: Memory  Maximum Storage: 17kB
                                 Buffers: shared hit=1
                                 ->  Seq Scan on lists l  (cost=0.00..1.03 rows=3 width=21) (actual time=0.002..0.003 rows=2.00 loops=1)
                                       Filter: (deleted_at IS NULL)
                                       Buffers: shared hit=1
                     ->  Materialize  (cost=161.24..273.61 rows=15 width=317) (actual time=0.031..0.047 rows=13.00 loops=2)
                           Storage: Memory  Maximum Storage: 20kB
                           Buffers: shared hit=83
                           ->  Nested Loop  (cost=161.24..273.54 rows=15 width=317) (actual time=0.061..0.089 rows=13.00 loops=1)
                                 Buffers: shared hit=83
                                 ->  Unique  (cost=160.96..161.03 rows=15 width=16) (actual time=0.056..0.061 rows=13.00 loops=1)
                                       Buffers: shared hit=44
                                       ->  Sort  (cost=160.96..161.00 rows=15 width=16) (actual time=0.055..0.057 rows=21.00 loops=1)
                                             Sort Key: t_1.id
                                             Sort Method: quicksort  Memory: 25kB
                                             Buffers: shared hit=44
                                             ->  Append  (cost=12.88..160.67 rows=15 width=16) (actual time=0.012..0.051 rows=21.00 loops=1)
                                                   Buffers: shared hit=44
                                                   ->  Bitmap Heap Scan on tasks t_1  (cost=12.88..51.02 rows=11 width=16) (actual time=0.011..0.019 rows=11.00 loops=1)
                                                         Recheck Cond: (search_vector @@ '''invoice'''::tsquery)
                                                         Filter: (deleted_at IS NULL)
                                                         Heap Blocks: exact=10
                                                         Buffers: shared hit=13
                                                         ->  Bitmap Index Scan on tasks_search_vector_idx  (cost=0.00..12.87 rows=11 width=0) (actual time=0.007..0.007 rows=11.00 loops=1)
                                                               Index Cond: (search_vector @@ '''invoice'''::tsquery)
                                                               Index Searches: 1
                                                               Buffers: shared hit=3
                                                   ->  Bitmap Heap Scan on tasks t_2  (cost=47.54..51.55 rows=1 width=16) (actual time=0.012..0.020 rows=8.00 loops=1)
                                                         Recheck Cond: (title ~~* '%invoice%'::text)
                                                         Filter: (deleted_at IS NULL)
                                                         Heap Blocks: exact=7
                                                         Buffers: shared hit=18
                                                         ->  Bitmap Index Scan on tasks_title_trgm_idx  (cost=0.00..47.54 rows=1 width=0) (actual time=0.009..0.009 rows=8.00 loops=1)
                                                               Index Cond: (title ~~* '%invoice%'::text)
                                                               Index Searches: 1
                                                               Buffers: shared hit=11
                                                   ->  Bitmap Heap Scan on checklist_items ci  (cost=47.55..58.01 rows=3 width=16) (actual time=0.008..0.010 rows=2.00 loops=1)
                                                         Recheck Cond: ((text ~~* '%invoice%'::text) AND (deleted_at IS NULL))
                                                         Heap Blocks: exact=2
                                                         Buffers: shared hit=13
                                                         ->  Bitmap Index Scan on checklist_items_text_trgm_idx  (cost=0.00..47.55 rows=3 width=0) (actual time=0.005..0.005 rows=2.00 loops=1)
                                                               Index Cond: (text ~~* '%invoice%'::text)
                                                               Index Searches: 1
                                                               Buffers: shared hit=11
                                 ->  Index Scan using tasks_pkey on tasks t  (cost=0.28..7.50 rows=1 width=317) (actual time=0.002..0.002 rows=1.00 loops=13)
                                       Index Cond: (id = t_1.id)
                                       Filter: (deleted_at IS NULL)
                                       Index Searches: 13
                                       Buffers: shared hit=39
               ->  Index Scan using tasks_pkey on tasks p  (cost=0.28..0.54 rows=1 width=68) (actual time=0.000..0.000 rows=0.00 loops=12)
                     Index Cond: (id = t.parent_id)
                     Filter: (deleted_at IS NULL)
                     Index Searches: 0
 Planning:
   Buffers: shared hit=305
 Planning Time: 1.310 ms
 Execution Time: 0.263 ms
```

Zero sequential scans on `tasks` or `checklist_items`; all three GIN indexes (`tasks_search_vector_idx`, `tasks_title_trgm_idx`, `checklist_items_text_trgm_idx`) plus primary-key index scans (`tasks_pkey`) are used, completing in `0.263 ms` (and `0.108 ms` for a trigram-only substring query `q = 'quart'`).

## Verification commands and results

All commands were run in `nix develop` (Node 24.22.3, pnpm 12.9.0, PostgreSQL 18.7) or via `nix flake check`:

| Command | Result |
| --- | --- |
| `pnpm typecheck` | Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`) |
| `pnpm lint` (`eslint . && prettier --check .`) | Pass |
| `pnpm -r test` (with throwaway PostgreSQL `BRINKETASK_TEST_DATABASE_URL`) | Pass: `@brinketask/core` 13 files / 464 tests; `@brinketask/web` 11 files / 212 tests; `@brinketask/server` 23 files / 370 tests |
| `pnpm build` | Pass (`core`, `server`, `web`) |
| `pnpm --filter @brinketask/server exec drizzle-kit check` | Pass (`Everything's fine`) |
| `nix fmt -- --fail-on-change` | Pass (10 files, 0 changed) |
| `nix flake check --no-write-lock-file -L` | Pass (`all checks passed!` covering `brinketask`, `quality`, `format`, `shellcheck`, `module-eval`, `nixos`, `nixos-login`; first attempt hit a known transient Node SIGSEGV in an unrelated web test worker `apps/web/src/accessibility.test.tsx`, immediate retry passed cleanly) |
| `git diff --check` | Pass (clean) |

## Self-review against `docs/CONVENTIONS.md`

- **§1 Concurrency & snapshots:** `searchTasks` runs in a single `REPEATABLE READ READ ONLY` transaction covering the ranked search query, `tasks` fetch, and `hydrateTasks`; no locks acquired.
- **§4 Auth & authorization:** `GET /api/v1/search` requires authentication (`401 unauthenticated`), sets `Cache-Control: no-store`, and filters every query (ranked search, task fetch, and hydration) by active `list_members` membership (`lists.deleted_at IS NULL`). Two-user isolation is verified across title, description, and checklist matches.
- **§5 Input validation & API contracts:** `searchQueryInputSchema` and `searchResponseSchema` use `z.strictObject` with stable snake_case error codes; NUL bytes (`\0`), malformed limits, and tampered cursors all return `400` (never `500`).
- **§6 Time zones & clocks:** Cursor timestamp validation uses `Temporal.Instant` (no `Date` calendar math); integration tests use an injected fixed `Temporal.Instant` clock.
- **§7 Hygiene:** No raw DB errors, secrets, private IPs, hostnames, usernames, personal emails, absolute paths, or `file://` links anywhere in code, docs, tests, or report.
- **§10 Nix parity:** Updated `nix/tests/nixos.nix` migration count (`7`) and index check (`checklist_items_text_trgm_idx`), updated `nix/tests/quality.nix` `initdb` to builtin `C.UTF-8`, verified `nix fmt` and full `nix flake check`.
- **§11 Tests:** Exact ID sets, ordering, counts, and negative controls (`100%` vs `1000`, `a_b` vs `axb`, `C:\work` vs `C:work`, `50%` vs `5000`, deleted tasks/checklists/lists, concurrent insert before page 2, foreign checklist isolation).
- **§12 Docs & report:** Updated `DATA-MODEL.md`, `docs/api.md`, and `AGENTS.md` in the same branch; `research/` and `spikes/` untouched.

## Commits on `p1/search-backend`

- `feat(db): add partial trigram index on checklist_items.text for search`
- `feat(core): add strict Zod schemas for task search`
- `feat(server): implement GET /api/v1/search with FTS, trigram and cursor pagination`
- `docs(api): document GET /api/v1/search and update subsystem map`
- `docs(tasks): add P1-T10a search backend implementation report`
- `docs: add PR28 r1 GPT review`
- `fix(server): validate full raw search query params strictly`
- `docs: align DATA-MODEL and api docs with search query union and validation`
- `docs(tasks): add Fix r1 notes to P1-T10a report`

## Fix r1

Addressed PR #28 round-1 review findings:

1. **Strict HTTP query parsing (`apps/server/src/tasks/routes.ts`, `apps/server/src/tasks/search.integration.test.ts`):**
   - `parseSearchQuery` now builds the complete raw query object from `URL.searchParams` (preserving unknown keys, empty values, and repeated parameters as arrays) and converts `limit` to a number only when it is a single non-empty decimal string (`/^\d+$/`) before passing the full object to `searchQueryInputSchema`.
   - Misspelled/unknown params (e.g. `limti=1`) return `400 unknown_field`; empty (`limit=`), non-decimal, out-of-range, or repeated `limit` values return `400 invalid_limit`; empty (`cursor=`) or repeated `cursor` values return `400 invalid_cursor`; repeated `q` returns `400 invalid_query`.
   - Added HTTP-level integration assertions in `apps/server/src/tasks/search.integration.test.ts` for `unknown_field`, `invalid_limit` (empty, non-numeric, repeated), `invalid_cursor` (empty, repeated), and repeated `q`.
2. **Binding docs (`DATA-MODEL.md`, `docs/api.md`):**
   - Updated `DATA-MODEL.md` to document that checklist matches are unioned as candidate task IDs via `checklist_items_text_trgm_idx` with title/description candidates rather than a correlated `OR EXISTS` (which prevents PostgreSQL from combining the three GIN indexes and forces a sequential scan on `tasks`).
   - Added `unknown_field` and repeated `q` to the `GET /api/v1/search` error list in `docs/api.md`.
3. **Verification:**
   - `pnpm typecheck`: Pass (`@brinketask/core`, `@brinketask/server`, `@brinketask/web`).
   - `pnpm lint` (`eslint . && prettier --check .`): Pass.
   - `pnpm --filter @brinketask/core test`: Pass (13 files / 464 tests).
   - `pnpm --filter @brinketask/server exec vitest run src/tasks/search.integration.test.ts` (throwaway PostgreSQL 18.7): Pass (1 file / 7 tests).
   - `git diff --check`: Pass (clean); self-reviewed against `docs/CONVENTIONS.md`.
