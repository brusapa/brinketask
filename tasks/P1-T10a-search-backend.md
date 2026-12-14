# P1-T10a: Search backend (Postgres FTS + trigram)

Phase 1b, task 10a (see `tasks/PHASE-1B-PLAN.md`). Branch `p1/search-backend` from `main`. Implementer Gemini 4 Neon;
non-critical -> single reviewer GPT. Web UI is NOT part of this task (T10b). Keep the change small (target < ~600 changed
lines excluding tests).

## Read first
`AGENTS.md`, `docs/CONVENTIONS.md` (follow it; self-review against it before finishing), `SPEC-MVP.md` §5.7 (Search),
`DATA-MODEL.md` (tasks: `search_vector`, trigram index; checklist search via `EXISTS ... ILIKE`), `docs/api.md`,
`apps/server/src/tasks/{service,routes}.ts`, the smart-list endpoints from T7 (`/api/v1/views/*`) as the pattern to follow
for scoping, soft delete and response schemas. English only; no secrets, IPs, hostnames or absolute paths.

## Deliverables
1. **Migration** (Drizzle, versioned): `pg_trgm` extension; `tasks.search_vector` as a GENERATED STORED `tsvector` over
   title + description (use the `simple` configuration: the UI language can change and titles mix languages; justify in
   the report), GIN index on it, trigram GIN index on `tasks.title` (and on `checklist_items.text` if needed for the
   `EXISTS` query). Skip anything that already exists; the migration must apply cleanly on a database migrated from `main`.
2. **Endpoint** `GET /api/v1/search?q=&cursor=&limit=` returning tasks (open and completed, never soft-deleted, never
   tasks of soft-deleted lists) that match `q` in title, description or a checklist item, scoped strictly to the caller's
   accessible lists (other users' rows never appear; same membership rules as T7). Each result includes the task, its list
   (`{id, name}`), its date fields and, for subtasks, `parent: {id, title}`.
   - Matching: full-text match (`websearch_to_tsquery('simple', q)`) OR trigram/`ILIKE` substring on title, OR
     `EXISTS` checklist item `ILIKE`. Escape `%`, `_` and `\` in user input for `ILIKE`.
   - Ranking: deterministic. Title prefix/exact matches first, then FTS rank, then `updated_at` desc, then `id`.
   - Validation (strict Zod in `packages/core`): `q` trimmed, 1..200 chars (else 400 with a stable error code), `limit`
     1..50 (default 20); cursor-based pagination stable under concurrent inserts.
   - Performance: the query must use the indexes (include an `EXPLAIN` of the main query in the report on a seeded
     database of at least 5,000 tasks; no sequential scan on `tasks` for a typical query).
3. **Core response schema** for the payload (strict Zod, shared with the web) and an entry in `docs/api.md`.
4. **Tests** (integration, real Postgres): title / description / checklist matches; accents and case
   (`café` vs `cafe` — document the behaviour, `unaccent` only if trivial); special characters `% _ \ ' "` in `q`;
   two-user isolation (user B never sees user A's tasks, including via checklist); soft-deleted task and soft-deleted list
   excluded; pagination with a cursor across two pages without duplicates or gaps; 400 on empty/too long `q`; 401 when
   unauthenticated.
5. **`tasks/P1-T10a-search-backend.REPORT.md`**: what you built, decisions (text search config, ranking), EXPLAIN output,
   verification commands and results.

## Acceptance
`pnpm typecheck`, `pnpm lint`, `pnpm -r test` (with the throwaway database), `pnpm build` and `nix flake check` (update
the pnpm deps hash if the lockfile changes) all pass. Self-review against `docs/CONVENTIONS.md` done and noted in the report.
