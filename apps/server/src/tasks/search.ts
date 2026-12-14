import {
  searchQueryInputSchema,
  uuidSchema,
  type SearchQueryInput,
  type SearchResponse,
  type SearchResultTaskDto,
} from '@brinketask/core';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { listMembers, lists, tasks } from '../db/schema.js';
import { badRequest } from './errors.js';
import { hydrateTasks, type TaskRow } from './service.js';

const MAX_CURSOR_LENGTH = 256;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const MIN_CURSOR_TIMESTAMP_ISO = '0001-01-01T00:00:00.000000Z';
const MAX_CURSOR_TIMESTAMP_ISO = '9999-12-31T23:59:59.999999Z';

const searchCursorSchema = z.strictObject({
  v: z.literal(1),
  tier: z.union([z.literal(0), z.literal(1), z.literal(2)]),
  r: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  u: z.string().regex(CURSOR_TIMESTAMP_RE),
  id: uuidSchema,
});

interface DecodedSearchCursor {
  readonly titleTier: 0 | 1 | 2;
  readonly ftsRank: number;
  readonly updatedAtIso: string;
  readonly id: string;
}

interface SearchQueryRow extends Record<string, unknown> {
  readonly id: string;
  readonly list_id: string;
  readonly list_name: string;
  readonly parent_id: string | null;
  readonly parent_title: string | null;
  readonly title_tier: number;
  readonly fts_rank: string | number;
  readonly cursor_updated_at: string;
}

/**
 * Escapes PostgreSQL `LIKE`/`ILIKE` wildcards (`%`, `_`) and the escape character (`\`)
 * so user input is matched literally with `ESCAPE '\'`.
 */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\_%]/g, (ch) => `\\${ch}`);
}

function encodeSearchCursor(row: {
  readonly title_tier: number;
  readonly fts_rank: string | number;
  readonly cursor_updated_at: string;
  readonly id: string;
}): string {
  const titleTier = Number(row.title_tier);
  const ftsRank = Number(row.fts_rank);
  const payload = {
    v: 1 as const,
    tier: titleTier === 2 ? (2 as const) : titleTier === 1 ? (1 as const) : (0 as const),
    r: Number.isSafeInteger(ftsRank) && ftsRank >= 0 ? ftsRank : 0,
    u: row.cursor_updated_at,
    id: row.id.toLowerCase(),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeSearchCursor(raw: string): DecodedSearchCursor {
  if (raw.length === 0 || raw.length > MAX_CURSOR_LENGTH || !BASE64URL_RE.test(raw)) {
    throw badRequest('invalid_cursor');
  }
  let parsedJson: unknown;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    parsedJson = JSON.parse(decoded);
  } catch {
    throw badRequest('invalid_cursor');
  }
  const parsed = searchCursorSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw badRequest('invalid_cursor');
  }
  let instant: Temporal.Instant;
  try {
    instant = Temporal.Instant.from(parsed.data.u);
  } catch {
    throw badRequest('invalid_cursor');
  }
  const canonical = instant.toString({ fractionalSecondDigits: 6 });
  if (
    canonical !== parsed.data.u ||
    Temporal.Instant.compare(instant, Temporal.Instant.from(MIN_CURSOR_TIMESTAMP_ISO)) < 0 ||
    Temporal.Instant.compare(instant, Temporal.Instant.from(MAX_CURSOR_TIMESTAMP_ISO)) > 0
  ) {
    throw badRequest('invalid_cursor');
  }
  return {
    titleTier: parsed.data.tier,
    ftsRank: parsed.data.r,
    updatedAtIso: parsed.data.u,
    id: parsed.data.id,
  };
}

/**
 * Searches open and completed non-deleted tasks across the caller's active `list_members` lists,
 * matching title/description via Postgres FTS (`simple`), title substring via `pg_trgm`/`ILIKE`,
 * or non-deleted checklist item text via `pg_trgm`/`ILIKE`.
 *
 * Deterministic ranking:
 * 1. `title_tier DESC`: exact title match (2) > prefix title match (1) > other match (0)
 * 2. `fts_rank DESC`: `ROUND(ts_rank(search_vector, websearch_to_tsquery('simple', q)) * 1e6)`
 * 3. `updated_at DESC` (microsecond precision)
 * 4. `id DESC`
 */
