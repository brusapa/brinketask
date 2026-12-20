import { createHash } from 'node:crypto';
import {
  assertHasOccurrence,
  assertReminderCompatibleWithDateKind,
  computePinnedDueAt,
  computeReminderFireAt,
  computeSnoozeFireAt,
  generateKeyBetween,
  generateNKeysBetween,
  MAX_REMINDERS_PER_TASK,
  MAX_TAGS_PER_TASK,
  nextOccurrence,
  parseIsoPlainDate,
  parseIsoPlainTime,
  RecurrenceValidationError,
  sortTasksForView,
  taskDateInputSchema,
  taskRecurrenceInputSchema,
  validateIanaTimeZone,
  type ChecklistItemDto,
  type CompleteTaskInput,
  type CompleteTaskResponse,
  type CompletionDto,
  type CreateChecklistItemInput,
  type CreateReminderInput,
  type CreateTaskInput,
  type DateFormat,
  type DeleteTaskResponse,
  type DuplicateTaskInput,
  type ListDto,
  type Me,
  type MeInput,
  type RecurringTask,
  type ReminderDto,
  type ReminderInput,
  type ReopenTaskInput,
  type ReorderChecklistInput,
  type RepeatFrom,
  type RestoreTaskInput,
  type SkipTaskInput,
  type SnoozePreset,
  type SnoozeReminderInput,
  type SnoozeReminderResponse,
  type SortableTask,
  type SubtaskDto,
  type TaskDateKind,
  type TaskDto,
  type TaskPriority,
  type TaskSortMode,
  type TaskStatus,
  type UndoTaskInput,
  type UndoTaskResponse,
  type UpdateChecklistItemInput,
  type UpdateReminderInput,
  type UpdateTaskInput,
  type UserTheme,
} from '@brinketask/core';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { databaseErrorCode, databaseErrorConstraint } from '../db/errors.js';
import {
  checklistItems,
  listMembers,
  lists,
  notificationActionTokens,
  notificationDeliveries,
  reminderJobs,
  reminders,
  tags,
  taskCompletions,
  tasks,
  taskTags,
  users,
} from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import type { Logger } from '../logger.js';
import { lockActiveListsForShare, lockOwnerTagsForShare } from '../org/service.js';
import {
  dbTimestampToInstant,
  formatDbTimestampIso,
  formatWallClockHhMm,
  instantToDbTimestamp,
  isWithinUndoWindow,
  normalizeWallClockTime,
} from './clock.js';
import { isCurrentCompletionSql } from './completions.js';
import { ApiError, badRequest, conflict, mapDomainError, notFound } from './errors.js';
import {
  cancelPendingReminderJobs,
  computeReminderJobIdempotencyKey,
  materializeReminderJobsForTask,
  recomputeFloatingReminderJobsForUser,
  toCoreOccurrenceForReminder,
  toCoreReminderDefinition,
  type RecomputeReminderJobsTestHooks,
  type Tx,
} from './reminder-jobs.js';
import type {
  SnapshotChecklistState,
  SnapshotPendingJob,
  SnapshotSubtaskState,
  TaskCompletionSnapshot,
} from './snapshot.js';

export type TaskRow = typeof tasks.$inferSelect;
type ChecklistRow = typeof checklistItems.$inferSelect;
type ReminderRow = typeof reminders.$inferSelect;
type CompletionRow = typeof taskCompletions.$inferSelect;
type ListRow = typeof lists.$inferSelect;

interface UserSettings {
  readonly id: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly timeZone: string;
  readonly locale: string;
  readonly defaultAlldayReminderTime: string;
}

// --- DTO mappers --------------------------------------------------------------------------------

function toListDto(row: ListRow): ListDto {
  return {
    id: row.id,
    folderId: row.folderId,
    name: row.name,
    color: row.color,
    kind: row.kind as 'normal' | 'inbox',
    sortKey: row.sortKey,
    version: row.version,
    createdAt: formatDbTimestampIso(row.createdAt),
    updatedAt: formatDbTimestampIso(row.updatedAt),
  };
}

function toChecklistDto(row: ChecklistRow): ChecklistItemDto {
  return {
    id: row.id,
    taskId: row.taskId,
    text: row.text,
    checked: row.checked,
    checkedAt: row.checkedAt ? formatDbTimestampIso(row.checkedAt) : null,
    sortKey: row.sortKey,
    version: row.version,
    createdAt: formatDbTimestampIso(row.createdAt),
    updatedAt: formatDbTimestampIso(row.updatedAt),
  };
}

function toReminderDto(row: ReminderRow): ReminderDto {
  return {
    id: row.id,
    taskId: row.taskId,
    triggerType: row.triggerType as 'time' | 'location' | 'wifi',
    kind: row.offsetMinutes !== null ? 'offset' : 'allday',
    offsetMinutes: row.offsetMinutes,
    daysBefore: row.daysBefore,
    atTime: row.atTime,
    version: row.version,
    createdAt: formatDbTimestampIso(row.createdAt),
    updatedAt: formatDbTimestampIso(row.updatedAt),
  };
}

function toCompletionDto(row: CompletionRow): CompletionDto {
  return {
    id: row.id,
    taskId: row.taskId,
    kind: row.kind as CompletionDto['kind'],
    occurrenceDate: row.occurrenceDate,
    occurrenceTime: row.occurrenceTime,
    completedAt: formatDbTimestampIso(row.completedAt),
    completedBy: row.completedBy,
    revertsId: row.revertsId,
  };
}

function toSubtaskDto(
  row: TaskRow,
  checklist: readonly ChecklistItemDto[],
  taskReminders: readonly ReminderDto[],
  tagIds: readonly string[],
): SubtaskDto {
  return {
    id: row.id,
    listId: row.listId,
    parentId: row.parentId,
    createdBy: row.createdBy,
    title: row.title,
    description: row.description,
    priority: row.priority as TaskPriority,
    status: row.status as TaskStatus,
    completedAt: row.completedAt ? formatDbTimestampIso(row.completedAt) : null,
    completedBy: row.completedBy,
    sortKey: row.sortKey,
    dateKind: row.dateKind as TaskDateKind,
    dueDate: row.dueDate,
    dueTime: row.dueTime,
    timeZone: row.timeZone,
    dueAt: row.dueAt ? formatDbTimestampIso(row.dueAt) : null,
    rrule: row.rrule,
    repeatFrom: row.repeatFrom as RepeatFrom | null,
    seriesStart: row.seriesStart,
    occurrenceCount: row.occurrenceCount,
    version: row.version,
    createdAt: formatDbTimestampIso(row.createdAt),
    updatedAt: formatDbTimestampIso(row.updatedAt),
    checklist: [...checklist],
    reminders: [...taskReminders],
    tagIds: [...tagIds],
  };
}

function toTaskDto(
  row: TaskRow,
  subtasks: readonly SubtaskDto[],
  checklist: readonly ChecklistItemDto[],
  taskReminders: readonly ReminderDto[],
  tagIds: readonly string[],
): TaskDto {
  return {
    ...toSubtaskDto(row, checklist, taskReminders, tagIds),
    subtasks: [...subtasks],
  };
}

// --- Shared transactional helpers ---------------------------------------------------------------

async function readUserSettingsForShare(tx: Tx, userId: string): Promise<UserSettings> {
  const [user] = await tx
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      timeZone: users.timeZone,
      locale: users.locale,
      defaultAlldayReminderTime: users.defaultAlldayReminderTime,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for('share')
    .limit(1);
  if (!user) throw notFound();
  return user;
}

async function assertListMembership(
  tx: Tx,
  userId: string,
  listId: string,
  requireWrite = false,
): Promise<{ role: string }> {
  const [row] = await tx
    .select({ role: listMembers.role })
    .from(listMembers)
    .innerJoin(lists, eq(lists.id, listMembers.listId))
    .where(
      and(eq(listMembers.listId, listId), eq(listMembers.userId, userId), isNull(lists.deletedAt)),
    )
    .limit(1);
  if (!row) throw notFound();
  if (requireWrite && row.role === 'viewer') {
    throw new ApiError(403, 'forbidden');
  }
  return row;
}

/**
 * Active-list membership predicate for `tasks` rows: true iff `userId` is a member of the task's
 * non-deleted list (optionally requiring a writable role, i.e. `role <> 'viewer'`).
 */
export function visibleTaskCondition(
  userId: string,
  options: { readonly requireWrite?: boolean } = {},
) {
  return options.requireWrite
    ? sql`EXISTS (
        SELECT 1 FROM list_members lm
        JOIN lists l ON l.id = lm.list_id
        WHERE lm.list_id = ${tasks.listId}
          AND lm.user_id = ${userId}
          AND lm.role <> 'viewer'
          AND l.deleted_at IS NULL
      )`
    : sql`EXISTS (
        SELECT 1 FROM list_members lm
        JOIN lists l ON l.id = lm.list_id
        WHERE lm.list_id = ${tasks.listId}
          AND lm.user_id = ${userId}
          AND l.deleted_at IS NULL
      )`;
}

async function lockMemberTask(
  tx: Tx,
  userId: string,
  taskId: string,
  options: { includeDeleted?: boolean; requireWrite?: boolean; lockMode?: 'update' | 'share' } = {},
): Promise<TaskRow> {
  const conditions = [eq(tasks.id, taskId), visibleTaskCondition(userId)];
  if (!options.includeDeleted) {
    conditions.push(isNull(tasks.deletedAt));
  }

  const [task] = await tx
    .select()
    .from(tasks)
    .where(and(...conditions))
    .for(options.lockMode ?? 'update')
    .limit(1);
  if (!task) throw notFound();

  if (options.requireWrite) {
    await assertListMembership(tx, userId, task.listId, true);
  }
  return task;
}

/**
 * Hydrates tasks with their non-deleted subtasks, checklist items, and reminders.
 * Every child query joins `list_members` + `lists` for `userId` (defense in depth against
 * concurrent list moves or membership revocation between the parent read and hydration).
 */
export async function hydrateTasks(
  tx: Tx,
  userId: string,
  topRows: readonly TaskRow[],
): Promise<TaskDto[]> {
  if (topRows.length === 0) return [];
  const topIds = topRows.map((t) => t.id);

  // Load subtasks only for top-level tasks (subtasks cannot have children), scoped by membership.
  const topLevelIds = topRows.filter((t) => t.parentId === null).map((t) => t.id);
  const subRows =
    topLevelIds.length > 0
      ? (
          await tx
            .select({ task: tasks })
            .from(tasks)
            .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
            .innerJoin(lists, eq(lists.id, tasks.listId))
            .where(
              and(
                inArray(tasks.parentId, topLevelIds),
                isNull(tasks.deletedAt),
                eq(listMembers.userId, userId),
                isNull(lists.deletedAt),
              ),
            )
            .orderBy(asc(tasks.sortKey), asc(tasks.id))
        ).map((r) => r.task)
      : [];

  const allTaskIds = [...new Set([...topIds, ...subRows.map((s) => s.id)])];

  const [allChecklistRows, allReminderRows, allTaskTagRows] = await Promise.all([
    tx
      .select({ item: checklistItems })
      .from(checklistItems)
      .innerJoin(tasks, eq(tasks.id, checklistItems.taskId))
      .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
      .innerJoin(lists, eq(lists.id, tasks.listId))
      .where(
        and(
          inArray(checklistItems.taskId, allTaskIds),
          isNull(checklistItems.deletedAt),
          isNull(tasks.deletedAt),
          eq(listMembers.userId, userId),
          isNull(lists.deletedAt),
        ),
      )
      .orderBy(asc(checklistItems.sortKey), asc(checklistItems.id)),
    tx
      .select({ reminder: reminders })
      .from(reminders)
      .innerJoin(tasks, eq(tasks.id, reminders.taskId))
      .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
      .innerJoin(lists, eq(lists.id, tasks.listId))
      .where(
        and(
          inArray(reminders.taskId, allTaskIds),
          isNull(reminders.deletedAt),
          isNull(tasks.deletedAt),
          eq(listMembers.userId, userId),
          isNull(lists.deletedAt),
        ),
      )
      .orderBy(asc(reminders.createdAt), asc(reminders.id)),
    tx
      .select({ taskId: taskTags.taskId, tagId: taskTags.tagId })
      .from(taskTags)
      .innerJoin(tasks, eq(tasks.id, taskTags.taskId))
      .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
      .innerJoin(lists, eq(lists.id, tasks.listId))
      .where(
        and(
          inArray(taskTags.taskId, allTaskIds),
          isNull(tasks.deletedAt),
          eq(listMembers.userId, userId),
          isNull(lists.deletedAt),
        ),
      )
      .orderBy(asc(taskTags.tagId)),
  ]);
  const allChecklist = allChecklistRows.map((r) => r.item);
  const allReminders = allReminderRows.map((r) => r.reminder);

  const checklistByTask = new Map<string, ChecklistItemDto[]>();
  for (const row of allChecklist) {
    const arr = checklistByTask.get(row.taskId) ?? [];
    arr.push(toChecklistDto(row));
    checklistByTask.set(row.taskId, arr);
  }

  const remindersByTask = new Map<string, ReminderDto[]>();
  for (const row of allReminders) {
    const arr = remindersByTask.get(row.taskId) ?? [];
    arr.push(toReminderDto(row));
    remindersByTask.set(row.taskId, arr);
  }

  const tagIdsByTask = new Map<string, string[]>();
  for (const row of allTaskTagRows) {
    const arr = tagIdsByTask.get(row.taskId) ?? [];
    arr.push(row.tagId);
    tagIdsByTask.set(row.taskId, arr);
  }

  const subtasksByParent = new Map<string, SubtaskDto[]>();
  for (const sub of subRows) {
    if (sub.parentId === null) continue;
    const arr = subtasksByParent.get(sub.parentId) ?? [];
    arr.push(
      toSubtaskDto(
        sub,
        checklistByTask.get(sub.id) ?? [],
        remindersByTask.get(sub.id) ?? [],
        tagIdsByTask.get(sub.id) ?? [],
      ),
    );
    subtasksByParent.set(sub.parentId, arr);
  }

  return topRows.map((row) =>
    toTaskDto(
      row,
      subtasksByParent.get(row.id) ?? [],
      checklistByTask.get(row.id) ?? [],
      remindersByTask.get(row.id) ?? [],
      tagIdsByTask.get(row.id) ?? [],
    ),
  );
}

async function nextTaskSortKey(tx: Tx, listId: string, parentId: string | null): Promise<string> {
  const [last] = await tx
    .select({ sortKey: tasks.sortKey })
    .from(tasks)
    .where(
      and(
        eq(tasks.listId, listId),
        parentId === null ? isNull(tasks.parentId) : eq(tasks.parentId, parentId),
        isNull(tasks.deletedAt),
      ),
    )
    .orderBy(sql`${tasks.sortKey} DESC`)
    .limit(1);
  return generateKeyBetween(last?.sortKey ?? null, null);
}

async function nextChecklistSortKey(tx: Tx, taskId: string): Promise<string> {
  const [last] = await tx
    .select({ sortKey: checklistItems.sortKey })
    .from(checklistItems)
    .where(and(eq(checklistItems.taskId, taskId), isNull(checklistItems.deletedAt)))
    .orderBy(sql`${checklistItems.sortKey} DESC`)
    .limit(1);
  return generateKeyBetween(last?.sortKey ?? null, null);
}

function toCoreReminderFromInput(input: ReminderInput) {
  if (input.kind === 'offset') {
    return { kind: 'offset' as const, offsetMinutes: input.offsetMinutes };
  }
  return {
    kind: 'allday' as const,
    daysBefore: input.daysBefore,
    atTime: input.atTime !== null ? parseIsoPlainTime(input.atTime) : null,
  };
}

function computeDueAtDb(
  dateKind: TaskDateKind,
  dueDate: string | null,
  dueTime: string | null,
  timeZone: string | null,
): Date | null {
  if (dateKind !== 'datetime' || dueDate === null || dueTime === null || timeZone === null) {
    return null;
  }
  const instant = computePinnedDueAt(
    parseIsoPlainDate(dueDate),
    parseIsoPlainTime(dueTime),
    timeZone,
  );
  return instant ? instantToDbTimestamp(instant) : null;
}

