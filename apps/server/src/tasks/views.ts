import {
  classifyTaskForSmartList,
  DEFAULT_COMPLETED_LIMIT,
  getNext7DaysDates,
  getProfileToday,
  isCivilDayInNext7Days,
  MAX_COMPLETED_LIMIT,
  RecurrenceValidationError,
  uuidSchema,
  type CompletedItemDto,
  type CompletedViewResponse,
  type Next7ViewResponse,
  type SmartListClassification,
  type SmartListTaskDateInput,
  type TagTasksResponse,
  type TaskDateKind,
  type TaskParentRefDto,
  type TaskPriority,
  type TaskSortMode,
  type TodayViewResponse,
  type TomorrowViewResponse,
  type ViewTaskDto,
} from '@brinketask/core';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { listMembers, lists, tags, tasks, taskTags, users } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { dbTimestampToInstant } from './clock.js';
import { badRequest, notFound } from './errors.js';
import type { Tx } from './reminder-jobs.js';
import {
  hydrateTasks,
  resolveStoredProfileTimeZone,
  sortTasksForViewSafely,
  type TaskRow,
} from './service.js';

/**
 * Maximum civil-day offset between any two regional IANA time zones is 25 hours
 * (e.g. Pacific/Pago_Pago UTC-11 vs Pacific/Kiritimati UTC+14), which can shift a pinned
 * task's civil date by up to 2 days across zone boundaries. Widening the SQL `due_date`
 * pre-filter by +/- 2 days guarantees zero missed edge rows before exact core classification.
 */
const PINNED_DATE_PADDING_DAYS = 2;

const MAX_CURSOR_LENGTH = 256;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const MIN_CURSOR_TIMESTAMP_ISO = '0001-01-01T00:00:00.000000Z';
const MAX_CURSOR_TIMESTAMP_ISO = '9999-12-31T23:59:59.999999Z';

const completedCursorSchema = z.strictObject({
  v: z.literal(1),
  t: z.string().regex(CURSOR_TIMESTAMP_RE),
  s: z.enum(['c', 't']),
  id: uuidSchema,
});

interface DecodedCompletedCursor {
  readonly completedAtIso: string;
  readonly sourceRank: 0 | 1;
  readonly id: string;
}

function encodeCompletedCursor(row: {
  readonly cursor_completed_at: string;
  readonly source_rank: number;
  readonly entry_id: string;
}): string {
  const payload = {
    v: 1 as const,
    t: row.cursor_completed_at,
    s: Number(row.source_rank) === 1 ? ('c' as const) : ('t' as const),
    id: row.entry_id.toLowerCase(),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCompletedCursor(raw: string): DecodedCompletedCursor {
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
  const parsed = completedCursorSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw badRequest('invalid_cursor');
  }
  let instant: Temporal.Instant;
  try {
    instant = Temporal.Instant.from(parsed.data.t);
  } catch {
    throw badRequest('invalid_cursor');
  }
  const canonical = instant.toString({ fractionalSecondDigits: 6 });
  if (
    canonical !== parsed.data.t ||
    Temporal.Instant.compare(instant, Temporal.Instant.from(MIN_CURSOR_TIMESTAMP_ISO)) < 0 ||
    Temporal.Instant.compare(instant, Temporal.Instant.from(MAX_CURSOR_TIMESTAMP_ISO)) > 0
  ) {
    throw badRequest('invalid_cursor');
  }
  return {
    completedAtIso: parsed.data.t,
    sourceRank: parsed.data.s === 'c' ? 1 : 0,
    id: parsed.data.id,
  };
}

function rowToSmartListDateInput(row: TaskRow): SmartListTaskDateInput {
  return {
    dateKind: row.dateKind as TaskDateKind,
    dueDate: row.dueDate,
    dueTime: row.dueTime,
    timeZone: row.timeZone,
    dueAt: row.dueAt ? dbTimestampToInstant(row.dueAt) : null,
  };
}

async function readUserTimeZone(tx: Tx, userId: string, logger?: Logger): Promise<string> {
  const [user] = await tx
    .select({ timeZone: users.timeZone })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) throw notFound();
  return resolveStoredProfileTimeZone(user.timeZone, userId, logger);
}

/**
 * Classifies one stored task row defensively so a single invalid stored `time_zone` (or corrupted
 * schedule) falls back to `'UTC'` or skips the row cleanly instead of failing the whole view with 500.
 */