export async function searchTasks(
  db: Db,
  userId: string,
  input: SearchQueryInput,
): Promise<SearchResponse> {
  const validated = searchQueryInputSchema.safeParse(input);
  if (!validated.success) {
    throw badRequest(validated.error.issues[0]?.message ?? 'invalid_search_query');
  }

  const { q, limit, cursor } = validated.data;
  const decodedCursor = cursor !== undefined ? decodeSearchCursor(cursor) : undefined;
  const fetchLimit = limit + 1;

  const escaped = escapeLikePattern(q);
  const exactPattern = escaped;
  const prefixPattern = `${escaped}%`;
  const substringPattern = `%${escaped}%`;

  const cursorFilter =
    decodedCursor === undefined
      ? sql``
      : sql`WHERE (title_tier, fts_rank, updated_at, id) < (${decodedCursor.titleTier}::int, ${decodedCursor.ftsRank}::bigint, ${decodedCursor.updatedAtIso}::timestamptz, ${decodedCursor.id}::uuid)`;

  return db.transaction(
    async (tx) => {
      const rawRows = await tx.execute<SearchQueryRow>(sql`
        WITH matched_ids AS (
          SELECT t.id
          FROM tasks t
          WHERE t.deleted_at IS NULL
            AND t.search_vector @@ websearch_to_tsquery('simple', ${q})
          UNION
          SELECT t.id
          FROM tasks t
          WHERE t.deleted_at IS NULL
            AND t.title ILIKE ${substringPattern} ESCAPE '\\'
          UNION
          SELECT ci.task_id AS id
          FROM checklist_items ci
          WHERE ci.deleted_at IS NULL
            AND ci.text ILIKE ${substringPattern} ESCAPE '\\'
        ),
        ranked AS (
          SELECT
            t.id AS id,
            t.list_id AS list_id,
            l.name AS list_name,
            t.parent_id AS parent_id,
            p.title AS parent_title,
            CASE
              WHEN t.title ILIKE ${exactPattern} ESCAPE '\\' THEN 2::int
              WHEN t.title ILIKE ${prefixPattern} ESCAPE '\\' THEN 1::int
              ELSE 0::int
            END AS title_tier,
            CASE
              WHEN t.search_vector @@ websearch_to_tsquery('simple', ${q})
                THEN LEAST(
                  ROUND(ts_rank(t.search_vector, websearch_to_tsquery('simple', ${q}))::numeric * 1000000)::bigint,
                  9007199254740991::bigint
                )
              ELSE 0::bigint
            END AS fts_rank,
            t.updated_at AS updated_at,
            to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_updated_at
          FROM matched_ids m
          INNER JOIN tasks t ON t.id = m.id
          INNER JOIN lists l ON l.id = t.list_id
          INNER JOIN list_members lm ON lm.list_id = l.id
          LEFT JOIN tasks p ON p.id = t.parent_id AND p.deleted_at IS NULL
          WHERE lm.user_id = ${userId}::uuid
            AND l.deleted_at IS NULL
            AND t.deleted_at IS NULL
            AND (t.parent_id IS NULL OR p.id IS NOT NULL)
        )
        SELECT
          id,
          list_id,
          list_name,
          parent_id,
          parent_title,
          title_tier,
          fts_rank,
          cursor_updated_at
        FROM ranked
        ${cursorFilter}
        ORDER BY title_tier DESC, fts_rank DESC, updated_at DESC, id DESC
        LIMIT ${fetchLimit}
      `);

      const hasMore = rawRows.length > limit;
      const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      if (pageRows.length === 0) {
        return { items: [], nextCursor: null };
      }

      const pageIds = pageRows.map((row) => row.id);
      const taskRows = (
        await tx
          .select({ task: tasks })
          .from(tasks)
          .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
          .innerJoin(lists, eq(lists.id, tasks.listId))
          .where(
            and(
              inArray(tasks.id, pageIds),
              isNull(tasks.deletedAt),
              eq(listMembers.userId, userId),
              isNull(lists.deletedAt),
            ),
          )
      ).map((r) => r.task);

      const taskRowById = new Map<string, TaskRow>();
      for (const row of taskRows) {
        taskRowById.set(row.id, row);
      }

      const orderedTaskRows: TaskRow[] = [];
      const metaById = new Map<string, SearchQueryRow>();
      for (const row of pageRows) {
        const taskRow = taskRowById.get(row.id);
        if (!taskRow) continue;
        orderedTaskRows.push(taskRow);
        metaById.set(row.id, row);
      }

      const hydrated = await hydrateTasks(tx, userId, orderedTaskRows);
      const items: SearchResultTaskDto[] = hydrated.map((dto) => {
        const meta = metaById.get(dto.id)!;
        return {
          ...dto,
          parent:
            meta.parent_id !== null && meta.parent_title !== null
              ? { id: meta.parent_id, title: meta.parent_title }
              : null,
          list: {
            id: meta.list_id,
            name: meta.list_name,
          },
        };
      });

      const nextCursor = hasMore ? encodeSearchCursor(pageRows[pageRows.length - 1]!) : null;
      return { items, nextCursor };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