function matchesChecklistCreate(existing: ChecklistRow, input: CreateChecklistItemInput): boolean {
  if (existing.text !== input.text || existing.checked !== input.checked) {
    return false;
  }
  if (input.sortKey !== undefined && existing.sortKey !== input.sortKey) {
    return false;
  }
  return true;
}

function matchesReminderCreate(existing: ReminderRow, input: CreateReminderInput): boolean {
  if (existing.triggerType !== 'time') return false;
  if (input.kind === 'offset') {
    return (
      existing.offsetMinutes === input.offsetMinutes &&
      existing.daysBefore === null &&
      existing.atTime === null
    );
  }
  if (existing.offsetMinutes !== null || existing.daysBefore !== input.daysBefore) {
    return false;
  }
  // Omitting `atTime` (parsed as `null`) means "use the server default at creation time", so an
  // idempotent retry matches regardless of the stored time; an explicit `atTime` compares exactly.
  if (input.atTime === null) {
    return true;
  }
  const existingAtTime = existing.atTime !== null ? normalizeWallClockTime(existing.atTime) : null;
  return existingAtTime === normalizeWallClockTime(input.atTime);
}

async function findVisibleChecklistItemById(
  tx: Tx,
  userId: string,
  itemId: string,
): Promise<{ item: ChecklistRow; taskVersion: number } | undefined> {
  const [row] = await tx
    .select({ item: checklistItems, taskVersion: tasks.version })
    .from(checklistItems)
    .innerJoin(tasks, eq(tasks.id, checklistItems.taskId))
    .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
    .innerJoin(lists, eq(lists.id, tasks.listId))
    .where(
      and(eq(checklistItems.id, itemId), eq(listMembers.userId, userId), isNull(lists.deletedAt)),
    )
    .limit(1);
  return row;
}

async function findVisibleReminderById(
  tx: Tx,
  userId: string,
  reminderId: string,
): Promise<{ reminder: ReminderRow; taskVersion: number } | undefined> {
  const [row] = await tx
    .select({ reminder: reminders, taskVersion: tasks.version })
    .from(reminders)
    .innerJoin(tasks, eq(tasks.id, reminders.taskId))
    .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
    .innerJoin(lists, eq(lists.id, tasks.listId))
    .where(
      and(eq(reminders.id, reminderId), eq(listMembers.userId, userId), isNull(lists.deletedAt)),
    )
    .limit(1);
  return row;
}

function computeCreateTaskFingerprint(input: CreateTaskInput): string {
  const sortedTagIds = input.tagIds && input.tagIds.length > 0 ? [...input.tagIds].sort() : null;
  // Omit `tagIds` when empty/absent to preserve byte-for-byte compatibility with pre-0004 fingerprints.
  const canonical = {
    listId: input.listId ?? null,
    parentId: input.parentId,
    title: input.title,
    description: input.description,
    priority: input.priority,
    sortKey: input.sortKey ?? null,
    dateKind: input.dateKind,
    dueDate: input.dueDate,
    dueTime: input.dueTime !== null ? normalizeWallClockTime(input.dueTime) : null,
    timeZone: input.timeZone,
    rrule: input.rrule,
    repeatFrom: input.repeatFrom,
    checklist: (input.checklist ?? []).map((item) => ({
      id: item.id ?? null,
      text: item.text,
      checked: item.checked,
      sortKey: item.sortKey ?? null,
    })),
    reminders: (input.reminders ?? []).map((r) =>
      r.kind === 'offset'
        ? {
            id: r.id ?? null,
            kind: 'offset' as const,
            offsetMinutes: r.offsetMinutes,
          }
        : {
            id: r.id ?? null,
            kind: 'allday' as const,
            daysBefore: r.daysBefore,
            atTime: r.atTime !== null ? normalizeWallClockTime(r.atTime) : null,
          },
    ),
    ...(sortedTagIds !== null ? { tagIds: sortedTagIds } : {}),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

// --- Lists --------------------------------------------------------------------------------------

export async function listUserLists(db: Db, userId: string): Promise<ListDto[]> {
  const rows = await db
    .select({ list: lists })
    .from(lists)
    .innerJoin(listMembers, eq(listMembers.listId, lists.id))
    .where(and(eq(listMembers.userId, userId), isNull(lists.deletedAt)))
    .orderBy(
      sql`CASE WHEN ${lists.kind} = 'inbox' THEN 0 ELSE 1 END ASC`,
      asc(lists.sortKey),
      asc(lists.id),
    );
  return rows.map((r) => toListDto(r.list));
}

/**
 * Normalizes a stored user profile time zone, falling back to `'UTC'` with a log-safe warning
 * (no secrets or user content) if the stored value is no longer a valid regional IANA zone.
 */
export function resolveStoredProfileTimeZone(
  rawZone: string,
  userId: string,
  logger?: Logger,
): string {
  try {
    return validateIanaTimeZone(rawZone);
  } catch (err) {
    const errorCode = err instanceof RecurrenceValidationError ? err.code : 'invalid_time_zone';
    logger?.warn(
      { userId, errorCode, fallback: 'UTC' },
      'invalid stored user time zone; falling back to UTC',
    );
    return 'UTC';
  }
}

/**
 * Sorts task DTOs deterministically without letting a single row's invalid stored `timeZone`
 * (or corrupted schedule) turn the entire view/list response into a 500.
 */
export function sortTasksForViewSafely<T extends SortableTask>(
  items: readonly T[],
  sort: TaskSortMode,
  profileZone: string | undefined,
  logger?: Logger,
  alreadyLoggedTaskIds?: Set<string>,
): T[] {
  if (sort !== 'date') {
    return sortTasksForView(items, sort, profileZone);
  }

  let safeProfileZone = 'UTC';
  if (profileZone !== undefined) {
    try {
      safeProfileZone = validateIanaTimeZone(profileZone);
    } catch {
      safeProfileZone = 'UTC';
    }
  }

  try {
    return sortTasksForView(items, 'date', safeProfileZone);
  } catch (err) {
    if (!(err instanceof RecurrenceValidationError)) {
      throw err;
    }
  }

  const wrapped = items.map((item) => {
    let timeZone = item.timeZone;
    if (timeZone !== null) {
      try {
        timeZone = validateIanaTimeZone(timeZone);
      } catch (err) {
        if (!alreadyLoggedTaskIds?.has(item.id)) {
          alreadyLoggedTaskIds?.add(item.id);
          logger?.warn(
            {
              taskId: item.id,
              errorCode: err instanceof RecurrenceValidationError ? err.code : 'invalid_time_zone',
              fallback: 'UTC',
            },
            'invalid stored task time zone during sort; falling back to UTC',
          );
        }
        timeZone = 'UTC';
      }
    }

    const candidate = {
      id: item.id,
      sortKey: item.sortKey,
      priority: item.priority,
      dateKind: item.dateKind,
      dueDate: item.dueDate,
      dueTime: item.dueTime,
      timeZone,
      dueAt: item.dueAt ?? null,
      original: item,
    };

    try {
      sortTasksForView([candidate], 'date', safeProfileZone);
      return candidate;
    } catch (err) {
      if (!(err instanceof RecurrenceValidationError)) {
        throw err;
      }
      if (!alreadyLoggedTaskIds?.has(item.id)) {
        alreadyLoggedTaskIds?.add(item.id);
        logger?.warn(
          { taskId: item.id, errorCode: err.code, fallback: 'undated' },
          'invalid stored task schedule during sort; treating as undated',
        );
      }
      return {
        ...candidate,
        dateKind: 'none' as const,
        dueDate: null,
        dueTime: null,
        timeZone: null,
        dueAt: null,
      };
    }
  });

  return sortTasksForView(wrapped, 'date', safeProfileZone).map((entry) => entry.original);
}

export async function listOpenTasksInList(
  db: Db,
  userId: string,
  listId: string,
  sort: TaskSortMode = 'manual',
  logger?: Logger,
): Promise<TaskDto[]> {
  return db.transaction(
    async (tx) => {
      await assertListMembership(tx, userId, listId);
      let profileZone: string | undefined;
      if (sort === 'date') {
        const [user] = await tx
          .select({ timeZone: users.timeZone })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1);
        if (!user) throw notFound();
        profileZone = resolveStoredProfileTimeZone(user.timeZone, userId, logger);
      }
      const topRows = await tx
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.listId, listId),
            eq(tasks.status, 'open'),
            isNull(tasks.parentId),
            isNull(tasks.deletedAt),
          ),
        )
        .orderBy(asc(tasks.sortKey), asc(tasks.id));
      const hydrated = await hydrateTasks(tx, userId, topRows);
      if (sort === 'manual') return hydrated;
      return sortTasksForViewSafely(hydrated, sort, profileZone, logger);
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

// --- Tasks CRUD ---------------------------------------------------------------------------------

export async function getTaskById(db: Db, userId: string, taskId: string): Promise<TaskDto> {
  return db.transaction(
    async (tx) => {
      const [row] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)))
        .limit(1);
      if (!row) throw notFound();
      const [hydrated] = await hydrateTasks(tx, userId, [row]);
      return hydrated!;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

async function getBackendPid(tx: Tx): Promise<number> {
  const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
  return Number(row!.pid);
}

/**
 * Narrowly scoped test-only hooks for deterministic concurrency tests on `createTask` retry paths.
 * Production callers never pass this argument, keeping it completely inert in production.
 */
export interface CreateTaskTestHooks {
  /**
   * Invoked inside the retry lookup transaction immediately after reading the existing visible
   * `tasks` row and before hydrating its collections.
   */
  afterRetryRowRead?: () => Promise<void> | void;
  /**
   * When true, skips the pre-write retry lookup so a retry for an existing task ID deterministically
   * hits the `tasks_pkey` unique-violation recovery path.
   */
  skipPreWriteRetryLookup?: boolean;
  /**
   * Invoked inside the write transaction immediately after acquiring `lists FOR SHARE` and before
   * inserting the task (for deterministic concurrent delete-list vs create-task tests).
   */
  afterListLock?: (holderPid: number) => Promise<void> | void;
}

/**
 * Resolves an explicit-ID `createTask` retry from a single `REPEATABLE READ READ ONLY` snapshot so
 * the visible-row lookup, deletion check, fingerprint comparison, and collection hydration cannot
 * observe a torn state across a concurrent delete or edit. Used by both the pre-insert check and
 * the `tasks_pkey` unique-violation recovery path.
 */
async function resolveExistingCreate(
  db: Db,
  userId: string,
  taskId: string,
  createFingerprint: string,
  options: {
    missingBehavior: 'return-null' | 'not-found';
    afterRowRead?: () => Promise<void> | void;
  },
): Promise<{ task: TaskDto; created: false } | null> {
  return db.transaction(
    async (tx) => {
      const [existing] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), visibleTaskCondition(userId)))
        .limit(1);
      if (!existing) {
        if (options.missingBehavior === 'not-found') {
          // Exists in DB (tasks_pkey) but belongs to a list the caller cannot see.
          throw notFound();
        }
        return null;
      }
      if (
        existing.deletedAt === null &&
        existing.createFingerprint !== null &&
        existing.createFingerprint === createFingerprint
      ) {
        if (options.afterRowRead) {
          await options.afterRowRead();
        }
        const [hydrated] = await hydrateTasks(tx, userId, [existing]);
        return { task: hydrated!, created: false };
      }
      throw conflict('id_conflict');
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function createTask(
  db: Db,
  userId: string,
  input: CreateTaskInput,
  now: Temporal.Instant,
  testHooks?: CreateTaskTestHooks,
): Promise<{ task: TaskDto; created: boolean }> {
  const createFingerprint = computeCreateTaskFingerprint(input);

  // Idempotency check FIRST (before parent/list validation and before entering the write
  // transaction) when the client provides an explicit UUIDv7 `id`. Runs in a dedicated
  // REPEATABLE READ READ ONLY transaction so row lookup, deletion state, fingerprint comparison,
  // and hydration share one database snapshot.
  if (input.id !== undefined && !testHooks?.skipPreWriteRetryLookup) {
    const resolved = await resolveExistingCreate(db, userId, input.id, createFingerprint, {
      missingBehavior: 'return-null',
      ...(testHooks?.afterRetryRowRead ? { afterRowRead: testHooks.afterRetryRowRead } : {}),
    });
    if (resolved) {
      return resolved;
    }
  }

  const attempt = async (): Promise<{ task: TaskDto; created: boolean }> => {
    return db.transaction(async (tx) => {
      // Global lock order: users -> lists (FOR SHARE) -> tags (FOR SHARE) -> parent task (FOR SHARE).
      const userSettings = await readUserSettingsForShare(tx, userId);

      let resolvedListId: string;

      if (input.parentId !== null) {
        const [parentMeta] = await tx
          .select({ listId: tasks.listId })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, input.parentId),
              isNull(tasks.deletedAt),
              visibleTaskCondition(userId),
            ),
          )
          .limit(1);
        if (!parentMeta) throw notFound();

        const lockedLists = await lockActiveListsForShare(tx, userId, [parentMeta.listId], true);
        if (testHooks?.afterListLock) {
          await testHooks.afterListLock(await getBackendPid(tx));
        }
        const listInfo = lockedLists.get(parentMeta.listId)!;

        if (input.tagIds && input.tagIds.length > 0) {
          await lockOwnerTagsForShare(tx, listInfo.ownerId, input.tagIds);
        }

        const [parent] = await tx
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.id, input.parentId),
              eq(tasks.listId, parentMeta.listId),
              isNull(tasks.deletedAt),
            ),
          )
          .for('share')
          .limit(1);
        if (!parent) throw notFound();
        if (input.listId !== undefined && input.listId !== parent.listId) {
          throw badRequest('subtask_list_mismatch');
        }
        if (parent.parentId !== null) {
          throw badRequest('max_subtask_depth_exceeded');
        }
        if (input.rrule !== null) {
          throw badRequest('subtask_cannot_recur');
        }
        resolvedListId = parent.listId;
      } else {
        if (input.listId === undefined) {
          throw badRequest('list_id_required');
        }
        const lockedLists = await lockActiveListsForShare(tx, userId, [input.listId], true);
        if (testHooks?.afterListLock) {
          await testHooks.afterListLock(await getBackendPid(tx));
        }
        const listInfo = lockedLists.get(input.listId)!;
        resolvedListId = input.listId;

        if (input.tagIds && input.tagIds.length > 0) {
          await lockOwnerTagsForShare(tx, listInfo.ownerId, input.tagIds);
        }
      }

      // Validate recurrence satisfiability and reminder compatibility before touching the DB.
      try {
        if (input.rrule !== null && input.dueDate !== null) {
          assertHasOccurrence(input.rrule, parseIsoPlainDate(input.dueDate));
        }
        for (const r of input.reminders ?? []) {
          assertReminderCompatibleWithDateKind(input.dateKind, toCoreReminderFromInput(r));
        }
      } catch (err) {
        mapDomainError(err);
      }

      const nowTs = instantToDbTimestamp(now);
      const sortKey = input.sortKey ?? (await nextTaskSortKey(tx, resolvedListId, input.parentId));
      const normalizedDueTime =
        input.dueTime !== null ? normalizeWallClockTime(input.dueTime) : null;
      const dueAt = computeDueAtDb(
        input.dateKind,
        input.dueDate,
        normalizedDueTime,
        input.timeZone,
      );

      const [inserted] = await tx
        .insert(tasks)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          listId: resolvedListId,
          parentId: input.parentId,
          createdBy: userId,
          title: input.title,
          description: input.description,
          priority: input.priority,
          status: 'open',
          sortKey,
          dateKind: input.dateKind,
          dueDate: input.dueDate,
          dueTime: normalizedDueTime,
          timeZone: input.timeZone,
          dueAt,
          rrule: input.rrule,
          repeatFrom: input.repeatFrom,
          seriesStart: input.rrule !== null ? input.dueDate : null,
          occurrenceCount: 0,
          createFingerprint,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('task insert returned no row');

      // Insert optional initial task tags.
      if (input.tagIds && input.tagIds.length > 0) {
        await tx
          .insert(taskTags)
          .values(input.tagIds.map((tagId) => ({ taskId: inserted.id, tagId })));
      }

      // Insert optional initial checklist items.
      if (input.checklist && input.checklist.length > 0) {
        const autoKeys = generateNKeysBetween(null, null, input.checklist.length);
        await tx.insert(checklistItems).values(
          input.checklist.map((item, idx) => ({
            ...(item.id !== undefined ? { id: item.id } : {}),
            taskId: inserted.id,
            text: item.text,
            checked: item.checked,
            checkedAt: item.checked ? nowTs : null,
            sortKey: item.sortKey ?? autoKeys[idx]!,
            createdAt: nowTs,
            updatedAt: nowTs,
            version: 1,
          })),
        );
      }

      // Insert optional initial reminders and materialize pending reminder_jobs.
      let insertedReminders: ReminderRow[] = [];
      if (input.reminders && input.reminders.length > 0) {
        insertedReminders = await tx
          .insert(reminders)
          .values(
            input.reminders.map((r) => ({
              ...(r.id !== undefined ? { id: r.id } : {}),
              taskId: inserted.id,
              triggerType: 'time',
              offsetMinutes: r.kind === 'offset' ? r.offsetMinutes : null,
              daysBefore: r.kind === 'allday' ? r.daysBefore : null,
              atTime:
                r.kind === 'allday'
                  ? normalizeWallClockTime(r.atTime ?? userSettings.defaultAlldayReminderTime)
                  : null,
              createdAt: nowTs,
              updatedAt: nowTs,
              version: 1,
            })),
          )
          .returning();
      }

      await materializeReminderJobsForTask(tx, {
        task: inserted,
        activeReminders: insertedReminders,
        userId,
        userTimeZone: userSettings.timeZone,
        defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      });

      const [hydrated] = await hydrateTasks(tx, userId, [inserted]);
      return { task: hydrated!, created: true };
    });
  };

  try {
    return await attempt();
  } catch (error) {
    const pgCode = databaseErrorCode(error);
    const pgConstraint = databaseErrorConstraint(error);

    // Handle `tasks_pkey` unique violation (concurrent same-user retry or foreign task ID)
    // using the same single-snapshot REPEATABLE READ READ ONLY lookup + hydration.
    if (input.id !== undefined && pgCode === '23505' && pgConstraint === 'tasks_pkey') {
      const resolved = await resolveExistingCreate(db, userId, input.id, createFingerprint, {
        missingBehavior: 'not-found',
        ...(testHooks?.afterRetryRowRead ? { afterRowRead: testHooks.afterRetryRowRead } : {}),
      });
      return resolved!;
    }

    // Handle inline checklist/reminder client-ID collision on a brand-new task.
    if (pgCode === '23505' && pgConstraint === 'checklist_items_pkey') {
      const suppliedIds = (input.checklist ?? [])
        .map((i) => i.id)
        .filter((id): id is string => id !== undefined);
      if (suppliedIds.length > 0) {
        const visible = await db
          .select({ id: checklistItems.id })
          .from(checklistItems)
          .innerJoin(tasks, eq(tasks.id, checklistItems.taskId))
          .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
          .innerJoin(lists, eq(lists.id, tasks.listId))
          .where(
            and(
              inArray(checklistItems.id, suppliedIds),
              eq(listMembers.userId, userId),
              isNull(lists.deletedAt),
            ),
          )
          .limit(1);
        if (visible.length > 0) {
          throw conflict('id_conflict');
        }
        throw notFound();
      }
    }

    if (pgCode === '23505' && pgConstraint === 'reminders_pkey') {
      const suppliedIds = (input.reminders ?? [])
        .map((r) => r.id)
        .filter((id): id is string => id !== undefined);
      if (suppliedIds.length > 0) {
        const visible = await db
          .select({ id: reminders.id })
          .from(reminders)
          .innerJoin(tasks, eq(tasks.id, reminders.taskId))
          .innerJoin(listMembers, eq(listMembers.listId, tasks.listId))
          .innerJoin(lists, eq(lists.id, tasks.listId))
          .where(
            and(
              inArray(reminders.id, suppliedIds),
              eq(listMembers.userId, userId),
              isNull(lists.deletedAt),
            ),
          )
          .limit(1);
        if (visible.length > 0) {
          throw conflict('id_conflict');
        }
        throw notFound();
      }
    }

    throw error;
  }
}