function classifyRowSafely(
  row: TaskRow,
  profileZone: string,
  now: Temporal.Instant,
  logger: Logger | undefined,
  loggedTaskIds: Set<string>,
): SmartListClassification | null {
  const input = rowToSmartListDateInput(row);
  try {
    return classifyTaskForSmartList(input, profileZone, now);
  } catch (err) {
    if (!(err instanceof RecurrenceValidationError)) {
      throw err;
    }
    if (err.code === 'invalid_time_zone' && input.timeZone !== null) {
      if (!loggedTaskIds.has(row.id)) {
        loggedTaskIds.add(row.id);
        logger?.warn(
          { taskId: row.id, errorCode: err.code, fallback: 'UTC' },
          'invalid stored task time zone; falling back to UTC',
        );
      }
      try {
        return classifyTaskForSmartList({ ...input, timeZone: 'UTC' }, profileZone, now);
      } catch (fallbackErr) {
        if (!(fallbackErr instanceof RecurrenceValidationError)) {
          throw fallbackErr;
        }
        logger?.warn(
          { taskId: row.id, errorCode: fallbackErr.code },
          'skipping task with invalid stored schedule',
        );
        return null;
      }
    }
    if (!loggedTaskIds.has(row.id)) {
      loggedTaskIds.add(row.id);
      logger?.warn(
        { taskId: row.id, errorCode: err.code },
        'skipping task with invalid stored schedule',
      );
    }
    return null;
  }
}

async function loadAccessibleListIds(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: lists.id })
    .from(listMembers)
    .innerJoin(lists, eq(lists.id, listMembers.listId))
    .where(and(eq(listMembers.userId, userId), isNull(lists.deletedAt)));
  return rows.map((r) => r.id);
}

/**
 * Hydrates view rows with subtasks/checklist/reminders/tags and attaches `parent: { id, title }`
 * for subtask rows (defensively filtering out any subtask whose parent is not active and visible).
 */
async function hydrateViewTasks(
  tx: Tx,
  userId: string,
  rows: readonly TaskRow[],
): Promise<ViewTaskDto[]> {
  if (rows.length === 0) return [];

  const parentIds = [
    ...new Set(rows.map((r) => r.parentId).filter((id): id is string => id !== null)),
  ];
  const parentMap = new Map<string, TaskParentRefDto>();
  if (parentIds.length > 0) {
    const parentRows = await tx
      .select({ id: tasks.id, title: tasks.title })
      .from(tasks)
      .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
      .innerJoin(lists, eq(lists.id, tasks.listId))
      .where(
        and(
          inArray(tasks.id, parentIds),
          isNull(tasks.deletedAt),
          eq(listMembers.userId, userId),
          isNull(lists.deletedAt),
        ),
      );
    for (const parent of parentRows) {
      parentMap.set(parent.id, { id: parent.id, title: parent.title });
    }
  }

  const visibleRows = rows.filter((row) => row.parentId === null || parentMap.has(row.parentId));
  if (visibleRows.length === 0) return [];

  const hydrated = await hydrateTasks(tx, userId, visibleRows);
  return hydrated.map((dto) => ({
    ...dto,
    parent: dto.parentId !== null ? (parentMap.get(dto.parentId) ?? null) : null,
  }));
}