export async function updateTask(
  db: Db,
  userId: string,
  taskId: string,
  input: UpdateTaskInput,
  now: Temporal.Instant,
): Promise<TaskDto> {
  return db.transaction(async (tx) => {
    // Global lock order: users -> lists (FOR SHARE, sorted) -> tags (FOR SHARE, sorted)
    // -> target task (FOR UPDATE) -> subtasks (FOR UPDATE) -> reminder_jobs -> deliveries.
    const userSettings = await readUserSettingsForShare(tx, userId);

    const [taskMeta] = await tx
      .select({ listId: tasks.listId, parentId: tasks.parentId })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)))
      .limit(1);
    if (!taskMeta) throw notFound();

    if (
      input.listId !== undefined &&
      input.listId !== taskMeta.listId &&
      taskMeta.parentId !== null
    ) {
      throw badRequest('cannot_move_subtask_independently');
    }

    const listsToLock =
      input.listId !== undefined && input.listId !== taskMeta.listId
        ? [taskMeta.listId, input.listId]
        : [taskMeta.listId];
    const lockedLists = await lockActiveListsForShare(tx, userId, listsToLock, true);
    const sourceListOwnerId = lockedLists.get(taskMeta.listId)!.ownerId;
    const targetListIdForTags = input.listId ?? taskMeta.listId;
    const targetListOwnerId = lockedLists.get(targetListIdForTags)!.ownerId;

    if (input.tagIds !== undefined && input.tagIds.length > 0) {
      await lockOwnerTagsForShare(tx, targetListOwnerId, input.tagIds);
    }

    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (task.listId !== taskMeta.listId || task.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }

    const nowTs = instantToDbTimestamp(now);

    // List move validation + lock all subtasks (active and soft-deleted) if moving a parent.
    let nextListId = task.listId;
    const isMovingList = input.listId !== undefined && input.listId !== task.listId;
    let lockedSubtasksForMove: TaskRow[] = [];
    if (isMovingList) {
      if (task.parentId !== null) {
        throw badRequest('cannot_move_subtask_independently');
      }
      nextListId = input.listId!;
      // Lock every child (including soft-deleted ones) in ascending id order because the
      // composite FK `tasks_parent_id_list_id_fkey ON UPDATE CASCADE` moves all of them.
      lockedSubtasksForMove = await tx
        .select()
        .from(tasks)
        .where(eq(tasks.parentId, task.id))
        .orderBy(asc(tasks.id))
        .for('update');
    }

    // Merge and validate date fields.
    const nextDateKind = (input.dateKind ?? task.dateKind) as TaskDateKind;
    const rawDateCandidate =
      nextDateKind === 'none'
        ? {
            dateKind: 'none' as const,
            dueDate: input.dueDate !== undefined ? input.dueDate : null,
            dueTime: input.dueTime !== undefined ? input.dueTime : null,
            timeZone: input.timeZone !== undefined ? input.timeZone : null,
          }
        : nextDateKind === 'allday'
          ? {
              dateKind: 'allday' as const,
              dueDate: input.dueDate !== undefined ? input.dueDate : task.dueDate,
              dueTime: input.dueTime !== undefined ? input.dueTime : null,
              timeZone: input.timeZone !== undefined ? input.timeZone : null,
            }
          : {
              dateKind: 'datetime' as const,
              dueDate: input.dueDate !== undefined ? input.dueDate : task.dueDate,
              dueTime: input.dueTime !== undefined ? input.dueTime : task.dueTime,
              timeZone: input.timeZone !== undefined ? input.timeZone : task.timeZone,
            };

    const parsedDate = taskDateInputSchema.safeParse(rawDateCandidate);
    if (!parsedDate.success) {
      throw badRequest(parsedDate.error.issues[0]?.message ?? 'invalid_task_date');
    }

    const nextDueDate = parsedDate.data.dueDate;
    const nextDueTime =
      parsedDate.data.dueTime !== null ? normalizeWallClockTime(parsedDate.data.dueTime) : null;
    const nextTimeZone = parsedDate.data.timeZone;

    // Merge and validate recurrence fields.
    let nextRRule = task.rrule;
    let nextRepeatFrom = task.repeatFrom as RepeatFrom | null;
    let nextSeriesStart = task.seriesStart;
    let nextOccurrenceCount = task.occurrenceCount;

    if (nextDateKind === 'none') {
      if (
        (input.rrule !== undefined && input.rrule !== null) ||
        (input.repeatFrom !== undefined && input.repeatFrom !== null)
      ) {
        throw badRequest('recurrence_requires_date');
      }
      nextRRule = null;
      nextRepeatFrom = null;
      nextSeriesStart = null;
      nextOccurrenceCount = 0;
    } else if (input.rrule !== undefined || input.repeatFrom !== undefined) {
      if (input.rrule === null) {
        if (input.repeatFrom !== undefined && input.repeatFrom !== null) {
          throw badRequest('invalid_recurrence');
        }
        nextRRule = null;
        nextRepeatFrom = null;
        nextSeriesStart = null;
        nextOccurrenceCount = 0;
      } else {
        if (task.parentId !== null) {
          throw badRequest('subtask_cannot_recur');
        }
        const candRRule = input.rrule !== undefined ? input.rrule : task.rrule;
        const candRepeatFrom = input.repeatFrom !== undefined ? input.repeatFrom : task.repeatFrom;
        if (candRRule === null || candRepeatFrom === null) {
          throw badRequest('invalid_recurrence');
        }
        const recParsed = taskRecurrenceInputSchema.safeParse({
          rrule: candRRule,
          repeatFrom: candRepeatFrom,
        });
        if (!recParsed.success) {
          throw badRequest(recParsed.error.issues[0]?.message ?? 'invalid_recurrence');
        }
        nextRRule = recParsed.data.rrule;
        nextRepeatFrom = recParsed.data.repeatFrom;

        const recurrenceChanged =
          nextRRule !== task.rrule || nextRepeatFrom !== (task.repeatFrom as RepeatFrom | null);
        if (recurrenceChanged) {
          // SPEC §5.4: editing the canonical RRULE or changing repeatFrom restarts the series.
          nextSeriesStart = nextDueDate;
          nextOccurrenceCount = 0;
        } else if (
          nextSeriesStart === null ||
          Temporal.PlainDate.compare(
            parseIsoPlainDate(nextDueDate!),
            parseIsoPlainDate(nextSeriesStart),
          ) < 0
        ) {
          // Moving the due date before series_start without a recurrence change re-anchors
          // series_start (the rule is enumerated from the anchor) while preserving occurrence_count.
          nextSeriesStart = nextDueDate;
        }
        try {
          assertHasOccurrence(nextRRule, parseIsoPlainDate(nextSeriesStart!));
        } catch (err) {
          mapDomainError(err);
        }
      }
    } else if (nextRRule !== null && nextDueDate !== null) {
      if (
        nextSeriesStart === null ||
        Temporal.PlainDate.compare(
          parseIsoPlainDate(nextDueDate),
          parseIsoPlainDate(nextSeriesStart),
        ) < 0
      ) {
        // Moving the due date before series_start without a recurrence change re-anchors
        // series_start while preserving occurrence_count.
        nextSeriesStart = nextDueDate;
      }
      try {
        assertHasOccurrence(nextRRule, parseIsoPlainDate(nextSeriesStart));
      } catch (err) {
        mapDomainError(err);
      }
    }

    // Validate & update reminders.
    const existingReminders = await tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.createdAt), asc(reminders.id));

    let activeReminders: ReminderRow[] = existingReminders;
    let remindersChanged = false;

    if (nextDateKind === 'none') {
      if (input.reminders !== undefined && input.reminders.length > 0) {
        throw badRequest('incompatible_reminder_kind');
      }
      if (existingReminders.length > 0) {
        // SPEC §5.5: changing date type to "no date" removes reminders.
        await tx
          .update(reminders)
          .set({ deletedAt: nowTs, updatedAt: nowTs, version: sql`${reminders.version} + 1` })
          .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)));
        activeReminders = [];
        remindersChanged = true;
      }
    } else if (input.reminders !== undefined) {
      try {
        for (const r of input.reminders) {
          assertReminderCompatibleWithDateKind(nextDateKind, toCoreReminderFromInput(r));
        }
      } catch (err) {
        mapDomainError(err);
      }
      if (existingReminders.length > 0) {
        await tx
          .update(reminders)
          .set({ deletedAt: nowTs, updatedAt: nowTs, version: sql`${reminders.version} + 1` })
          .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)));
      }
      activeReminders =
        input.reminders.length > 0
          ? await tx
              .insert(reminders)
              .values(
                input.reminders.map((r) => ({
                  taskId: task.id,
                  triggerType: 'time',
                  offsetMinutes: r.kind === 'offset' ? r.offsetMinutes : null,
                  daysBefore: r.kind === 'allday' ? r.daysBefore : null,
                  atTime:
                    r.kind === 'allday'
                      ? normalizeWallClockTime(r.atTime ?? userSettings.defaultAlldayReminderTime)
                      : null,
                  createdAt: nowTs,
                  updatedAt: nowTs,
                  version: 1,
                })),
              )
              .returning()
          : [];
      remindersChanged = true;
    } else {
      // Existing reminders must be compatible with the resulting date_kind (SPEC §5.5).
      try {
        for (const r of existingReminders) {
          if (r.triggerType === 'time') {
            assertReminderCompatibleWithDateKind(nextDateKind, toCoreReminderDefinition(r));
          }
        }
      } catch (err) {
        mapDomainError(err);
      }
    }

    const nextDueAt = computeDueAtDb(nextDateKind, nextDueDate, nextDueTime, nextTimeZone);
    const nextVersion = task.version + 1;
    const nextSortKey =
      input.sortKey !== undefined
        ? input.sortKey
        : isMovingList
          ? await nextTaskSortKey(tx, nextListId, null)
          : task.sortKey;

    const [updated] = await tx
      .update(tasks)
      .set({
        title: input.title ?? task.title,
        description: input.description ?? task.description,
        priority: input.priority ?? task.priority,
        listId: nextListId,
        sortKey: nextSortKey,
        dateKind: nextDateKind,
        dueDate: nextDueDate,
        dueTime: nextDueTime,
        timeZone: nextTimeZone,
        dueAt: nextDueAt,
        rrule: nextRRule,
        repeatFrom: nextRepeatFrom,
        seriesStart: nextSeriesStart,
        occurrenceCount: nextOccurrenceCount,
        updatedAt: nowTs,
        version: nextVersion,
      })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!updated) throw notFound();

    // Replace parent task tags when explicitly provided.
    if (input.tagIds !== undefined) {
      await tx.delete(taskTags).where(eq(taskTags.taskId, task.id));
      if (input.tagIds.length > 0) {
        await tx.insert(taskTags).values(input.tagIds.map((tagId) => ({ taskId: task.id, tagId })));
      }
    }

    // On cross-owner moves, strip tags not owned by the target list owner from the parent (when
    // tagIds was omitted) and from every moved child (active and soft-deleted), regardless of
    // whether tagIds was sent for the parent.
    if (isMovingList && targetListOwnerId !== sourceListOwnerId) {
      const crossOwnerCleanupTaskIds = [
        ...(input.tagIds === undefined ? [task.id] : []),
        ...lockedSubtasksForMove.map((s) => s.id),
      ];
      if (crossOwnerCleanupTaskIds.length > 0) {
        await tx
          .delete(taskTags)
          .where(
            and(
              inArray(taskTags.taskId, crossOwnerCleanupTaskIds),
              sql`EXISTS (SELECT 1 FROM tags tg WHERE tg.id = ${taskTags.tagId} AND tg.owner_id <> ${targetListOwnerId})`,
            ),
          );
      }
    }

    // Bump version/updatedAt on moved active subtasks (composite FK ON UPDATE CASCADE already moved list_id).
    const activeMovedSubtasks = lockedSubtasksForMove.filter((s) => s.deletedAt === null);
    if (activeMovedSubtasks.length > 0) {
      await tx
        .update(tasks)
        .set({ updatedAt: nowTs, version: sql`${tasks.version} + 1` })
        .where(
          inArray(
            tasks.id,
            activeMovedSubtasks.map((s) => s.id),
          ),
        );
    }

    const scheduleAffected =
      remindersChanged ||
      nextDateKind !== task.dateKind ||
      nextDueDate !== task.dueDate ||
      nextDueTime !== task.dueTime ||
      nextTimeZone !== task.timeZone ||
      nextRRule !== task.rrule ||
      nextRepeatFrom !== task.repeatFrom;

    if (scheduleAffected) {
      await materializeReminderJobsForTask(tx, {
        task: updated,
        activeReminders,
        userId,
        userTimeZone: userSettings.timeZone,
        defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      });
    }

    const [hydrated] = await hydrateTasks(tx, userId, [updated]);
    return hydrated!;
  });
}

export async function deleteTask(
  db: Db,
  userId: string,
  taskId: string,
  options: { version?: number | undefined },
  now: Temporal.Instant,
): Promise<DeleteTaskResponse> {
  return db.transaction(async (tx) => {
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (options.version !== undefined && task.version !== options.version) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }

    const subtasks = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.parentId, task.id), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.id))
      .for('update');

    const nowTs = instantToDbTimestamp(now);
    const nextVersion = task.version + 1;
    const deleteBatchId = uuidv7();

    await tx
      .update(tasks)
      .set({ deletedAt: nowTs, deleteBatchId, updatedAt: nowTs, version: nextVersion })
      .where(eq(tasks.id, task.id));

    if (subtasks.length > 0) {
      await tx
        .update(tasks)
        .set({
          deletedAt: nowTs,
          deleteBatchId,
          updatedAt: nowTs,
          version: sql`${tasks.version} + 1`,
        })
        .where(
          inArray(
            tasks.id,
            subtasks.map((s) => s.id),
          ),
        );
    }

    await cancelPendingReminderJobs(tx, [task.id, ...subtasks.map((s) => s.id)]);

    return {
      id: task.id,
      version: nextVersion,
      deletedAt: now.toString(),
    };
  });
}

/** Narrowly scoped test-only hooks for deterministic concurrency tests on `restoreTask`. */
export interface RestoreTaskTestHooks {
  /** Invoked inside the write transaction immediately after acquiring `lists FOR SHARE`. */
  afterListLock?: (holderPid: number) => Promise<void> | void;
}

export async function restoreTask(
  db: Db,
  userId: string,
  taskId: string,
  input: RestoreTaskInput,
  now: Temporal.Instant,
  testHooks?: RestoreTaskTestHooks,
): Promise<TaskDto> {
  return db.transaction(async (tx) => {
    // Global lock order: users -> lists (FOR SHARE) -> parent task (FOR SHARE)
    // -> target task (FOR UPDATE) -> deleted subtasks (FOR UPDATE) -> reminder_jobs -> deliveries.
    const userSettings = await readUserSettingsForShare(tx, userId);

    const [taskMeta] = await tx
      .select({ listId: tasks.listId, parentId: tasks.parentId })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), visibleTaskCondition(userId)))
      .limit(1);
    if (!taskMeta) throw notFound();

    await lockActiveListsForShare(tx, userId, [taskMeta.listId], true);
    if (testHooks?.afterListLock) {
      await testHooks.afterListLock(await getBackendPid(tx));
    }

    let parent: { id: string; deletedAt: Date | null } | undefined;
    if (taskMeta.parentId !== null) {
      [parent] = await tx
        .select({ id: tasks.id, deletedAt: tasks.deletedAt })
        .from(tasks)
        .where(eq(tasks.id, taskMeta.parentId))
        .for('share')
        .limit(1);
    }

    const task = await lockMemberTask(tx, userId, taskId, {
      includeDeleted: true,
      requireWrite: true,
    });
    if (task.listId !== taskMeta.listId) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }
    if (task.deletedAt === null) {
      throw conflict('cannot_restore');
    }
    if (task.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }
    if (!isWithinUndoWindow(now, dbTimestampToInstant(task.deletedAt))) {
      throw conflict('cannot_restore');
    }

    if (task.parentId !== null) {
      if (!parent || parent.deletedAt !== null) {
        throw conflict('cannot_restore');
      }
    }

    const nowTs = instantToDbTimestamp(now);

    const deletedSubtasks =
      task.deleteBatchId !== null
        ? await tx
            .select()
            .from(tasks)
            .where(
              and(
                eq(tasks.parentId, task.id),
                isNotNull(tasks.deletedAt),
                eq(tasks.deleteBatchId, task.deleteBatchId),
              ),
            )
            .orderBy(asc(tasks.id))
            .for('update')
        : [];

    const [restored] = await tx
      .update(tasks)
      .set({ deletedAt: null, deleteBatchId: null, updatedAt: nowTs, version: task.version + 1 })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!restored) throw notFound();

    const restoredSubtasks: TaskRow[] = [];
    for (const sub of deletedSubtasks) {
      const [restoredSub] = await tx
        .update(tasks)
        .set({ deletedAt: null, deleteBatchId: null, updatedAt: nowTs, version: sub.version + 1 })
        .where(eq(tasks.id, sub.id))
        .returning();
      if (restoredSub) restoredSubtasks.push(restoredSub);
    }

    // Regenerate pending reminder_jobs for restored task and restored subtasks.
    for (const target of [restored, ...restoredSubtasks]) {
      const activeReminders = await tx
        .select()
        .from(reminders)
        .where(and(eq(reminders.taskId, target.id), isNull(reminders.deletedAt)))
        .orderBy(asc(reminders.createdAt), asc(reminders.id));
      await materializeReminderJobsForTask(tx, {
        task: target,
        activeReminders,
        userId,
        userTimeZone: userSettings.timeZone,
        defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      });
    }

    const [hydrated] = await hydrateTasks(tx, userId, [restored]);
    return hydrated!;
  });
}

// --- Reopen & Duplicate -------------------------------------------------------------------------

function computeDuplicateTaskFingerprint(sourceTaskId: string, input: DuplicateTaskInput): string {
  const canonical = {
    op: 'duplicate' as const,
    sourceTaskId,
    title: input.title ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Reopens a completed non-recurring task, subtask, or series-ended recurring task.
 *
 * - Appends a durable `kind = 'reopened'` reversal row to `task_completions` referencing the
 *   current completion it supersedes (when a completion row exists — cascade-completed subtasks
 *   have no row of their own), preserving strictly append-only history.
 * - Clears `completed_at`/`completed_by`, sets `status = 'open'`, bumps `version`.
 * - For series-ended recurring tasks, restores `status = 'open'` on the last occurrence without
 *   advancing, restoring `occurrence_count` from the ending completion's snapshot ONLY if the
 *   task still belongs to the series that ended (rule unchanged since that completion).
 * - Reopening a subtask whose parent is completed reopens the subtask alone.
 * - Regenerates pending `reminder_jobs` ONLY for strictly future fire times (`fire_at > now`).
 */
export async function reopenTask(
  db: Db,
  userId: string,
  taskId: string,
  input: ReopenTaskInput,
  now: Temporal.Instant,
): Promise<TaskDto> {
  return db.transaction(async (tx) => {
    // Global lock order: users (FOR SHARE) -> lists (FOR SHARE) -> parent task (FOR SHARE)
    // -> target task (FOR UPDATE) -> reminder_jobs -> deliveries.
    const userSettings = await readUserSettingsForShare(tx, userId);

    const [taskMeta] = await tx
      .select({ listId: tasks.listId, parentId: tasks.parentId })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)))
      .limit(1);
    if (!taskMeta) throw notFound();

    await lockActiveListsForShare(tx, userId, [taskMeta.listId], true);

    if (taskMeta.parentId !== null) {
      // Parent may be completed; lock FOR SHARE to preserve parent -> child lock order without modifying it.
      await lockMemberTask(tx, userId, taskMeta.parentId, { lockMode: 'share' });
    }

    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (task.listId !== taskMeta.listId || task.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }
    if (task.status !== 'completed') {
      throw conflict('not_completed');
    }

    // Assumes one transaction never inserts two completion rows for the same task.
    // Compare `completed_at` inside PostgreSQL against the locked `tasks` row so microsecond
    // precision is preserved (avoiding JS `Date` millisecond truncation).
    const [currentCompletion] =
      task.completedAt !== null
        ? await tx
            .select({
              id: taskCompletions.id,
              occurrenceDate: taskCompletions.occurrenceDate,
              occurrenceTime: taskCompletions.occurrenceTime,
              snapshot: taskCompletions.snapshot,
            })
            .from(taskCompletions)
            .innerJoin(tasks, eq(tasks.id, taskCompletions.taskId))
            .where(
              and(
                eq(taskCompletions.taskId, task.id),
                eq(taskCompletions.completedAt, tasks.completedAt),
                isCurrentCompletionSql({ id: taskCompletions.id, kind: taskCompletions.kind }),
              ),
            )
            .orderBy(
              sql`${taskCompletions.completedAt} DESC`,
              sql`COALESCE((${taskCompletions.snapshot}->>'taskVersion')::int, -1) DESC`,
              sql`${taskCompletions.id} DESC`,
            )
            .limit(1)
        : [];

    // Restore occurrence_count ONLY if the task still belongs to the recurring series that ended
    // (same canonical rrule and repeatFrom, and occurrence_count was not reset by a rule edit
    // while completed).
    const snapTask = (currentCompletion?.snapshot as Partial<TaskCompletionSnapshot> | undefined)
      ?.task;
    const stillInEndedSeries =
      task.rrule !== null &&
      snapTask !== undefined &&
      snapTask.rrule !== null &&
      snapTask.rrule === task.rrule &&
      snapTask.repeatFrom === task.repeatFrom &&
      typeof snapTask.occurrenceCount === 'number' &&
      Number.isSafeInteger(snapTask.occurrenceCount) &&
      snapTask.occurrenceCount >= 0 &&
      task.occurrenceCount > snapTask.occurrenceCount;

    const nextOccurrenceCount = stillInEndedSeries
      ? snapTask.occurrenceCount
      : task.occurrenceCount;

    const nowTs = instantToDbTimestamp(now);

    if (currentCompletion !== undefined) {
      await tx.insert(taskCompletions).values({
        taskId: task.id,
        occurrenceDate: currentCompletion.occurrenceDate,
        occurrenceTime: currentCompletion.occurrenceTime,
        completedAt: nowTs,
        completedBy: userId,
        kind: 'reopened',
        revertsId: currentCompletion.id,
        snapshot: { taskVersion: task.version },
      });
    }

    const [reopened] = await tx
      .update(tasks)
      .set({
        status: 'open',
        completedAt: null,
        completedBy: null,
        occurrenceCount: nextOccurrenceCount,
        updatedAt: nowTs,
        version: task.version + 1,
      })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!reopened) throw notFound();

    const activeReminders = await tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.taskId, reopened.id), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.createdAt), asc(reminders.id));

    await materializeReminderJobsForTask(tx, {
      task: reopened,
      activeReminders,
      userId,
      userTimeZone: userSettings.timeZone,
      defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      onlyFutureAfter: now,
    });

    const [hydrated] = await hydrateTasks(tx, userId, [reopened]);
    return hydrated!;
  });
}

/**
 * Narrowly scoped test-only hooks for deterministic concurrency and retry-recovery tests on
 * `duplicateTask`. Production callers never pass this argument.
 */
export interface DuplicateTaskTestHooks {
  /**
   * Invoked inside the write transaction immediately after locking `tags FOR SHARE` and before
   * locking the source task tree (receives the 0-based retry attempt index).
   */
  afterTagLock?: (attempt: number) => Promise<void> | void;
  /**
   * When true, skips the pre-write retry lookup so a retry for an existing task ID deterministically
   * hits the `tasks_pkey` unique-violation recovery path.
   */
  skipPreWriteRetryLookup?: boolean;
  /**
   * Invoked after `tasks_pkey` unique violation rolls back the write transaction and before
   * `resolveExistingDuplicate` runs, allowing deterministic tests of source changes before recovery.
   */
  beforeUniqueViolationRecovery?: () => Promise<void> | void;
}

async function resolveExistingDuplicate(
  db: Db,
  userId: string,
  sourceTaskId: string,
  taskId: string,
  createFingerprint: string,
  options: { readonly missingBehavior: 'return-null' | 'not-found' },
): Promise<{ task: TaskDto; created: boolean } | null> {
  return db.transaction(
    async (tx) => {
      // Authorize active source write access FIRST in this snapshot before resolving client IDs,
      // so foreign, nonexistent, or soft-deleted sources return 404 (or 403 for viewer) rather
      // than leaking 409 id_conflict or returning 200 after source deletion.
      const [sourceRow] = await tx
        .select({ id: tasks.id, listId: tasks.listId, parentId: tasks.parentId })
        .from(tasks)
        .where(
          and(eq(tasks.id, sourceTaskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)),
        )
        .limit(1);
      if (!sourceRow) {
        throw notFound();
      }
      await assertListMembership(tx, userId, sourceRow.listId, true);
      if (sourceRow.parentId !== null) {
        const [parentRow] = await tx
          .select({ id: tasks.id })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, sourceRow.parentId),
              isNull(tasks.deletedAt),
              visibleTaskCondition(userId),
            ),
          )
          .limit(1);
        if (!parentRow) {
          throw notFound();
        }
      }

      const [existing] = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), visibleTaskCondition(userId)))
        .limit(1);
      if (!existing) {
        if (options.missingBehavior === 'not-found') {
          // Exists in DB (tasks_pkey) but belongs to a list the caller cannot see.
          throw notFound();
        }
        return null;
      }
      if (
        existing.deletedAt === null &&
        existing.createFingerprint !== null &&
        existing.createFingerprint === createFingerprint
      ) {
        const [hydrated] = await hydrateTasks(tx, userId, [existing]);
        return { task: hydrated!, created: false };
      }
      throw conflict('id_conflict');
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/**
 * Atomically duplicates a task or subtask into the same list (and same parent for subtasks),
 * placed right after the original via fractional indexing (or immediately after the tied group
 * when pre-existing siblings already share the source's `sort_key`).
 *
 * - Copies title (or applies optional `title`), description, priority, active tags, date fields,
 *   recurrence (restarting `seriesStart = dueDate`, `occurrenceCount = 0`), unchecked checklist items,
 *   reminders (materializing pending `reminder_jobs` only for strictly future fire times), and — for
 *   top-level tasks — all non-deleted subtasks (including completed ones), each recreated as `open`
 *   with its tags, unchecked checklist items, and reminders (+ future-only pending `reminder_jobs`).
 * - Authorizes active source write access before resolving client UUIDv7 idempotency retries (both
 *   pre-write and on `tasks_pkey` unique-violation recovery).
 */