export async function listTodayView(
  db: Db,
  userId: string,
  now: Temporal.Instant,
  sort: TaskSortMode = 'manual',
  logger?: Logger,
): Promise<TodayViewResponse> {
  return db.transaction(
    async (tx) => {
      const profileZone = await readUserTimeZone(tx, userId, logger);
      const accessibleListIds = await loadAccessibleListIds(tx, userId);
      if (accessibleListIds.length === 0) {
        return { overdue: [], today: [] };
      }

      const today = getProfileToday(profileZone, now);
      const upperDate = today.add({ days: PINNED_DATE_PADDING_DAYS }).toString();

      const candidates = await tx
        .select()
        .from(tasks)
        .where(
          and(
            inArray(tasks.listId, accessibleListIds),
            eq(tasks.status, 'open'),
            isNull(tasks.deletedAt),
            isNotNull(tasks.dueDate),
            lte(tasks.dueDate, upperDate),
          ),
        );

      const loggedTaskIds = new Set<string>();
      const overdueIds = new Set<string>();
      const matchedRows: TaskRow[] = [];
      for (const row of candidates) {
        const classification = classifyRowSafely(row, profileZone, now, logger, loggedTaskIds);
        if (!classification) continue;
        if (classification.bucket === 'overdue') {
          overdueIds.add(row.id);
          matchedRows.push(row);
        } else if (classification.bucket === 'today') {
          matchedRows.push(row);
        }
      }

      const hydrated = await hydrateViewTasks(tx, userId, matchedRows);
      const overdue: ViewTaskDto[] = [];
      const todayTasks: ViewTaskDto[] = [];
      for (const dto of hydrated) {
        if (overdueIds.has(dto.id)) {
          overdue.push(dto);
        } else {
          todayTasks.push(dto);
        }
      }

      return {
        overdue: sortTasksForViewSafely(overdue, sort, profileZone, logger, loggedTaskIds),
        today: sortTasksForViewSafely(todayTasks, sort, profileZone, logger, loggedTaskIds),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function listTomorrowView(
  db: Db,
  userId: string,
  now: Temporal.Instant,
  sort: TaskSortMode = 'manual',
  logger?: Logger,
): Promise<TomorrowViewResponse> {
  return db.transaction(
    async (tx) => {
      const profileZone = await readUserTimeZone(tx, userId, logger);
      const accessibleListIds = await loadAccessibleListIds(tx, userId);
      if (accessibleListIds.length === 0) {
        return { tasks: [] };
      }

      const tomorrow = getProfileToday(profileZone, now).add({ days: 1 });
      const lowerDate = tomorrow.subtract({ days: PINNED_DATE_PADDING_DAYS }).toString();
      const upperDate = tomorrow.add({ days: PINNED_DATE_PADDING_DAYS }).toString();

      const candidates = await tx
        .select()
        .from(tasks)
        .where(
          and(
            inArray(tasks.listId, accessibleListIds),
            eq(tasks.status, 'open'),
            isNull(tasks.deletedAt),
            isNotNull(tasks.dueDate),
            gte(tasks.dueDate, lowerDate),
            lte(tasks.dueDate, upperDate),
          ),
        );

      const loggedTaskIds = new Set<string>();
      const matchedRows = candidates.filter(
        (row) =>
          classifyRowSafely(row, profileZone, now, logger, loggedTaskIds)?.bucket === 'tomorrow',
      );

      const hydrated = await hydrateViewTasks(tx, userId, matchedRows);
      return { tasks: sortTasksForViewSafely(hydrated, sort, profileZone, logger, loggedTaskIds) };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function listNext7View(
  db: Db,
  userId: string,
  now: Temporal.Instant,
  sort: TaskSortMode = 'manual',
  logger?: Logger,
): Promise<Next7ViewResponse> {
  return db.transaction(
    async (tx) => {
      const profileZone = await readUserTimeZone(tx, userId, logger);
      const today = getProfileToday(profileZone, now);
      const dayDates = getNext7DaysDates(today);

      const accessibleListIds = await loadAccessibleListIds(tx, userId);
      if (accessibleListIds.length === 0) {
        return { days: dayDates.map((d) => ({ date: d.toString(), tasks: [] })) };
      }

      const lowerDate = today.subtract({ days: PINNED_DATE_PADDING_DAYS }).toString();
      const upperDate = dayDates[dayDates.length - 1]!.add({
        days: PINNED_DATE_PADDING_DAYS,
      }).toString();

      const candidates = await tx
        .select()
        .from(tasks)
        .where(
          and(
            inArray(tasks.listId, accessibleListIds),
            eq(tasks.status, 'open'),
            isNull(tasks.deletedAt),
            isNotNull(tasks.dueDate),
            gte(tasks.dueDate, lowerDate),
            lte(tasks.dueDate, upperDate),
          ),
        );

      const loggedTaskIds = new Set<string>();
      const civilDayByTaskId = new Map<string, string>();
      const matchedRows: TaskRow[] = [];
      for (const row of candidates) {
        const classification = classifyRowSafely(row, profileZone, now, logger, loggedTaskIds);
        if (!classification) continue;
        if (isCivilDayInNext7Days(classification.civilDay, today)) {
          civilDayByTaskId.set(row.id, classification.civilDay!.toString());
          matchedRows.push(row);
        }
      }

      const hydrated = await hydrateViewTasks(tx, userId, matchedRows);
      const grouped = new Map<string, ViewTaskDto[]>();
      for (const dto of hydrated) {
        const dayKey = civilDayByTaskId.get(dto.id);
        if (!dayKey) continue;
        const arr = grouped.get(dayKey) ?? [];
        arr.push(dto);
        grouped.set(dayKey, arr);
      }

      return {
        days: dayDates.map((d) => {
          const dateStr = d.toString();
          return {
            date: dateStr,
            tasks: sortTasksForViewSafely(
              grouped.get(dateStr) ?? [],
              sort,
              profileZone,
              logger,
              loggedTaskIds,
            ),
          };
        }),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function listTagTasks(
  db: Db,
  userId: string,
  tagId: string,
  sort: TaskSortMode = 'manual',
  logger?: Logger,
): Promise<TagTasksResponse> {
  return db.transaction(
    async (tx) => {
      const [tag] = await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.id, tagId), eq(tags.ownerId, userId), isNull(tags.deletedAt)))
        .limit(1);
      if (!tag) throw notFound();

      const profileZone = sort === 'date' ? await readUserTimeZone(tx, userId, logger) : undefined;

      const matchedRows = (
        await tx
          .select({ task: tasks })
          .from(taskTags)
          .innerJoin(tasks, eq(tasks.id, taskTags.taskId))
          .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
          .innerJoin(lists, eq(lists.id, tasks.listId))
          .where(
            and(
              eq(taskTags.tagId, tagId),
              eq(tasks.status, 'open'),
              isNull(tasks.deletedAt),
              eq(listMembers.userId, userId),
              isNull(lists.deletedAt),
            ),
          )
      ).map((r) => r.task);

      const hydrated = await hydrateViewTasks(tx, userId, matchedRows);
      return { tasks: sortTasksForViewSafely(hydrated, sort, profileZone, logger) };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

interface CompletedQueryRow extends Record<string, unknown> {
  readonly entry_id: string;
  readonly source_rank: number;
  readonly completion_id: string | null;
  readonly task_id: string;
  readonly list_id: string;
  readonly list_name: string;
  readonly list_color: string | null;
  readonly parent_id: string | null;
  readonly parent_title: string | null;
  readonly title: string;
  readonly priority: number;
  readonly is_recurring: boolean;
  readonly occurrence_date: string | null;
  readonly occurrence_time: string | null;
  readonly cursor_completed_at: string;
  readonly completed_by: string | null;
}

export interface ListCompletedOptions {
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export async function listCompletedView(
  db: Db,
  userId: string,
  options: ListCompletedOptions = {},
): Promise<CompletedViewResponse> {
  const limit = options.limit ?? DEFAULT_COMPLETED_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_COMPLETED_LIMIT) {
    throw badRequest('invalid_limit');
  }
  const decodedCursor =
    options.cursor !== undefined ? decodeCompletedCursor(options.cursor) : undefined;
  const fetchLimit = limit + 1;

  return db.transaction(
    async (tx) => {
      const completionCursorFilter =
        decodedCursor === undefined
          ? sql``
          : decodedCursor.sourceRank === 1
            ? sql`AND (tc.completed_at, tc.id) < (${decodedCursor.completedAtIso}::timestamptz, ${decodedCursor.id}::uuid)`
            : sql`AND tc.completed_at < ${decodedCursor.completedAtIso}::timestamptz`;

      const taskCursorFilter =
        decodedCursor === undefined
          ? sql``
          : decodedCursor.sourceRank === 1
            ? sql`AND t.completed_at <= ${decodedCursor.completedAtIso}::timestamptz`
            : sql`AND (t.completed_at, t.id) < (${decodedCursor.completedAtIso}::timestamptz, ${decodedCursor.id}::uuid)`;

      const isNewerThanTc = (alias: string) => sql`
        ${sql.raw(alias)}.completed_at > tc.completed_at
        OR (
          ${sql.raw(alias)}.completed_at = tc.completed_at
          AND (
            COALESCE((${sql.raw(alias)}.snapshot->>'taskVersion')::int, -1)
              > COALESCE((tc.snapshot->>'taskVersion')::int, -1)
            OR (
              COALESCE((${sql.raw(alias)}.snapshot->>'taskVersion')::int, -1)
                = COALESCE((tc.snapshot->>'taskVersion')::int, -1)
              AND ${sql.raw(alias)}.id > tc.id
            )
          )
        )
      `;

      const isCurrentTaskCompletion = sql`
        t.status = 'completed'
        AND t.completed_at = tc.completed_at
        AND NOT EXISTS (
          SELECT 1
          FROM task_completions newer
          WHERE newer.task_id = tc.task_id
            AND newer.kind = 'completed'
            AND NOT EXISTS (
              SELECT 1
              FROM task_completions nrev
              WHERE nrev.kind = 'reverted'
                AND nrev.reverts_id = newer.id
            )
            AND (${isNewerThanTc('newer')})
        )
      `;

      const hasNewerSameOccurrenceCompletionOrSkip = sql`
        EXISTS (
          SELECT 1
          FROM task_completions newer
          WHERE newer.task_id = tc.task_id
            AND newer.kind IN ('completed', 'skipped')
            AND newer.occurrence_date IS NOT DISTINCT FROM tc.occurrence_date
            AND newer.occurrence_time IS NOT DISTINCT FROM tc.occurrence_time
            AND NOT EXISTS (
              SELECT 1
              FROM task_completions nrev
              WHERE nrev.kind = 'reverted'
                AND nrev.reverts_id = newer.id
            )
            AND (${isNewerThanTc('newer')})
        )
      `;

      const isReopenedSeriesEndingCompletion = sql`
        t.status = 'open'
        AND t.rrule IS NOT NULL
        AND t.rrule = tc.snapshot->'task'->>'rrule'
        AND to_char(t.series_start, 'YYYY-MM-DD') IS NOT DISTINCT FROM tc.snapshot->'task'->>'seriesStart'
        AND tc.occurrence_date IS NOT DISTINCT FROM t.due_date
        AND tc.occurrence_time IS NOT DISTINCT FROM t.due_time
        AND jsonb_typeof(tc.snapshot->'task'->'occurrenceCount') = 'number'
        AND t.occurrence_count = (tc.snapshot->'task'->>'occurrenceCount')::int
        AND NOT EXISTS (
          SELECT 1
          FROM task_completions newer
          WHERE newer.task_id = tc.task_id
            AND newer.kind IN ('completed', 'skipped')
            AND NOT EXISTS (
              SELECT 1
              FROM task_completions nrev
              WHERE nrev.kind = 'reverted'
                AND nrev.reverts_id = newer.id
            )
            AND (${isNewerThanTc('newer')})
        )
      `;

      const rawRows = await tx.execute<CompletedQueryRow>(sql`
        WITH completed_entries AS (
          (
            SELECT
              tc.id AS entry_id,
              1::int AS source_rank,
              tc.id AS completion_id,
              t.id AS task_id,
              t.list_id AS list_id,
              l.name AS list_name,
              l.color AS list_color,
              t.parent_id AS parent_id,
              p.title AS parent_title,
              t.title AS title,
              t.priority AS priority,
              CASE
                WHEN jsonb_typeof(tc.snapshot->'task') = 'object'
                  THEN (tc.snapshot->'task'->>'rrule' IS NOT NULL)
                ELSE (t.rrule IS NOT NULL)
              END AS is_recurring,
              tc.occurrence_date::text AS occurrence_date,
              tc.occurrence_time::text AS occurrence_time,
              tc.completed_at AS completed_at,
              to_char(tc.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_completed_at,
              tc.completed_by AS completed_by
            FROM task_completions tc
            INNER JOIN tasks t ON t.id = tc.task_id
            INNER JOIN lists l ON l.id = t.list_id
            INNER JOIN list_members lm ON lm.list_id = l.id
            LEFT JOIN tasks p ON p.id = t.parent_id AND p.deleted_at IS NULL
            WHERE tc.kind = 'completed'
              AND lm.user_id = ${userId}::uuid
              AND l.deleted_at IS NULL
              AND t.deleted_at IS NULL
              AND (t.parent_id IS NULL OR p.id IS NOT NULL)
              AND NOT EXISTS (
                SELECT 1
                FROM task_completions rev
                WHERE rev.kind = 'reverted'
                  AND rev.reverts_id = tc.id
              )
              AND (
                jsonb_typeof(tc.snapshot->'task') IS DISTINCT FROM 'object'
                OR CASE
                  WHEN tc.snapshot->'task'->>'rrule' IS NOT NULL THEN (
                    NOT (${isReopenedSeriesEndingCompletion})
                    AND NOT (${hasNewerSameOccurrenceCompletionOrSkip})
                  )
                  ELSE (
                    (
                      t.parent_id IS NOT NULL
                      AND p.rrule IS NOT NULL
                      AND tc.snapshot->'task'->>'dateKind' = 'none'
                      AND (
                        tc.occurrence_date IS DISTINCT FROM p.due_date
                        OR tc.occurrence_time IS DISTINCT FROM p.due_time
                      )
                      AND NOT (${hasNewerSameOccurrenceCompletionOrSkip})
                    )
                    OR (${isCurrentTaskCompletion})
                  )
                END
              )
              ${completionCursorFilter}
            ORDER BY tc.completed_at DESC, tc.id DESC
            LIMIT ${fetchLimit}
          )
          UNION ALL
          (
            SELECT
              t.id AS entry_id,
              0::int AS source_rank,
              NULL::uuid AS completion_id,
              t.id AS task_id,
              t.list_id AS list_id,
              l.name AS list_name,
              l.color AS list_color,
              t.parent_id AS parent_id,
              p.title AS parent_title,
              t.title AS title,
              t.priority AS priority,
              false AS is_recurring,
              t.due_date::text AS occurrence_date,
              t.due_time::text AS occurrence_time,
              t.completed_at AS completed_at,
              to_char(t.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_completed_at,
              t.completed_by AS completed_by
            FROM tasks t
            INNER JOIN lists l ON l.id = t.list_id
            INNER JOIN list_members lm ON lm.list_id = l.id
            LEFT JOIN tasks p ON p.id = t.parent_id AND p.deleted_at IS NULL
            WHERE t.status = 'completed'
              AND t.rrule IS NULL
              AND t.completed_at IS NOT NULL
              AND t.deleted_at IS NULL
              AND lm.user_id = ${userId}::uuid
              AND l.deleted_at IS NULL
              AND (t.parent_id IS NULL OR p.id IS NOT NULL)
              AND NOT EXISTS (
                SELECT 1
                FROM task_completions tc
                WHERE tc.task_id = t.id
                  AND tc.kind IN ('completed', 'skipped')
                  AND tc.completed_at = t.completed_at
                  AND NOT EXISTS (
                    SELECT 1
                    FROM task_completions rev
                    WHERE rev.kind = 'reverted'
                      AND rev.reverts_id = tc.id
                  )
              )
              ${taskCursorFilter}
            ORDER BY t.completed_at DESC, t.id DESC
            LIMIT ${fetchLimit}
          )
        )
        SELECT
          entry_id,
          source_rank,
          completion_id,
          task_id,
          list_id,
          list_name,
          list_color,
          parent_id,
          parent_title,
          title,
          priority,
          is_recurring,
          occurrence_date,
          occurrence_time,
          cursor_completed_at,
          completed_by
        FROM completed_entries
        ORDER BY completed_at DESC, source_rank DESC, entry_id DESC
        LIMIT ${fetchLimit}
      `);

      const hasMore = rawRows.length > limit;
      const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
      if (pageRows.length === 0) {
        return { items: [], nextCursor: null };
      }

      const distinctTaskIds = [...new Set(pageRows.map((r) => r.task_id))];
      const tagRows = await tx
        .select({ taskId: taskTags.taskId, tagId: taskTags.tagId })
        .from(taskTags)
        .innerJoin(tasks, eq(tasks.id, taskTags.taskId))
        .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
        .innerJoin(lists, eq(lists.id, tasks.listId))
        .where(
          and(
            inArray(taskTags.taskId, distinctTaskIds),
            isNull(tasks.deletedAt),
            eq(listMembers.userId, userId),
            isNull(lists.deletedAt),
          ),
        )
        .orderBy(asc(taskTags.tagId));

      const tagIdsByTask = new Map<string, string[]>();
      for (const row of tagRows) {
        const arr = tagIdsByTask.get(row.taskId) ?? [];
        arr.push(row.tagId);
        tagIdsByTask.set(row.taskId, arr);
      }

      const items: CompletedItemDto[] = pageRows.map((row) => ({
        id: row.entry_id,
        completionId: row.completion_id,
        taskId: row.task_id,
        listId: row.list_id,
        listName: row.list_name,
        listColor: row.list_color,
        parentId: row.parent_id,
        parent:
          row.parent_id !== null && row.parent_title !== null
            ? { id: row.parent_id, title: row.parent_title }
            : null,
        title: row.title,
        priority: Number(row.priority) as TaskPriority,
        isRecurring: Boolean(row.is_recurring),
        occurrenceDate: row.occurrence_date,
        occurrenceTime: row.occurrence_time,
        completedAt: Temporal.Instant.from(row.cursor_completed_at).toString(),
        completedBy: row.completed_by,
        tagIds: tagIdsByTask.get(row.task_id) ?? [],
      }));

      const nextCursor = hasMore ? encodeCompletedCursor(pageRows[pageRows.length - 1]!) : null;
      return { items, nextCursor };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