export async function duplicateTask(
  db: Db,
  userId: string,
  sourceTaskId: string,
  input: DuplicateTaskInput,
  now: Temporal.Instant,
  testHooks?: DuplicateTaskTestHooks,
): Promise<{ task: TaskDto; created: boolean }> {
  const createFingerprint = computeDuplicateTaskFingerprint(sourceTaskId, input);

  if (input.id !== undefined && !testHooks?.skipPreWriteRetryLookup) {
    const resolved = await resolveExistingDuplicate(
      db,
      userId,
      sourceTaskId,
      input.id,
      createFingerprint,
      { missingBehavior: 'return-null' },
    );
    if (resolved) {
      return resolved;
    }
  }

  const attempt = async (): Promise<{ task: TaskDto; created: boolean }> => {
    for (let retry = 0; retry < 4; retry += 1) {
      const outcome = await db.transaction(async (tx) => {
        const [sourceMeta] = await tx
          .select({ listId: tasks.listId, parentId: tasks.parentId })
          .from(tasks)
          .where(
            and(eq(tasks.id, sourceTaskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)),
          )
          .limit(1);
        if (!sourceMeta) throw notFound();

        // Global lock order: users (FOR SHARE) -> lists (FOR SHARE) -> tags (FOR SHARE, id ASC)
        // -> parent task (FOR SHARE) -> source task (FOR SHARE) -> subtasks (FOR SHARE, id ASC).
        // Sort-key ties under concurrent creates/duplicates break deterministically by `id`.
        const userSettings = await readUserSettingsForShare(tx, userId);
        const lockedLists = await lockActiveListsForShare(tx, userId, [sourceMeta.listId], true);
        const listInfo = lockedLists.get(sourceMeta.listId)!;

        const lockedTagRows = await tx
          .select({ id: tags.id })
          .from(tags)
          .where(
            and(
              eq(tags.ownerId, listInfo.ownerId),
              isNull(tags.deletedAt),
              sql`EXISTS (
                SELECT 1 FROM task_tags tt
                JOIN tasks t ON t.id = tt.task_id
                WHERE tt.tag_id = ${tags.id}
                  AND t.deleted_at IS NULL
                  AND (t.id = ${sourceTaskId}::uuid OR t.parent_id = ${sourceTaskId}::uuid)
              )`,
            ),
          )
          .orderBy(asc(tags.id))
          .for('share');
        const lockedTagIds = new Set(lockedTagRows.map((r) => r.id));

        if (testHooks?.afterTagLock) {
          await testHooks.afterTagLock(retry);
        }

        if (sourceMeta.parentId !== null) {
          await lockMemberTask(tx, userId, sourceMeta.parentId, { lockMode: 'share' });
        }

        const source = await lockMemberTask(tx, userId, sourceTaskId, {
          requireWrite: true,
          lockMode: 'share',
        });
        if (source.listId !== sourceMeta.listId || source.parentId !== sourceMeta.parentId) {
          return null;
        }

        const lockedSubtasks =
          source.parentId === null
            ? await tx
                .select()
                .from(tasks)
                .where(and(eq(tasks.parentId, source.id), isNull(tasks.deletedAt)))
                .orderBy(asc(tasks.id))
                .for('share')
            : [];
        const orderedSubtasks = [...lockedSubtasks].sort((a, b) => {
          if (a.sortKey < b.sortKey) return -1;
          if (a.sortKey > b.sortKey) return 1;
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });

        // Place right after the original among non-deleted siblings in the same list/parent.
        // Searches for the first sibling with a strictly greater `sort_key`; when pre-existing
        // siblings already share `source.sortKey`, the copy lands immediately after the tied
        // group (before the next strictly greater key) without re-keying existing siblings.
        const [nextSibling] = await tx
          .select({ sortKey: tasks.sortKey })
          .from(tasks)
          .where(
            and(
              eq(tasks.listId, source.listId),
              source.parentId === null
                ? isNull(tasks.parentId)
                : eq(tasks.parentId, source.parentId),
              isNull(tasks.deletedAt),
              sql`${tasks.sortKey} > ${source.sortKey}`,
            ),
          )
          .orderBy(asc(tasks.sortKey))
          .limit(1);
        const duplicateSortKey = generateKeyBetween(source.sortKey, nextSibling?.sortKey ?? null);

        const sourceIds = [source.id, ...orderedSubtasks.map((s) => s.id)];
        const [sourceChecklist, sourceReminders, sourceTaskTags] = await Promise.all([
          tx
            .select()
            .from(checklistItems)
            .where(and(inArray(checklistItems.taskId, sourceIds), isNull(checklistItems.deletedAt)))
            .orderBy(asc(checklistItems.sortKey), asc(checklistItems.id)),
          tx
            .select()
            .from(reminders)
            .where(and(inArray(reminders.taskId, sourceIds), isNull(reminders.deletedAt)))
            .orderBy(asc(reminders.createdAt), asc(reminders.id)),
          tx
            .select({
              taskId: taskTags.taskId,
              tagId: taskTags.tagId,
              activeForOwner: sql<boolean>`(${tags.ownerId} = ${listInfo.ownerId}::uuid AND ${tags.deletedAt} IS NULL)`,
            })
            .from(taskTags)
            .innerJoin(tags, eq(tags.id, taskTags.tagId))
            .where(inArray(taskTags.taskId, sourceIds))
            .orderBy(asc(taskTags.tagId)),
        ]);

        const checklistBySource = new Map<string, ChecklistRow[]>();
        for (const item of sourceChecklist) {
          const arr = checklistBySource.get(item.taskId) ?? [];
          arr.push(item);
          checklistBySource.set(item.taskId, arr);
        }

        const remindersBySource = new Map<string, ReminderRow[]>();
        for (const rem of sourceReminders) {
          const arr = remindersBySource.get(rem.taskId) ?? [];
          if (arr.length < MAX_REMINDERS_PER_TASK) {
            arr.push(rem);
          }
          remindersBySource.set(rem.taskId, arr);
        }

        const tagIdsBySource = new Map<string, string[]>();
        for (const row of sourceTaskTags) {
          if (!row.activeForOwner) continue;
          if (!lockedTagIds.has(row.tagId)) {
            // A concurrent edit attached an active owner-scoped tag after `tags FOR SHARE` and
            // before locking the source tree. Retry the transaction so all attached active tags
            // are locked BEFORE tasks, preserving the global `tags -> tasks` lock order.
            return null;
          }
          const arr = tagIdsBySource.get(row.taskId) ?? [];
          if (arr.length < MAX_TAGS_PER_TASK) {
            arr.push(row.tagId);
          }
          tagIdsBySource.set(row.taskId, arr);
        }

        const nowTs = instantToDbTimestamp(now);
        const [insertedRoot] = await tx
          .insert(tasks)
          .values({
            ...(input.id !== undefined ? { id: input.id } : {}),
            listId: source.listId,
            parentId: source.parentId,
            createdBy: userId,
            title: input.title ?? source.title,
            description: source.description,
            priority: source.priority,
            status: 'open',
            completedAt: null,
            completedBy: null,
            sortKey: duplicateSortKey,
            dateKind: source.dateKind,
            dueDate: source.dueDate,
            dueTime: source.dueTime,
            timeZone: source.timeZone,
            dueAt: source.dueAt,
            rrule: source.rrule,
            repeatFrom: source.repeatFrom,
            seriesStart: source.rrule !== null ? source.dueDate : null,
            occurrenceCount: 0,
            createFingerprint,
            createdAt: nowTs,
            updatedAt: nowTs,
            version: 1,
          })
          .returning();
        if (!insertedRoot) throw new Error('duplicate task insert returned no row');

        const copyChildrenForTask = async (targetTask: TaskRow, origTaskId: string) => {
          const origTagIds = tagIdsBySource.get(origTaskId) ?? [];
          if (origTagIds.length > 0) {
            await tx
              .insert(taskTags)
              .values(origTagIds.map((tagId) => ({ taskId: targetTask.id, tagId })));
          }

          const origChecklist = checklistBySource.get(origTaskId) ?? [];
          if (origChecklist.length > 0) {
            await tx.insert(checklistItems).values(
              origChecklist.map((item) => ({
                taskId: targetTask.id,
                text: item.text,
                checked: false,
                checkedAt: null,
                sortKey: item.sortKey,
                createdAt: nowTs,
                updatedAt: nowTs,
                version: 1,
              })),
            );
          }

          const origReminders = remindersBySource.get(origTaskId) ?? [];
          let insertedReminders: ReminderRow[] = [];
          if (origReminders.length > 0) {
            insertedReminders = await tx
              .insert(reminders)
              .values(
                origReminders.map((rem) => ({
                  taskId: targetTask.id,
                  triggerType: rem.triggerType,
                  offsetMinutes: rem.offsetMinutes,
                  daysBefore: rem.daysBefore,
                  atTime: rem.atTime,
                  createdAt: nowTs,
                  updatedAt: nowTs,
                  version: 1,
                })),
              )
              .returning();
          }

          await materializeReminderJobsForTask(tx, {
            task: targetTask,
            activeReminders: insertedReminders,
            userId,
            userTimeZone: userSettings.timeZone,
            defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
            onlyFutureAfter: now,
          });
        };

        await copyChildrenForTask(insertedRoot, source.id);

        for (const sub of orderedSubtasks) {
          const [insertedSub] = await tx
            .insert(tasks)
            .values({
              listId: insertedRoot.listId,
              parentId: insertedRoot.id,
              createdBy: userId,
              title: sub.title,
              description: sub.description,
              priority: sub.priority,
              status: 'open',
              completedAt: null,
              completedBy: null,
              sortKey: sub.sortKey,
              dateKind: sub.dateKind,
              dueDate: sub.dueDate,
              dueTime: sub.dueTime,
              timeZone: sub.timeZone,
              dueAt: sub.dueAt,
              rrule: null,
              repeatFrom: null,
              seriesStart: null,
              occurrenceCount: 0,
              createFingerprint: null,
              createdAt: nowTs,
              updatedAt: nowTs,
              version: 1,
            })
            .returning();
          if (!insertedSub) throw new Error('duplicate subtask insert returned no row');
          await copyChildrenForTask(insertedSub, sub.id);
        }

        const [hydrated] = await hydrateTasks(tx, userId, [insertedRoot]);
        return { task: hydrated!, created: true };
      });

      if (outcome !== null) {
        return outcome;
      }
    }
    throw conflict('version_conflict');
  };

  try {
    return await attempt();
  } catch (error) {
    if (
      input.id !== undefined &&
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'tasks_pkey'
    ) {
      if (testHooks?.beforeUniqueViolationRecovery) {
        await testHooks.beforeUniqueViolationRecovery();
      }
      const resolved = await resolveExistingDuplicate(
        db,
        userId,
        sourceTaskId,
        input.id,
        createFingerprint,
        { missingBehavior: 'not-found' },
      );
      return resolved!;
    }
    throw error;
  }
}

// --- Complete / Skip / Undo ---------------------------------------------------------------------

/**
 * Enforces the `DATA-MODEL.md` invariant: at most one current (`kind IN ('completed', 'skipped')`
 * with no `reverted` or `reopened` row referencing it) completion or skip per
 * `(task_id, occurrence_date, occurrence_time)` with `NULLS NOT DISTINCT` semantics.
 */
async function hasCurrentOccurrenceCompletion(
  tx: Tx,
  taskId: string,
  occurrenceDate: string | null,
  occurrenceTime: string | null,
): Promise<boolean> {
  const normalizedTime = occurrenceTime !== null ? normalizeWallClockTime(occurrenceTime) : null;

  const [current] = await tx
    .select({ id: taskCompletions.id })
    .from(taskCompletions)
    .where(
      and(
        eq(taskCompletions.taskId, taskId),
        isCurrentCompletionSql({ id: taskCompletions.id, kind: taskCompletions.kind }),
        sql`${taskCompletions.occurrenceDate} IS NOT DISTINCT FROM ${occurrenceDate}::date`,
        sql`${taskCompletions.occurrenceTime} IS NOT DISTINCT FROM ${normalizedTime}::time`,
      ),
    )
    .limit(1);

  return current !== undefined;
}

/**
 * Internal rollback signal thrown inside a notification-action transaction when completing a
 * non-recurring parent task that has open subtasks (SPEC §5.2 / P1-T3 Deliverable 6).
 */
export class NeedsAppForOpenSubtasksError extends Error {
  override name = 'NeedsAppForOpenSubtasksError';
  constructor(readonly taskId: string) {
    super('needs_app');
  }
}

export async function advanceOrCompleteTaskInTx(
  tx: Tx,
  userId: string,
  taskId: string,
  params: {
    readonly mode: 'complete' | 'skip';
    /** Optimistic concurrency check; `null` for cookie-free notification actions (checked via token generation). */
    readonly expectedVersion: number | null;
    readonly completeSubtasks: boolean | undefined;
    readonly rejectIfNonRecurringWithOpenSubtasks?: boolean | undefined;
  },
  now: Temporal.Instant,
): Promise<CompleteTaskResponse> {
  // Acquire locks in global hierarchy: users FOR SHARE -> parent task FOR SHARE -> target task FOR UPDATE.
  const userSettings = await readUserSettingsForShare(tx, userId);

  // Scope the parentId metadata lookup by active list membership so foreign task metadata is
  // never read, then lock parent FOR SHARE before locking the subtask FOR UPDATE to match
  // parent->child lock order (preventing deadlocks).
  const [taskMeta] = await tx
    .select({ parentId: tasks.parentId })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), isNull(tasks.deletedAt), visibleTaskCondition(userId)))
    .limit(1);
  if (!taskMeta) throw notFound();
  const parentTask =
    taskMeta.parentId !== null
      ? await lockMemberTask(tx, userId, taskMeta.parentId, { lockMode: 'share' })
      : null;

  const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
  if (params.expectedVersion !== null && task.version !== params.expectedVersion) {
    throw conflict('version_conflict', { currentVersion: task.version });
  }
  if (params.mode === 'skip' && task.rrule === null) {
    throw badRequest('not_recurring');
  }
  if (params.mode === 'complete' && task.rrule !== null && params.completeSubtasks !== undefined) {
    throw badRequest('complete_subtasks_not_allowed');
  }
  if (task.status !== 'open') {
    throw conflict('already_completed');
  }

  // For an undated subtask of a recurring parent, key its completion history to the parent's
  // current occurrence so reopening on parent advance allows completing it on each occurrence.
  const occurrenceDate =
    task.dateKind === 'none' && parentTask !== null && parentTask.rrule !== null
      ? parentTask.dueDate
      : task.dueDate;
  const occurrenceTime =
    task.dateKind === 'none' && parentTask !== null && parentTask.rrule !== null
      ? parentTask.dueTime
      : task.dueTime;

  if (await hasCurrentOccurrenceCompletion(tx, task.id, occurrenceDate, occurrenceTime)) {
    throw conflict('already_completed');
  }

  const nowTs = instantToDbTimestamp(now);

  // Lock subtasks in deterministic order and load checklist, reminders, and pending jobs for snapshot.
  const subtasks = await tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.parentId, task.id), isNull(tasks.deletedAt)))
    .orderBy(asc(tasks.id))
    .for('update');

  if (
    params.rejectIfNonRecurringWithOpenSubtasks &&
    task.rrule === null &&
    subtasks.some((s) => s.status === 'open')
  ) {
    throw new NeedsAppForOpenSubtasksError(task.id);
  }

  const allTaskIds = [task.id, ...subtasks.map((s) => s.id)];
  const [allChecklist, allReminders, allPendingJobs] = await Promise.all([
    tx
      .select()
      .from(checklistItems)
      .where(and(inArray(checklistItems.taskId, allTaskIds), isNull(checklistItems.deletedAt)))
      .orderBy(asc(checklistItems.sortKey), asc(checklistItems.id)),
    tx
      .select()
      .from(reminders)
      .where(and(inArray(reminders.taskId, allTaskIds), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.createdAt), asc(reminders.id)),
    tx
      .select()
      .from(reminderJobs)
      .where(and(inArray(reminderJobs.taskId, allTaskIds), eq(reminderJobs.status, 'pending'))),
  ]);

  const checklistByTask = new Map<string, ChecklistRow[]>();
  for (const c of allChecklist) {
    const list = checklistByTask.get(c.taskId) ?? [];
    list.push(c);
    checklistByTask.set(c.taskId, list);
  }

  const remindersByTask = new Map<string, ReminderRow[]>();
  for (const r of allReminders) {
    const list = remindersByTask.get(r.taskId) ?? [];
    list.push(r);
    remindersByTask.set(r.taskId, list);
  }

  const pendingJobsByTask = new Map<string, SnapshotPendingJob[]>();
  for (const job of allPendingJobs) {
    const list = pendingJobsByTask.get(job.taskId) ?? [];
    list.push({
      reminderId: job.reminderId,
      userId: job.userId,
      occurrenceDate: job.occurrenceDate,
      occurrenceTime: job.occurrenceTime,
      fireAt: formatDbTimestampIso(job.fireAt),
      generation: job.generation,
    });
    pendingJobsByTask.set(job.taskId, list);
  }

  const toChecklistSnap = (rows: readonly ChecklistRow[]): SnapshotChecklistState[] =>
    rows.map((c) => ({
      id: c.id,
      checked: c.checked,
      checkedAt: c.checkedAt ? formatDbTimestampIso(c.checkedAt) : null,
    }));

  const buildSnapshot = (subtaskVersionAfterMap: Map<string, number>): TaskCompletionSnapshot => ({
    taskVersion: task.version,
    userTimeZone: userSettings.timeZone,
    task: {
      status: task.status as TaskStatus,
      completedAt: task.completedAt ? formatDbTimestampIso(task.completedAt) : null,
      completedBy: task.completedBy,
      dateKind: task.dateKind as TaskDateKind,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      timeZone: task.timeZone,
      dueAt: task.dueAt ? formatDbTimestampIso(task.dueAt) : null,
      rrule: task.rrule,
      repeatFrom: task.repeatFrom as RepeatFrom | null,
      seriesStart: task.seriesStart,
      occurrenceCount: task.occurrenceCount,
    },
    subtasks: subtasks.map((sub): SnapshotSubtaskState => ({
      id: sub.id,
      versionBefore: sub.version,
      versionAfter: subtaskVersionAfterMap.get(sub.id) ?? sub.version,
      status: sub.status as TaskStatus,
      completedAt: sub.completedAt ? formatDbTimestampIso(sub.completedAt) : null,
      completedBy: sub.completedBy,
      dateKind: sub.dateKind as TaskDateKind,
      dueDate: sub.dueDate,
      dueTime: sub.dueTime,
      timeZone: sub.timeZone,
      dueAt: sub.dueAt ? formatDbTimestampIso(sub.dueAt) : null,
      pendingJobs: pendingJobsByTask.get(sub.id) ?? [],
      checklist: toChecklistSnap(checklistByTask.get(sub.id) ?? []),
    })),
    checklist: toChecklistSnap(checklistByTask.get(task.id) ?? []),
    pendingJobs: pendingJobsByTask.get(task.id) ?? [],
  });

  const completionKind = params.mode === 'skip' ? 'skipped' : 'completed';

  // --- Non-recurring complete ---
  if (task.rrule === null) {
    const subVersionAfter = new Map<string, number>();
    const subtasksToComplete =
      params.completeSubtasks === true ? subtasks.filter((s) => s.status === 'open') : [];
    for (const s of subtasksToComplete) {
      subVersionAfter.set(s.id, s.version + 1);
    }
    const snapshot = buildSnapshot(subVersionAfter);

    const [completion] = await tx
      .insert(taskCompletions)
      .values({
        taskId: task.id,
        occurrenceDate,
        occurrenceTime,
        completedAt: nowTs,
        completedBy: userId,
        kind: completionKind,
        revertsId: null,
        snapshot,
      })
      .returning();
    if (!completion) throw new Error('task_completions insert returned no row');

    const [updatedTask] = await tx
      .update(tasks)
      .set({
        status: 'completed',
        completedAt: nowTs,
        completedBy: userId,
        updatedAt: nowTs,
        version: task.version + 1,
      })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!updatedTask) throw notFound();

    await cancelPendingReminderJobs(tx, [task.id, ...subtasksToComplete.map((s) => s.id)]);

    if (subtasksToComplete.length > 0) {
      await tx
        .update(tasks)
        .set({
          status: 'completed',
          completedAt: nowTs,
          completedBy: userId,
          updatedAt: nowTs,
          version: sql`${tasks.version} + 1`,
        })
        .where(
          inArray(
            tasks.id,
            subtasksToComplete.map((s) => s.id),
          ),
        );
    }

    const [hydrated] = await hydrateTasks(tx, userId, [updatedTask]);
    return {
      task: hydrated!,
      completion: toCompletionDto(completion),
      seriesEnded: false,
    };
  }

  // --- Recurring complete / skip ---
  const recurringTask: RecurringTask =
    task.dateKind === 'datetime'
      ? {
          dateKind: 'datetime',
          dueDate: parseIsoPlainDate(task.dueDate!),
          dueTime: parseIsoPlainTime(task.dueTime!),
          timeZone: task.timeZone,
          rrule: task.rrule,
          repeatFrom: task.repeatFrom as RepeatFrom,
          seriesStart: parseIsoPlainDate(task.seriesStart!),
          occurrenceCount: task.occurrenceCount,
        }
      : {
          dateKind: 'allday',
          dueDate: parseIsoPlainDate(task.dueDate!),
          rrule: task.rrule,
          repeatFrom: task.repeatFrom as RepeatFrom,
          seriesStart: parseIsoPlainDate(task.seriesStart!),
          occurrenceCount: task.occurrenceCount,
        };

  let next;
  try {
    next = nextOccurrence(recurringTask, {
      completedAt: now,
      userTimeZone: userSettings.timeZone,
    });
  } catch (err) {
    mapDomainError(err);
  }

  if (next.status === 'ended') {
    const snapshot = buildSnapshot(new Map());
    const [completion] = await tx
      .insert(taskCompletions)
      .values({
        taskId: task.id,
        occurrenceDate,
        occurrenceTime,
        completedAt: nowTs,
        completedBy: userId,
        kind: completionKind,
        revertsId: null,
        snapshot,
      })
      .returning();
    if (!completion) throw new Error('task_completions insert returned no row');

    const [updatedTask] = await tx
      .update(tasks)
      .set({
        status: 'completed',
        completedAt: nowTs,
        completedBy: userId,
        occurrenceCount: next.occurrenceCount,
        updatedAt: nowTs,
        version: task.version + 1,
      })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!updatedTask) throw notFound();

    await cancelPendingReminderJobs(tx, [task.id]);

    const [hydrated] = await hydrateTasks(tx, userId, [updatedTask]);
    return {
      task: hydrated!,
      completion: toCompletionDto(completion),
      seriesEnded: true,
      endReason: next.reason,
    };
  }

  // Advance recurring task to next occurrence (SPEC §5.4 steps 1–4).
  const subVersionAfter = new Map<string, number>();
  for (const sub of subtasks) {
    const needsUpdate = sub.status !== 'open' || (sub.dateKind !== 'none' && sub.dueDate !== null);
    subVersionAfter.set(sub.id, needsUpdate ? sub.version + 1 : sub.version);
  }
  const snapshot = buildSnapshot(subVersionAfter);

  const [completion] = await tx
    .insert(taskCompletions)
    .values({
      taskId: task.id,
      occurrenceDate: task.dueDate,
      occurrenceTime: task.dueTime,
      completedAt: nowTs,
      completedBy: userId,
      kind: completionKind,
      revertsId: null,
      snapshot,
    })
    .returning();
  if (!completion) throw new Error('task_completions insert returned no row');

  const nextDueDateStr = next.dueDate.toString();
  const nextDueTimeStr = next.dueTime ? normalizeWallClockTime(next.dueTime.toString()) : null;
  const nextDueAt = next.dueAt ? instantToDbTimestamp(next.dueAt) : null;

  const [updatedTask] = await tx
    .update(tasks)
    .set({
      status: 'open',
      completedAt: null,
      completedBy: null,
      dueDate: nextDueDateStr,
      dueTime: nextDueTimeStr,
      dueAt: nextDueAt,
      occurrenceCount: next.occurrenceCount,
      updatedAt: nowTs,
      version: task.version + 1,
    })
    .where(eq(tasks.id, task.id))
    .returning();
  if (!updatedTask) throw notFound();

  // Step 3: uncheck checklist items (parent + subtasks) and reopen/shift subtasks.
  await tx
    .update(checklistItems)
    .set({
      checked: false,
      checkedAt: null,
      updatedAt: nowTs,
      version: sql`${checklistItems.version} + 1`,
    })
    .where(
      and(
        inArray(checklistItems.taskId, allTaskIds),
        eq(checklistItems.checked, true),
        isNull(checklistItems.deletedAt),
      ),
    );

  for (const sub of subtasks) {
    const hasDate = sub.dateKind !== 'none' && sub.dueDate !== null;
    const needsUpdate = sub.status !== 'open' || hasDate;
    if (!needsUpdate) continue;

    const shiftedDate = hasDate
      ? parseIsoPlainDate(sub.dueDate!).add({ days: next.civilDayDelta }).toString()
      : null;
    const shiftedDueAt = computeDueAtDb(
      sub.dateKind as TaskDateKind,
      shiftedDate,
      sub.dueTime,
      sub.timeZone,
    );

    const [updatedSub] = await tx
      .update(tasks)
      .set({
        status: 'open',
        completedAt: null,
        completedBy: null,
        dueDate: shiftedDate,
        dueAt: shiftedDueAt,
        updatedAt: nowTs,
        version: sub.version + 1,
      })
      .where(eq(tasks.id, sub.id))
      .returning();

    if (updatedSub) {
      await materializeReminderJobsForTask(tx, {
        task: updatedSub,
        activeReminders: remindersByTask.get(sub.id) ?? [],
        userId,
        userTimeZone: userSettings.timeZone,
        defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      });
    }
  }

  // Step 4: cancel previous pending jobs and reschedule reminders for the next occurrence.
  await materializeReminderJobsForTask(tx, {
    task: updatedTask,
    activeReminders: remindersByTask.get(task.id) ?? [],
    userId,
    userTimeZone: userSettings.timeZone,
    defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
  });

  const [hydrated] = await hydrateTasks(tx, userId, [updatedTask]);
  return {
    task: hydrated!,
    completion: toCompletionDto(completion),
    seriesEnded: false,
  };
}

export async function completeTask(
  db: Db,
  userId: string,
  taskId: string,
  input: CompleteTaskInput,
  now: Temporal.Instant,
): Promise<CompleteTaskResponse> {
  return db.transaction((tx) =>
    advanceOrCompleteTaskInTx(
      tx,
      userId,
      taskId,
      {
        mode: 'complete',
        expectedVersion: input.version,
        completeSubtasks: input.completeSubtasks,
      },
      now,
    ),
  );
}

export async function skipTask(
  db: Db,
  userId: string,
  taskId: string,
  input: SkipTaskInput,
  now: Temporal.Instant,
): Promise<CompleteTaskResponse> {
  return db.transaction((tx) =>
    advanceOrCompleteTaskInTx(
      tx,
      userId,
      taskId,
      { mode: 'skip', expectedVersion: input.version, completeSubtasks: undefined },
      now,
    ),
  );
}

type ReminderJobRow = typeof reminderJobs.$inferSelect;

function normalizeOptionalTime(value: string | null): string | null {
  return value !== null ? normalizeWallClockTime(value) : null;
}

function isJobForCurrentOccurrence(task: TaskRow, job: ReminderJobRow): boolean {
  if (
    task.status !== 'open' ||
    task.deletedAt !== null ||
    task.dateKind === 'none' ||
    task.dueDate === null
  ) {
    return false;
  }
  return (
    job.occurrenceDate === task.dueDate &&
    normalizeOptionalTime(job.occurrenceTime) === normalizeOptionalTime(task.dueTime)
  );
}

/**
 * Creates a single snoozed pending `reminder_jobs` row from `sourceJob` inside an existing
 * transaction where `task` and `sourceJob` are already locked `FOR UPDATE`.
 *
 * - Uses `@brinketask/core`'s `computeSnoozeFireAt` (no ad-hoc date math).
 * - Guarantees at most one snoozed child per `sourceJob` (`already_handled` on repeat/race).
 * - Marks any unused action tokens of `sourceJob` as used so notification buttons cannot re-fire.
 * - Never changes `tasks.version`.
 */
export async function snoozeFromJobInTx(
  tx: Tx,
  params: {
    readonly userId: string;
    readonly task: TaskRow;
    readonly sourceJob: ReminderJobRow;
    readonly preset: SnoozePreset;
    readonly now: Temporal.Instant;
  },
): Promise<SnoozeReminderResponse> {
  const { userId, task, sourceJob, preset, now } = params;

  const [existingChild] = await tx
    .select({ id: reminderJobs.id, fireAt: reminderJobs.fireAt })
    .from(reminderJobs)
    .where(eq(reminderJobs.snoozedFromJobId, sourceJob.id))
    .limit(1);
  if (existingChild) {
    return {
      status: 'already_handled',
      jobId: existingChild.id,
      fireAt: formatDbTimestampIso(existingChild.fireAt),
    };
  }

  const userSettings = await readUserSettingsForShare(tx, userId);
  const target =
    preset === '10m'
      ? { kind: 'minutes' as const, minutes: 10 }
      : preset === '1h'
        ? { kind: 'minutes' as const, minutes: 60 }
        : { kind: 'tomorrow' as const, reminderFireAt: dbTimestampToInstant(sourceJob.fireAt) };

  let fireAtInstant: Temporal.Instant;
  try {
    fireAtInstant = computeSnoozeFireAt(toCoreOccurrenceForReminder(task), target, now, {
      userTimeZone: userSettings.timeZone,
      defaultAllDayReminderTime: parseIsoPlainTime(userSettings.defaultAlldayReminderTime),
    });
  } catch (err) {
    mapDomainError(err);
  }

  const normalizedOccTime = normalizeOptionalTime(sourceJob.occurrenceTime);
  const idempotencyKey = computeReminderJobIdempotencyKey({
    reminderId: sourceJob.reminderId,
    occurrenceDate: sourceJob.occurrenceDate,
    occurrenceTime: normalizedOccTime,
    generation: sourceJob.generation,
    snoozedFromJobId: sourceJob.id,
  });

  const [inserted] = await tx
    .insert(reminderJobs)
    .values({
      reminderId: sourceJob.reminderId,
      taskId: task.id,
      userId,
      occurrenceDate: sourceJob.occurrenceDate,
      occurrenceTime: normalizedOccTime,
      fireAt: instantToDbTimestamp(fireAtInstant),
      status: 'pending',
      generation: sourceJob.generation,
      snoozedFromJobId: sourceJob.id,
      idempotencyKey,
    })
    .onConflictDoNothing()
    .returning({ id: reminderJobs.id, fireAt: reminderJobs.fireAt });

  if (!inserted) {
    const [raceWinner] = await tx
      .select({ id: reminderJobs.id, fireAt: reminderJobs.fireAt })
      .from(reminderJobs)
      .where(eq(reminderJobs.snoozedFromJobId, sourceJob.id))
      .limit(1);
    if (!raceWinner) {
      throw conflict('already_handled');
    }
    return {
      status: 'already_handled',
      jobId: raceWinner.id,
      fireAt: formatDbTimestampIso(raceWinner.fireAt),
    };
  }

  const nowTs = instantToDbTimestamp(now);
  await tx
    .update(reminderJobs)
    .set({
      handledAt: nowTs,
      ...(sourceJob.status === 'pending'
        ? { status: 'cancelled' as const, claimExpiresAt: null }
        : sourceJob.status === 'dispatching'
          ? { status: 'done' as const, claimExpiresAt: null }
          : {}),
    })
    .where(eq(reminderJobs.id, sourceJob.id));

  await tx
    .update(notificationActionTokens)
    .set({ usedAt: nowTs })
    .where(
      and(
        eq(notificationActionTokens.jobId, sourceJob.id),
        isNull(notificationActionTokens.usedAt),
      ),
    );

  // Close any remaining non-terminal deliveries of the handled source job so no sibling retries
  // mint fresh action tokens or send notifications after the user already snoozed it.
  await tx
    .update(notificationDeliveries)
    .set({
      status: 'failed',
      error: 'job_handled',
      claimExpiresAt: null,
      nextRetryAt: null,
    })
    .where(
      and(
        eq(notificationDeliveries.jobId, sourceJob.id),
        inArray(notificationDeliveries.status, ['pending', 'sending']),
      ),
    );

  return {
    status: 'snoozed',
    jobId: inserted.id,
    snoozedFromJobId: sourceJob.id,
    fireAt: fireAtInstant.toString(),
  };
}

function hasReminderJobFired(job: ReminderJobRow, now: Temporal.Instant): boolean {
  if (job.status === 'dispatching' || job.status === 'done') {
    return true;
  }
  return (
    job.status === 'pending' && Temporal.Instant.compare(dbTimestampToInstant(job.fireAt), now) <= 0
  );
}

function isUnfiredPendingJob(job: ReminderJobRow, now: Temporal.Instant): boolean {
  return (
    job.status === 'pending' && Temporal.Instant.compare(dbTimestampToInstant(job.fireAt), now) > 0
  );
}

/**
 * App-initiated snooze (`POST /api/v1/tasks/:id/reminders/:reminderId/snooze`).
 * Requires the target reminder job to belong to the task's current occurrence (`409 stale_occurrence`
 * otherwise). Does not modify `tasks.version`.
 */
export async function snoozeReminder(
  db: Db,
  userId: string,
  taskId: string,
  reminderId: string,
  input: SnoozeReminderInput,
  now: Temporal.Instant,
): Promise<SnoozeReminderResponse> {
  return db.transaction(async (tx) => {
    // Acquire `users FOR SHARE` before `tasks`/`reminder_jobs` to preserve the global lock order.
    await readUserSettingsForShare(tx, userId);
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });

    const [reminder] = await tx
      .select()
      .from(reminders)
      .where(
        and(
          eq(reminders.id, reminderId),
          eq(reminders.taskId, task.id),
          isNull(reminders.deletedAt),
        ),
      )
      .limit(1);
    if (!reminder) throw notFound();

    if (input.jobId !== undefined) {
      const [sourceJob] = await tx
        .select()
        .from(reminderJobs)
        .where(
          and(
            eq(reminderJobs.id, input.jobId),
            eq(reminderJobs.taskId, task.id),
            eq(reminderJobs.reminderId, reminder.id),
            eq(reminderJobs.userId, userId),
          ),
        )
        .for('update')
        .limit(1);
      if (!sourceJob) throw notFound();

      if (!isJobForCurrentOccurrence(task, sourceJob)) {
        throw conflict('stale_occurrence');
      }

      // Recognize an existing non-cancelled snooze child BEFORE rejecting a source cancelled by
      // its own first snooze (so repeat calls with `jobId` are idempotent).
      const [existingChild] = await tx
        .select({ id: reminderJobs.id, fireAt: reminderJobs.fireAt, status: reminderJobs.status })
        .from(reminderJobs)
        .where(eq(reminderJobs.snoozedFromJobId, sourceJob.id))
        .limit(1);
      if (existingChild && existingChild.status !== 'cancelled') {
        return {
          status: 'already_handled',
          jobId: existingChild.id,
          fireAt: formatDbTimestampIso(existingChild.fireAt),
        };
      }

      if (sourceJob.status === 'cancelled' || sourceJob.status === 'expired') {
        throw conflict('stale_occurrence');
      }

      // Never move a not-yet-fired reminder earlier: accept only dispatching/done jobs or pending
      // jobs whose fire_at has already been reached (<= now).
      if (isUnfiredPendingJob(sourceJob, now)) {
        throw conflict('not_fired');
      }

      return snoozeFromJobInTx(tx, {
        userId,
        task,
        sourceJob,
        preset: input.preset,
        now,
      });
    }

    if (
      task.status !== 'open' ||
      task.deletedAt !== null ||
      task.dateKind === 'none' ||
      task.dueDate === null
    ) {
      throw conflict('stale_occurrence');
    }
    const normalizedTaskDueTime = normalizeOptionalTime(task.dueTime);

    // Without `jobId`, resolve each root firing (`snoozed_from_job_id IS NULL`) for the current
    // occurrence and walk its snooze chain in chain order, locking each link `FOR UPDATE`.
    const rootCandidates = await tx
      .select()
      .from(reminderJobs)
      .where(
        and(
          eq(reminderJobs.taskId, task.id),
          eq(reminderJobs.reminderId, reminder.id),
          eq(reminderJobs.userId, userId),
          eq(reminderJobs.occurrenceDate, task.dueDate),
          isNull(reminderJobs.snoozedFromJobId),
        ),
      )
      .orderBy(asc(reminderJobs.id))
      .for('update');
    const matchingRoots = rootCandidates.filter(
      (j) => normalizeOptionalTime(j.occurrenceTime) === normalizedTaskDueTime,
    );

    if (matchingRoots.length === 0) {
      const [anyJob] = await tx
        .select({ id: reminderJobs.id })
        .from(reminderJobs)
        .where(
          and(
            eq(reminderJobs.taskId, task.id),
            eq(reminderJobs.reminderId, reminder.id),
            eq(reminderJobs.userId, userId),
          ),
        )
        .limit(1);
      if (anyJob) throw conflict('stale_occurrence');
      throw notFound();
    }

    type ResolvedChainCandidate = {
      readonly kind: 'snooze' | 'already_handled';
      readonly job: ReminderJobRow;
      readonly rankFireAt: Temporal.Instant;
    };

    const candidates: ResolvedChainCandidate[] = [];
    let hasFuturePendingSource = false;

    for (const root of matchingRoots) {
      const chain: ReminderJobRow[] = [root];
      let cursor = root;
      while (true) {
        const [child] = await tx
          .select()
          .from(reminderJobs)
          .where(eq(reminderJobs.snoozedFromJobId, cursor.id))
          .for('update')
          .limit(1);
        if (!child) break;
        chain.push(child);
        cursor = child;
      }

      const tail = chain[chain.length - 1]!;
      if (hasReminderJobFired(tail, now)) {
        candidates.push({
          kind: 'snooze',
          job: tail,
          rankFireAt: dbTimestampToInstant(tail.fireAt),
        });
      } else if (tail.snoozedFromJobId !== null && isUnfiredPendingJob(tail, now)) {
        // Chain ends in an unfired pending snooze child -> idempotent `already_handled`.
        const parentJob = chain[chain.length - 2]!;
        candidates.push({
          kind: 'already_handled',
          job: tail,
          rankFireAt: dbTimestampToInstant(parentJob.fireAt),
        });
      } else if (tail.snoozedFromJobId === null && isUnfiredPendingJob(tail, now)) {
        hasFuturePendingSource = true;
      }
    }

    if (candidates.length === 0) {
      if (hasFuturePendingSource) {
        throw conflict('not_fired');
      }
      throw conflict('stale_occurrence');
    }

    // Select the most recent fired source (a completed firing counts even if a newer future
    // pending generation exists for the same reminder and occurrence).
    candidates.sort((a, b) => {
      const fireDiff = Temporal.Instant.compare(b.rankFireAt, a.rankFireAt);
      if (fireDiff !== 0) return fireDiff;
      if (b.job.generation !== a.job.generation) return b.job.generation - a.job.generation;
      return b.job.id.localeCompare(a.job.id);
    });

    const selected = candidates[0]!;
    if (selected.kind === 'already_handled') {
      return {
        status: 'already_handled',
        jobId: selected.job.id,
        fireAt: formatDbTimestampIso(selected.job.fireAt),
      };
    }

    return snoozeFromJobInTx(tx, {
      userId,
      task,
      sourceJob: selected.job,
      preset: input.preset,
      now,
    });
  });
}

export async function undoTaskCompletion(
  db: Db,
  userId: string,
  taskId: string,
  input: UndoTaskInput,
  now: Temporal.Instant,
): Promise<UndoTaskResponse> {
  return db.transaction(async (tx) => {
    const userSettings = await readUserSettingsForShare(tx, userId);
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });

    const [completionRow] = await tx
      .select({
        completion: taskCompletions,
        completedAtIso: sql<string>`to_char(${taskCompletions.completedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        isCurrent: sql<boolean>`(${isCurrentCompletionSql({
          id: taskCompletions.id,
          kind: taskCompletions.kind,
        })})`,
      })
      .from(taskCompletions)
      .where(and(eq(taskCompletions.id, input.completionId), eq(taskCompletions.taskId, task.id)))
      .limit(1);
    if (!completionRow) throw notFound();
    const { completion, completedAtIso, isCurrent } = completionRow;

    if (!isCurrent) {
      throw conflict('cannot_undo');
    }

    if (!isWithinUndoWindow(now, Temporal.Instant.from(completedAtIso))) {
      throw conflict('cannot_undo');
    }

    const snapshot = completion.snapshot as TaskCompletionSnapshot;
    if (task.version !== snapshot.taskVersion + 1) {
      throw conflict('cannot_undo');
    }

    // Lock current non-deleted subtasks and ensure the active subtask set and versions match the snapshot.
    const currentSubtasks = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.parentId, task.id), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.id))
      .for('update');
    if (currentSubtasks.length !== snapshot.subtasks.length) {
      throw conflict('cannot_undo');
    }
    const currentSubMap = new Map(currentSubtasks.map((s) => [s.id, s]));

    for (const snapSub of snapshot.subtasks) {
      const current = currentSubMap.get(snapSub.id);
      if (!current || current.version !== snapSub.versionAfter) {
        throw conflict('cannot_undo');
      }
    }

    const nowTs = instantToDbTimestamp(now);
    const nextTaskVersion = task.version + 1;

    // 1. Append reversion row (history is append-only).
    const [reversion] = await tx
      .insert(taskCompletions)
      .values({
        taskId: task.id,
        occurrenceDate: completion.occurrenceDate,
        occurrenceTime: completion.occurrenceTime,
        completedAt: nowTs,
        completedBy: userId,
        kind: 'reverted',
        revertsId: completion.id,
        snapshot: { revertedFromVersion: task.version },
      })
      .returning();
    if (!reversion) throw new Error('task_completions reversion insert returned no row');

    // 2. Restore parent task state from snapshot (bumping version monotonically).
    const snapTask = snapshot.task;
    const [restoredTask] = await tx
      .update(tasks)
      .set({
        status: snapTask.status,
        completedAt: snapTask.completedAt
          ? instantToDbTimestamp(Temporal.Instant.from(snapTask.completedAt))
          : null,
        completedBy: snapTask.completedBy,
        dateKind: snapTask.dateKind,
        dueDate: snapTask.dueDate,
        dueTime: snapTask.dueTime,
        timeZone: snapTask.timeZone,
        dueAt: snapTask.dueAt ? instantToDbTimestamp(Temporal.Instant.from(snapTask.dueAt)) : null,
        rrule: snapTask.rrule,
        repeatFrom: snapTask.repeatFrom,
        seriesStart: snapTask.seriesStart,
        occurrenceCount: snapTask.occurrenceCount,
        updatedAt: nowTs,
        version: nextTaskVersion,
      })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!restoredTask) throw notFound();

    // 3. Restore checklist items from snapshot.
    const restoreChecklistStates = async (states: readonly SnapshotChecklistState[]) => {
      for (const item of states) {
        await tx
          .update(checklistItems)
          .set({
            checked: item.checked,
            checkedAt: item.checkedAt
              ? instantToDbTimestamp(Temporal.Instant.from(item.checkedAt))
              : null,
            updatedAt: nowTs,
            version: sql`${checklistItems.version} + 1`,
          })
          .where(and(eq(checklistItems.id, item.id), isNull(checklistItems.deletedAt)));
      }
    };

    await restoreChecklistStates(snapshot.checklist);

    // 4. Restore subtasks from snapshot.
    const modifiedSubtaskSnapshots: SnapshotSubtaskState[] = [];
    const restoredSubtaskVersions = new Map<string, number>();
    for (const snapSub of snapshot.subtasks) {
      const currentSub = currentSubMap.get(snapSub.id)!;
      const subWasChanged = snapSub.versionAfter !== snapSub.versionBefore;
      const nextSubVersion = subWasChanged ? currentSub.version + 1 : currentSub.version;
      restoredSubtaskVersions.set(snapSub.id, nextSubVersion);

      if (subWasChanged) {
        modifiedSubtaskSnapshots.push(snapSub);
        await tx
          .update(tasks)
          .set({
            status: snapSub.status,
            completedAt: snapSub.completedAt
              ? instantToDbTimestamp(Temporal.Instant.from(snapSub.completedAt))
              : null,
            completedBy: snapSub.completedBy,
            dateKind: snapSub.dateKind,
            dueDate: snapSub.dueDate,
            dueTime: snapSub.dueTime,
            timeZone: snapSub.timeZone,
            dueAt: snapSub.dueAt
              ? instantToDbTimestamp(Temporal.Instant.from(snapSub.dueAt))
              : null,
            updatedAt: nowTs,
            version: nextSubVersion,
          })
          .where(eq(tasks.id, snapSub.id));
      }
      await restoreChecklistStates(snapSub.checklist);
    }

    // 5. Cancel pending jobs for the task and any subtasks modified by the completion,
    // then restore their snapshot pending jobs with the new bumped generations.
    const jobTargetIds = [task.id, ...modifiedSubtaskSnapshots.map((s) => s.id)];
    await cancelPendingReminderJobs(tx, jobTargetIds);

    const activeReminders = await tx
      .select()
      .from(reminders)
      .where(and(inArray(reminders.taskId, jobTargetIds), isNull(reminders.deletedAt)));
    const reminderById = new Map(activeReminders.map((r) => [r.id, r]));

    const zoneChangedSinceCompletion = userSettings.timeZone !== snapshot.userTimeZone;
    const defaultTime = parseIsoPlainTime(userSettings.defaultAlldayReminderTime);

    const restoreJobs = async (
      targetTaskId: string,
      targetTaskState: {
        readonly dateKind: TaskDateKind;
        readonly dueDate: string | null;
        readonly dueTime: string | null;
        readonly timeZone: string | null;
      },
      snapJobs: readonly SnapshotPendingJob[],
      generation: number,
    ) => {
      if (snapJobs.length === 0) return;
      const rowsToInsert = [];
      for (const job of snapJobs) {
        const remRow = reminderById.get(job.reminderId);
        if (!remRow) continue;
        let fireAtInstant = Temporal.Instant.from(job.fireAt);
        // If the user changed profile time zone between complete and undo and the task is floating,
        // recompute fire_at in the current profile zone; otherwise restore snapshot fire_at verbatim.
        if (
          zoneChangedSinceCompletion &&
          targetTaskState.timeZone === null &&
          remRow.triggerType === 'time'
        ) {
          fireAtInstant = computeReminderFireAt(
            toCoreOccurrenceForReminder({
              dateKind: targetTaskState.dateKind,
              dueDate: job.occurrenceDate,
              dueTime: job.occurrenceTime,
              timeZone: null,
            }),
            toCoreReminderDefinition(remRow),
            { userTimeZone: userSettings.timeZone, defaultAllDayReminderTime: defaultTime },
          );
        }
        const normalizedOccTime =
          job.occurrenceTime !== null ? normalizeWallClockTime(job.occurrenceTime) : null;
        rowsToInsert.push({
          reminderId: job.reminderId,
          taskId: targetTaskId,
          userId: job.userId,
          occurrenceDate: job.occurrenceDate,
          occurrenceTime: normalizedOccTime,
          fireAt: instantToDbTimestamp(fireAtInstant),
          status: 'pending',
          generation,
          snoozedFromJobId: null,
          idempotencyKey: computeReminderJobIdempotencyKey({
            reminderId: job.reminderId,
            occurrenceDate: job.occurrenceDate,
            occurrenceTime: normalizedOccTime,
            generation,
            snoozedFromJobId: null,
          }),
        });
      }
      if (rowsToInsert.length > 0) {
        await tx.insert(reminderJobs).values(rowsToInsert);
      }
    };

    await restoreJobs(task.id, snapTask, snapshot.pendingJobs, nextTaskVersion);
    for (const snapSub of modifiedSubtaskSnapshots) {
      await restoreJobs(
        snapSub.id,
        snapSub,
        snapSub.pendingJobs,
        restoredSubtaskVersions.get(snapSub.id)!,
      );
    }

    const [hydrated] = await hydrateTasks(tx, userId, [restoredTask]);
    return {
      task: hydrated!,
      reversion: toCompletionDto(reversion),
    };
  });
}

// --- Checklist CRUD + reorder -------------------------------------------------------------------

async function resolveExistingChecklistCreateInTx(
  tx: Tx,
  userId: string,
  taskId: string,
  itemId: string,
  input: CreateChecklistItemInput,
  missingBehavior: 'return-null' | 'not-found',
  taskVersionOverride?: number,
): Promise<{ item: ChecklistItemDto; taskVersion: number; created: false } | null> {
  const visible = await findVisibleChecklistItemById(tx, userId, itemId);
  if (!visible) {
    if (missingBehavior === 'not-found') throw notFound();
    return null;
  }
  if (
    visible.item.taskId === taskId &&
    visible.item.deletedAt === null &&
    matchesChecklistCreate(visible.item, input)
  ) {
    return {
      item: toChecklistDto(visible.item),
      taskVersion: taskVersionOverride ?? visible.taskVersion,
      created: false,
    };
  }
  throw conflict('id_conflict');
}

export async function createChecklistItem(
  db: Db,
  userId: string,
  taskId: string,
  input: CreateChecklistItemInput,
  now: Temporal.Instant,
): Promise<{ item: ChecklistItemDto; taskVersion: number; created: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });

      if (input.id !== undefined) {
        const existing = await resolveExistingChecklistCreateInTx(
          tx,
          userId,
          task.id,
          input.id,
          input,
          'return-null',
          task.version,
        );
        if (existing) return existing;
      }

      if (input.taskVersion !== undefined && task.version !== input.taskVersion) {
        throw conflict('version_conflict', { currentVersion: task.version });
      }

      const nowTs = instantToDbTimestamp(now);
      const sortKey = input.sortKey ?? (await nextChecklistSortKey(tx, task.id));

      const [inserted] = await tx
        .insert(checklistItems)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          taskId: task.id,
          text: input.text,
          checked: input.checked,
          checkedAt: input.checked ? nowTs : null,
          sortKey,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('checklist_items insert returned no row');

      const nextTaskVersion = task.version + 1;
      await tx
        .update(tasks)
        .set({ updatedAt: nowTs, version: nextTaskVersion })
        .where(eq(tasks.id, task.id));

      return { item: toChecklistDto(inserted), taskVersion: nextTaskVersion, created: true };
    });
  } catch (error) {
    if (
      input.id !== undefined &&
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'checklist_items_pkey'
    ) {
      return db.transaction(
        async (tx) => {
          const existing = await resolveExistingChecklistCreateInTx(
            tx,
            userId,
            taskId,
            input.id!,
            input,
            'not-found',
          );
          return existing!;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    }
    throw error;
  }
}

export async function updateChecklistItem(
  db: Db,
  userId: string,
  taskId: string,
  itemId: string,
  input: UpdateChecklistItemInput,
  now: Temporal.Instant,
): Promise<{ item: ChecklistItemDto; taskVersion: number }> {
  return db.transaction(async (tx) => {
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (input.taskVersion !== undefined && task.version !== input.taskVersion)
      throw conflict('version_conflict', { currentVersion: task.version });
    const [existing] = await tx
      .select()
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.id, itemId),
          eq(checklistItems.taskId, task.id),
          isNull(checklistItems.deletedAt),
        ),
      )
      .limit(1);
    if (!existing) throw notFound();
    if (existing.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: existing.version });
    }

    const nowTs = instantToDbTimestamp(now);
    const nextChecked = input.checked ?? existing.checked;
    const nextCheckedAt =
      input.checked === undefined
        ? existing.checkedAt
        : input.checked
          ? (existing.checkedAt ?? nowTs)
          : null;

    const [updated] = await tx
      .update(checklistItems)
      .set({
        text: input.text ?? existing.text,
        checked: nextChecked,
        checkedAt: nextCheckedAt,
        sortKey: input.sortKey ?? existing.sortKey,
        updatedAt: nowTs,
        version: existing.version + 1,
      })
      .where(eq(checklistItems.id, existing.id))
      .returning();
    if (!updated) throw notFound();

    const nextTaskVersion = task.version + 1;
    await tx
      .update(tasks)
      .set({ updatedAt: nowTs, version: nextTaskVersion })
      .where(eq(tasks.id, task.id));

    return { item: toChecklistDto(updated), taskVersion: nextTaskVersion };
  });
}

export async function deleteChecklistItem(
  db: Db,
  userId: string,
  taskId: string,
  itemId: string,
  options: { taskVersion?: number | undefined },
  now: Temporal.Instant,
): Promise<{ id: string; deletedAt: string; taskVersion: number }> {
  return db.transaction(async (tx) => {
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (options.taskVersion !== undefined && task.version !== options.taskVersion) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }
    const [existing] = await tx
      .select()
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.id, itemId),
          eq(checklistItems.taskId, task.id),
          isNull(checklistItems.deletedAt),
        ),
      )
      .limit(1);
    if (!existing) throw notFound();

    const nowTs = instantToDbTimestamp(now);
    await tx
      .update(checklistItems)
      .set({ deletedAt: nowTs, updatedAt: nowTs, version: existing.version + 1 })
      .where(eq(checklistItems.id, existing.id));

    const nextTaskVersion = task.version + 1;
    await tx
      .update(tasks)
      .set({ updatedAt: nowTs, version: nextTaskVersion })
      .where(eq(tasks.id, task.id));

    return { id: existing.id, deletedAt: now.toString(), taskVersion: nextTaskVersion };
  });
}

export async function reorderChecklistItems(
  db: Db,
  userId: string,
  taskId: string,
  input: ReorderChecklistInput,
  now: Temporal.Instant,
): Promise<{ items: ChecklistItemDto[]; taskVersion: number }> {
  return db.transaction(async (tx) => {
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (input.taskVersion !== undefined && task.version !== input.taskVersion) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }
    const existing = await tx
      .select()
      .from(checklistItems)
      .where(and(eq(checklistItems.taskId, task.id), isNull(checklistItems.deletedAt)));

    if (
      existing.length !== input.itemIds.length ||
      !existing.every((row) => input.itemIds.includes(row.id))
    ) {
      throw badRequest('invalid_item_ids');
    }

    const nowTs = instantToDbTimestamp(now);
    const keys = generateNKeysBetween(null, null, input.itemIds.length);
    const updatedRows: ChecklistRow[] = [];

    for (let i = 0; i < input.itemIds.length; i++) {
      const id = input.itemIds[i]!;
      const [row] = await tx
        .update(checklistItems)
        .set({ sortKey: keys[i]!, updatedAt: nowTs, version: sql`${checklistItems.version} + 1` })
        .where(eq(checklistItems.id, id))
        .returning();
      if (row) updatedRows.push(row);
    }

    const nextTaskVersion = task.version + 1;
    await tx
      .update(tasks)
      .set({ updatedAt: nowTs, version: nextTaskVersion })
      .where(eq(tasks.id, task.id));

    return { items: updatedRows.map(toChecklistDto), taskVersion: nextTaskVersion };
  });
}

// --- Reminders CRUD (max 5 validated under SELECT ... FOR UPDATE on task) -----------------------

async function resolveExistingReminderCreateInTx(
  tx: Tx,
  userId: string,
  taskId: string,
  reminderId: string,
  input: CreateReminderInput,
  missingBehavior: 'return-null' | 'not-found',
  taskVersionOverride?: number,
): Promise<{ reminder: ReminderDto; taskVersion: number; created: false } | null> {
  const visible = await findVisibleReminderById(tx, userId, reminderId);
  if (!visible) {
    if (missingBehavior === 'not-found') throw notFound();
    return null;
  }
  if (
    visible.reminder.taskId === taskId &&
    visible.reminder.deletedAt === null &&
    matchesReminderCreate(visible.reminder, input)
  ) {
    return {
      reminder: toReminderDto(visible.reminder),
      taskVersion: taskVersionOverride ?? visible.taskVersion,
      created: false,
    };
  }
  throw conflict('id_conflict');
}

export async function createReminder(
  db: Db,
  userId: string,
  taskId: string,
  input: CreateReminderInput,
  now: Temporal.Instant,
): Promise<{ reminder: ReminderDto; taskVersion: number; created: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const userSettings = await readUserSettingsForShare(tx, userId);
      const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });

      if (input.id !== undefined) {
        const existing = await resolveExistingReminderCreateInTx(
          tx,
          userId,
          task.id,
          input.id,
          input,
          'return-null',
          task.version,
        );
        if (existing) return existing;
      }

      if (input.taskVersion !== undefined && task.version !== input.taskVersion) {
        throw conflict('version_conflict', { currentVersion: task.version });
      }

      try {
        assertReminderCompatibleWithDateKind(
          task.dateKind as TaskDateKind,
          toCoreReminderFromInput(input),
        );
      } catch (err) {
        mapDomainError(err);
      }

      const existing = await tx
        .select()
        .from(reminders)
        .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)))
        .orderBy(asc(reminders.createdAt), asc(reminders.id));

      if (existing.length >= MAX_REMINDERS_PER_TASK) {
        throw badRequest('too_many_reminders');
      }

      const nowTs = instantToDbTimestamp(now);
      const [inserted] = await tx
        .insert(reminders)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          taskId: task.id,
          triggerType: 'time',
          offsetMinutes: input.kind === 'offset' ? input.offsetMinutes : null,
          daysBefore: input.kind === 'allday' ? input.daysBefore : null,
          atTime:
            input.kind === 'allday'
              ? normalizeWallClockTime(input.atTime ?? userSettings.defaultAlldayReminderTime)
              : null,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('reminders insert returned no row');

      const [updatedTask] = await tx
        .update(tasks)
        .set({ updatedAt: nowTs, version: task.version + 1 })
        .where(eq(tasks.id, task.id))
        .returning();
      if (!updatedTask) throw notFound();

      await materializeReminderJobsForTask(tx, {
        task: updatedTask,
        activeReminders: [...existing, inserted],
        userId,
        userTimeZone: userSettings.timeZone,
        defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
      });

      return { reminder: toReminderDto(inserted), taskVersion: updatedTask.version, created: true };
    });
  } catch (error) {
    if (
      input.id !== undefined &&
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'reminders_pkey'
    ) {
      return db.transaction(
        async (tx) => {
          const existing = await resolveExistingReminderCreateInTx(
            tx,
            userId,
            taskId,
            input.id!,
            input,
            'not-found',
          );
          return existing!;
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      );
    }
    throw error;
  }
}

export async function updateReminder(
  db: Db,
  userId: string,
  taskId: string,
  reminderId: string,
  input: UpdateReminderInput,
  now: Temporal.Instant,
): Promise<{ reminder: ReminderDto; taskVersion: number }> {
  return db.transaction(async (tx) => {
    const userSettings = await readUserSettingsForShare(tx, userId);
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });

    const existing = await tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.createdAt), asc(reminders.id));

    const target = existing.find((r) => r.id === reminderId);
    if (!target) throw notFound();
    if (target.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: target.version });
    }

    try {
      assertReminderCompatibleWithDateKind(
        task.dateKind as TaskDateKind,
        toCoreReminderFromInput(input),
      );
    } catch (err) {
      mapDomainError(err);
    }

    const nowTs = instantToDbTimestamp(now);
    const [updated] = await tx
      .update(reminders)
      .set({
        offsetMinutes: input.kind === 'offset' ? input.offsetMinutes : null,
        daysBefore: input.kind === 'allday' ? input.daysBefore : null,
        atTime:
          input.kind === 'allday'
            ? normalizeWallClockTime(input.atTime ?? userSettings.defaultAlldayReminderTime)
            : null,
        updatedAt: nowTs,
        version: target.version + 1,
      })
      .where(eq(reminders.id, target.id))
      .returning();
    if (!updated) throw notFound();

    const [updatedTask] = await tx
      .update(tasks)
      .set({ updatedAt: nowTs, version: task.version + 1 })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!updatedTask) throw notFound();

    const activeReminders = existing.map((r) => (r.id === updated.id ? updated : r));
    await materializeReminderJobsForTask(tx, {
      task: updatedTask,
      activeReminders,
      userId,
      userTimeZone: userSettings.timeZone,
      defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
    });

    return { reminder: toReminderDto(updated), taskVersion: updatedTask.version };
  });
}

export async function deleteReminder(
  db: Db,
  userId: string,
  taskId: string,
  reminderId: string,
  options: { taskVersion?: number | undefined },
  now: Temporal.Instant,
): Promise<{ id: string; deletedAt: string; taskVersion: number }> {
  return db.transaction(async (tx) => {
    const userSettings = await readUserSettingsForShare(tx, userId);
    const task = await lockMemberTask(tx, userId, taskId, { requireWrite: true });
    if (options.taskVersion !== undefined && task.version !== options.taskVersion) {
      throw conflict('version_conflict', { currentVersion: task.version });
    }

    const existing = await tx
      .select()
      .from(reminders)
      .where(and(eq(reminders.taskId, task.id), isNull(reminders.deletedAt)))
      .orderBy(asc(reminders.createdAt), asc(reminders.id));

    const target = existing.find((r) => r.id === reminderId);
    if (!target) throw notFound();

    const nowTs = instantToDbTimestamp(now);
    await tx
      .update(reminders)
      .set({ deletedAt: nowTs, updatedAt: nowTs, version: target.version + 1 })
      .where(eq(reminders.id, target.id));

    const [updatedTask] = await tx
      .update(tasks)
      .set({ updatedAt: nowTs, version: task.version + 1 })
      .where(eq(tasks.id, task.id))
      .returning();
    if (!updatedTask) throw notFound();

    const remaining = existing.filter((r) => r.id !== target.id);
    await materializeReminderJobsForTask(tx, {
      task: updatedTask,
      activeReminders: remaining,
      userId,
      userTimeZone: userSettings.timeZone,
      defaultAlldayReminderTime: userSettings.defaultAlldayReminderTime,
    });

    return { id: target.id, deletedAt: now.toString(), taskVersion: updatedTask.version };
  });
}

// --- Profile update (PATCH /me) -----------------------------------------------------------------

export interface UpdateUserProfileTestHooks extends RecomputeReminderJobsTestHooks {
  /** Test-only hook invoked right after locking `users FOR UPDATE`, before checking version or writing. */
  readonly afterUserLocked?: () => Promise<void>;
}

/**
 * Partially updates the authenticated user's preferences under a `users FOR UPDATE` row lock
 * with optimistic concurrency (`version` -> `409 version_conflict`).
 *
 * - Changing `timeZone` recomputes `fire_at` for all pending non-snoozed `reminder_jobs` of the
 *   user's floating datetime and all-day tasks in bounded set-based batches in the same transaction
 *   (marking jobs > 1 h overdue as `expired` and logging them).
 * - Changing `defaultAlldayReminderTime` only affects reminders created afterwards; existing
 *   reminders keep their stored `at_time` and pending jobs.
 */
export async function updateUserProfile(
  db: Db,
  userId: string,
  input: MeInput,
  now: Temporal.Instant,
  logger?: Logger,
  testHooks?: UpdateUserProfileTestHooks,
): Promise<Me> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: users.id,
        displayName: users.displayName,
        email: users.email,
        timeZone: users.timeZone,
        locale: users.locale,
        weekStart: users.weekStart,
        dateFormat: users.dateFormat,
        timeFormat24h: users.timeFormat24h,
        defaultAlldayReminderTime: users.defaultAlldayReminderTime,
        theme: users.theme,
        version: users.version,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for('update')
      .limit(1);
    if (!existing) throw notFound();

    await testHooks?.afterUserLocked?.();

    if (existing.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: existing.version });
    }

    const nextTimeZone = input.timeZone ?? existing.timeZone;
    const nextLocale = input.locale ?? existing.locale;
    const nextWeekStart = input.weekStart ?? existing.weekStart;
    const nextDateFormat = (input.dateFormat ?? existing.dateFormat) as DateFormat;
    const nextTimeFormat24h = input.timeFormat24h ?? existing.timeFormat24h;
    const nextDefaultAlldayReminderTimeDb =
      input.defaultAlldayReminderTime !== undefined
        ? normalizeWallClockTime(input.defaultAlldayReminderTime)
        : existing.defaultAlldayReminderTime;
    const nextTheme = (input.theme ?? existing.theme) as UserTheme;
    const nextVersion = existing.version + 1;
    const nowTs = instantToDbTimestamp(now);

    await tx
      .update(users)
      .set({
        timeZone: nextTimeZone,
        locale: nextLocale,
        weekStart: nextWeekStart,
        dateFormat: nextDateFormat,
        timeFormat24h: nextTimeFormat24h,
        defaultAlldayReminderTime: nextDefaultAlldayReminderTimeDb,
        theme: nextTheme,
        updatedAt: nowTs,
        version: nextVersion,
      })
      .where(eq(users.id, userId));

    if (nextTimeZone !== existing.timeZone) {
      await recomputeFloatingReminderJobsForUser(tx, {
        userId,
        fromTimeZone: existing.timeZone,
        newTimeZone: nextTimeZone,
        defaultAlldayReminderTime: existing.defaultAlldayReminderTime,
        now,
        logger,
        testHooks,
      });
    }

    return {
      id: existing.id,
      displayName: existing.displayName,
      email: existing.email,
      timeZone: nextTimeZone,
      locale: nextLocale,
      weekStart: nextWeekStart,
      dateFormat: nextDateFormat,
      timeFormat24h: nextTimeFormat24h,
      defaultAlldayReminderTime: formatWallClockHhMm(nextDefaultAlldayReminderTimeDb),
      theme: nextTheme,
      version: nextVersion,
    };
  });
}
