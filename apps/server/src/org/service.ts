import { createHash } from 'node:crypto';
import {
  generateKeyBetween,
  type CreateFolderInput,
  type CreateListInput,
  type CreateTagInput,
  type DeleteFolderResponse,
  type DeleteListResponse,
  type DeleteTagResponse,
  type FolderDto,
  type ListDto,
  type TagDto,
  type UpdateFolderInput,
  type UpdateListInput,
  type UpdateTagInput,
} from '@brinketask/core';
import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { databaseErrorCode, databaseErrorConstraint } from '../db/errors.js';
import { folders, listMembers, lists, tags, tasks, taskTags } from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import { formatDbTimestampIso, instantToDbTimestamp } from '../tasks/clock.js';
import { ApiError, badRequest, conflict, notFound } from '../tasks/errors.js';
import { cancelPendingReminderJobs, type Tx } from '../tasks/reminder-jobs.js';

type FolderRow = typeof folders.$inferSelect;
type ListRow = typeof lists.$inferSelect;
type TagRow = typeof tags.$inferSelect;

const computeFingerprint = (payload: unknown): string =>
  createHash('sha256').update(JSON.stringify(payload)).digest('hex');

const toFolderDto = (row: FolderRow): FolderDto => ({
  id: row.id,
  name: row.name,
  sortKey: row.sortKey,
  version: row.version,
  createdAt: formatDbTimestampIso(row.createdAt),
  updatedAt: formatDbTimestampIso(row.updatedAt),
});

export const toListDto = (row: ListRow): ListDto => ({
  id: row.id,
  folderId: row.folderId,
  name: row.name,
  color: row.color,
  kind: row.kind as 'normal' | 'inbox',
  sortKey: row.sortKey,
  version: row.version,
  createdAt: formatDbTimestampIso(row.createdAt),
  updatedAt: formatDbTimestampIso(row.updatedAt),
});

const toTagDto = (row: TagRow): TagDto => ({
  id: row.id,
  name: row.name,
  color: row.color,
  version: row.version,
  createdAt: formatDbTimestampIso(row.createdAt),
  updatedAt: formatDbTimestampIso(row.updatedAt),
});

type OwnedEntityRow = {
  readonly deletedAt: Date | null;
  readonly createFingerprint: string | null;
};

/**
 * Resolves a client-ID retry inside a single `REPEATABLE READ READ ONLY` snapshot.
 * Active matching fingerprint -> returns the DTO; mismatch or soft-deleted -> `409 id_conflict`;
 * invisible -> `null` on pre-write lookup or `404 not_found` on `23505` recovery.
 */
async function resolveOwnerCreateRetry<Row extends OwnedEntityRow, Dto>(
  db: Db,
  loadByOwnerAndId: (tx: Tx) => Promise<Row | undefined>,
  fingerprint: string,
  missingBehavior: 'return-null' | 'not-found',
  toDto: (row: Row) => Dto,
): Promise<Dto | null> {
  return db.transaction(
    async (tx) => {
      const existing = await loadByOwnerAndId(tx);
      if (!existing) {
        if (missingBehavior === 'not-found') throw notFound();
        return null;
      }
      if (
        existing.deletedAt === null &&
        existing.createFingerprint !== null &&
        existing.createFingerprint === fingerprint
      ) {
        return toDto(existing);
      }
      throw conflict('id_conflict');
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

// --- Shared lock helpers (uphold global lock order: users -> folders -> lists -> tags -> tasks) -

/** Narrowly scoped test-only hooks for deterministic concurrent sort-key allocation tests. */
export interface CreateSortKeyTestHooks {
  /** Invoked inside the write transaction immediately after acquiring the sort-key advisory lock. */
  afterSortKeyLock?: (holderPid: number) => Promise<void> | void;
}

async function getBackendPid(tx: Tx): Promise<number> {
  const [row] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
  return Number(row!.pid);
}

/**
 * Serializes automatic fractional sort-key appends per `(owner, collection)` using a transaction-
 * scoped advisory lock acquired before any organization row locks, preventing duplicate keys on
 * concurrent inserts into the same collection.
 */
async function lockOwnerCollectionSortKey(
  tx: Tx,
  collection: 'folders' | 'lists',
  ownerId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`brinketask:sort_key:${collection}:${ownerId}`}, 0))`,
  );
}

export interface LockedListInfo {
  readonly id: string;
  readonly ownerId: string;
  readonly role: string;
}

/**
 * Locks active lists `FOR SHARE` in deterministic `id ASC` order and verifies `list_members`
 * membership (plus write role when `requireWrite` is true). Foreign or deleted lists throw `404`.
 */
export async function lockActiveListsForShare(
  tx: Tx,
  userId: string,
  listIds: readonly string[],
  requireWrite = false,
): Promise<Map<string, LockedListInfo>> {
  const uniqueSorted = [...new Set(listIds)].sort();
  const result = new Map<string, LockedListInfo>();
  if (uniqueSorted.length === 0) return result;

  const lockedLists = await tx
    .select({ id: lists.id, ownerId: lists.ownerId })
    .from(lists)
    .where(and(inArray(lists.id, uniqueSorted), isNull(lists.deletedAt)))
    .orderBy(asc(lists.id))
    .for('share');
  if (lockedLists.length !== uniqueSorted.length) throw notFound();

  const memberships = await tx
    .select({ listId: listMembers.listId, role: listMembers.role })
    .from(listMembers)
    .where(and(inArray(listMembers.listId, uniqueSorted), eq(listMembers.userId, userId)));
  const roleByList = new Map(memberships.map((m) => [m.listId, m.role]));

  for (const row of lockedLists) {
    const role = roleByList.get(row.id);
    if (role === undefined) throw notFound();
    if (requireWrite && role === 'viewer') throw new ApiError(403, 'forbidden');
    result.set(row.id, { id: row.id, ownerId: row.ownerId, role });
  }
  return result;
}

/**
 * Locks every requested tag `FOR SHARE` in `id ASC` order and verifies all belong to `ownerId`
 * and are non-deleted. Missing, soft-deleted, or foreign tags throw `404`.
 */
export async function lockOwnerTagsForShare(
  tx: Tx,
  ownerId: string,
  tagIds: readonly string[],
): Promise<void> {
  if (tagIds.length === 0) return;
  const uniqueSorted = [...new Set(tagIds)].sort();
  const locked = await tx
    .select({ id: tags.id })
    .from(tags)
    .where(and(inArray(tags.id, uniqueSorted), eq(tags.ownerId, ownerId), isNull(tags.deletedAt)))
    .orderBy(asc(tags.id))
    .for('share');
  if (locked.length !== uniqueSorted.length) throw notFound();
}

async function lockOwnerFolderForShare(tx: Tx, userId: string, folderId: string): Promise<void> {
  const [folder] = await tx
    .select({ id: folders.id })
    .from(folders)
    .where(and(eq(folders.id, folderId), eq(folders.ownerId, userId), isNull(folders.deletedAt)))
    .for('share')
    .limit(1);
  if (!folder) throw notFound();
}

// --- Folders ------------------------------------------------------------------------------------

async function nextFolderSortKey(tx: Tx, ownerId: string): Promise<string> {
  const [last] = await tx
    .select({ sortKey: folders.sortKey })
    .from(folders)
    .where(and(eq(folders.ownerId, ownerId), isNull(folders.deletedAt)))
    .orderBy(sql`${folders.sortKey} DESC`)
    .limit(1);
  return generateKeyBetween(last?.sortKey ?? null, null);
}

export async function listUserFolders(db: Db, userId: string): Promise<FolderDto[]> {
  const rows = await db
    .select()
    .from(folders)
    .where(and(eq(folders.ownerId, userId), isNull(folders.deletedAt)))
    .orderBy(asc(folders.sortKey), asc(folders.id));
  return rows.map(toFolderDto);
}

export async function createFolder(
  db: Db,
  userId: string,
  input: CreateFolderInput,
  now: Temporal.Instant,
  testHooks?: CreateSortKeyTestHooks,
): Promise<{ folder: FolderDto; created: boolean }> {
  const createFingerprint = computeFingerprint({
    name: input.name,
    sortKey: input.sortKey ?? null,
  });
  const loadExisting = (id: string) => async (tx: Tx) =>
    (
      await tx
        .select()
        .from(folders)
        .where(and(eq(folders.id, id), eq(folders.ownerId, userId)))
        .limit(1)
    )[0];

  if (input.id !== undefined) {
    const existing = await resolveOwnerCreateRetry(
      db,
      loadExisting(input.id),
      createFingerprint,
      'return-null',
      toFolderDto,
    );
    if (existing) return { folder: existing, created: false };
  }

  try {
    return await db.transaction(async (tx) => {
      if (input.sortKey === undefined) {
        await lockOwnerCollectionSortKey(tx, 'folders', userId);
        if (testHooks?.afterSortKeyLock) {
          await testHooks.afterSortKeyLock(await getBackendPid(tx));
        }
      }
      const nowTs = instantToDbTimestamp(now);
      const sortKey = input.sortKey ?? (await nextFolderSortKey(tx, userId));
      const [inserted] = await tx
        .insert(folders)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          ownerId: userId,
          name: input.name,
          sortKey,
          createFingerprint,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('folder insert returned no row');
      return { folder: toFolderDto(inserted), created: true };
    });
  } catch (error) {
    if (
      input.id !== undefined &&
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'folders_pkey'
    ) {
      const existing = await resolveOwnerCreateRetry(
        db,
        loadExisting(input.id),
        createFingerprint,
        'not-found',
        toFolderDto,
      );
      return { folder: existing!, created: false };
    }
    throw error;
  }
}

export async function updateFolder(
  db: Db,
  userId: string,
  folderId: string,
  input: UpdateFolderInput,
  now: Temporal.Instant,
): Promise<FolderDto> {
  return db.transaction(async (tx) => {
    const [folder] = await tx
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.ownerId, userId), isNull(folders.deletedAt)))
      .for('update')
      .limit(1);
    if (!folder) throw notFound();
    if (folder.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: folder.version });
    }

    const nowTs = instantToDbTimestamp(now);
    const [updated] = await tx
      .update(folders)
      .set({
        name: input.name ?? folder.name,
        sortKey: input.sortKey ?? folder.sortKey,
        updatedAt: nowTs,
        version: folder.version + 1,
      })
      .where(eq(folders.id, folder.id))
      .returning();
    if (!updated) throw notFound();
    return toFolderDto(updated);
  });
}

export async function deleteFolder(
  db: Db,
  userId: string,
  folderId: string,
  options: { version?: number | undefined },
  now: Temporal.Instant,
): Promise<DeleteFolderResponse> {
  return db.transaction(async (tx) => {
    const [folder] = await tx
      .select()
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.ownerId, userId), isNull(folders.deletedAt)))
      .for('update')
      .limit(1);
    if (!folder) throw notFound();
    if (options.version !== undefined && folder.version !== options.version) {
      throw conflict('version_conflict', { currentVersion: folder.version });
    }

    const nowTs = instantToDbTimestamp(now);
    const nextVersion = folder.version + 1;

    // Lock order: folders (FOR UPDATE) -> lists (FOR UPDATE).
    const activeLists = await tx
      .select({ id: lists.id })
      .from(lists)
      .where(and(eq(lists.folderId, folder.id), eq(lists.ownerId, userId), isNull(lists.deletedAt)))
      .orderBy(asc(lists.id))
      .for('update');

    if (activeLists.length > 0) {
      await tx
        .update(lists)
        .set({ folderId: null, updatedAt: nowTs, version: sql`${lists.version} + 1` })
        .where(
          inArray(
            lists.id,
            activeLists.map((l) => l.id),
          ),
        );
    }

    // Also detach already-deleted lists so future 30-day hard purges never hit an FK violation.
    await tx
      .update(lists)
      .set({ folderId: null })
      .where(
        and(eq(lists.folderId, folder.id), eq(lists.ownerId, userId), isNotNull(lists.deletedAt)),
      );

    await tx
      .update(folders)
      .set({ deletedAt: nowTs, updatedAt: nowTs, version: nextVersion })
      .where(eq(folders.id, folder.id));

    return { id: folder.id, version: nextVersion, deletedAt: now.toString() };
  });
}

// --- Lists --------------------------------------------------------------------------------------

async function nextListSortKey(tx: Tx, ownerId: string): Promise<string> {
  const [last] = await tx
    .select({ sortKey: lists.sortKey })
    .from(lists)
    .where(and(eq(lists.ownerId, ownerId), eq(lists.kind, 'normal'), isNull(lists.deletedAt)))
    .orderBy(sql`${lists.sortKey} DESC`)
    .limit(1);
  return generateKeyBetween(last?.sortKey ?? null, null);
}

export async function createList(
  db: Db,
  userId: string,
  input: CreateListInput,
  now: Temporal.Instant,
  testHooks?: CreateSortKeyTestHooks,
): Promise<{ list: ListDto; created: boolean }> {
  const createFingerprint = computeFingerprint({
    name: input.name,
    color: input.color,
    folderId: input.folderId,
    sortKey: input.sortKey ?? null,
  });
  const loadExisting = (id: string) => async (tx: Tx) =>
    (
      await tx
        .select()
        .from(lists)
        .where(and(eq(lists.id, id), eq(lists.ownerId, userId)))
        .limit(1)
    )[0];

  if (input.id !== undefined) {
    const existing = await resolveOwnerCreateRetry(
      db,
      loadExisting(input.id),
      createFingerprint,
      'return-null',
      toListDto,
    );
    if (existing) return { list: existing, created: false };
  }

  try {
    return await db.transaction(async (tx) => {
      if (input.sortKey === undefined) {
        await lockOwnerCollectionSortKey(tx, 'lists', userId);
        if (testHooks?.afterSortKeyLock) {
          await testHooks.afterSortKeyLock(await getBackendPid(tx));
        }
      }
      if (input.folderId !== null) {
        await lockOwnerFolderForShare(tx, userId, input.folderId);
      }

      const nowTs = instantToDbTimestamp(now);
      const sortKey = input.sortKey ?? (await nextListSortKey(tx, userId));
      const [inserted] = await tx
        .insert(lists)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          ownerId: userId,
          folderId: input.folderId,
          name: input.name,
          color: input.color,
          sortKey,
          kind: 'normal',
          createFingerprint,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('list insert returned no row');

      await tx.insert(listMembers).values({
        listId: inserted.id,
        userId,
        role: 'owner',
        createdAt: nowTs,
      });

      return { list: toListDto(inserted), created: true };
    });
  } catch (error) {
    if (
      input.id !== undefined &&
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'lists_pkey'
    ) {
      const existing = await resolveOwnerCreateRetry(
        db,
        loadExisting(input.id),
        createFingerprint,
        'not-found',
        toListDto,
      );
      return { list: existing!, created: false };
    }
    throw error;
  }
}

export async function updateList(
  db: Db,
  userId: string,
  listId: string,
  input: UpdateListInput,
  now: Temporal.Instant,
): Promise<ListDto> {
  return db.transaction(async (tx) => {
    // Unlocked owner pre-check so Inbox rejections do not depend on folderId, while keeping
    // global lock order (folders FOR SHARE -> lists FOR UPDATE).
    const [preList] = await tx
      .select({ id: lists.id, kind: lists.kind })
      .from(lists)
      .where(and(eq(lists.id, listId), eq(lists.ownerId, userId), isNull(lists.deletedAt)))
      .limit(1);
    if (!preList) throw notFound();
    if (preList.kind === 'inbox') throw badRequest('inbox_immutable');

    if (input.folderId !== undefined && input.folderId !== null) {
      await lockOwnerFolderForShare(tx, userId, input.folderId);
    }

    const [list] = await tx
      .select()
      .from(lists)
      .where(and(eq(lists.id, listId), eq(lists.ownerId, userId), isNull(lists.deletedAt)))
      .for('update')
      .limit(1);
    if (!list) throw notFound();
    if (list.kind === 'inbox') throw badRequest('inbox_immutable');
    if (list.version !== input.version) {
      throw conflict('version_conflict', { currentVersion: list.version });
    }

    const nowTs = instantToDbTimestamp(now);
    const [updated] = await tx
      .update(lists)
      .set({
        name: input.name ?? list.name,
        color: input.color !== undefined ? input.color : list.color,
        folderId: input.folderId !== undefined ? input.folderId : list.folderId,
        sortKey: input.sortKey ?? list.sortKey,
        updatedAt: nowTs,
        version: list.version + 1,
      })
      .where(eq(lists.id, list.id))
      .returning();
    if (!updated) throw notFound();
    return toListDto(updated);
  });
}

/** Narrowly scoped test-only hooks for deterministic concurrency tests on `deleteList`. */
export interface DeleteListTestHooks {
  afterListLock?: (holderPid: number) => Promise<void> | void;
  /** Invoked after `deleteList` snapshots and locks active tasks, before committing list deletion. */
  afterActiveTasksLock?: (holderPid: number) => Promise<void> | void;
}

export async function deleteList(
  db: Db,
  userId: string,
  listId: string,
  options: { version?: number | undefined },
  now: Temporal.Instant,
  testHooks?: DeleteListTestHooks,
): Promise<DeleteListResponse> {
  return db.transaction(async (tx) => {
    // Lock order: lists (FOR UPDATE) -> parent tasks -> subtasks -> reminder_jobs -> deliveries.
    const [list] = await tx
      .select()
      .from(lists)
      .where(and(eq(lists.id, listId), eq(lists.ownerId, userId), isNull(lists.deletedAt)))
      .for('update')
      .limit(1);
    if (!list) throw notFound();
    if (list.kind === 'inbox') throw badRequest('inbox_immutable');
    if (options.version !== undefined && list.version !== options.version) {
      throw conflict('version_conflict', { currentVersion: list.version });
    }

    if (testHooks?.afterListLock) {
      await testHooks.afterListLock(await getBackendPid(tx));
    }

    const activeParents = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.listId, list.id), isNull(tasks.parentId), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.id))
      .for('update');
    const activeSubtasks = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.listId, list.id), isNotNull(tasks.parentId), isNull(tasks.deletedAt)))
      .orderBy(asc(tasks.id))
      .for('update');

    if (testHooks?.afterActiveTasksLock) {
      await testHooks.afterActiveTasksLock(await getBackendPid(tx));
    }

    const nowTs = instantToDbTimestamp(now);
    const nextVersion = list.version + 1;

    await tx
      .update(lists)
      .set({ deletedAt: nowTs, updatedAt: nowTs, version: nextVersion })
      .where(eq(lists.id, list.id));

    const allTaskIds = [...activeParents.map((t) => t.id), ...activeSubtasks.map((t) => t.id)];
    if (allTaskIds.length > 0) {
      const deleteBatchId = uuidv7();
      await tx
        .update(tasks)
        .set({
          deletedAt: nowTs,
          deleteBatchId,
          updatedAt: nowTs,
          version: sql`${tasks.version} + 1`,
        })
        .where(inArray(tasks.id, allTaskIds));

      await cancelPendingReminderJobs(tx, allTaskIds);
    }

    return { id: list.id, version: nextVersion, deletedAt: now.toString() };
  });
}

// --- Tags ---------------------------------------------------------------------------------------

export async function listUserTags(db: Db, userId: string): Promise<TagDto[]> {
  const rows = await db
    .select()
    .from(tags)
    .where(and(eq(tags.ownerId, userId), isNull(tags.deletedAt)))
    .orderBy(sql`lower(${tags.name}) ASC`, asc(tags.id));
  return rows.map(toTagDto);
}

export async function createTag(
  db: Db,
  userId: string,
  input: CreateTagInput,
  now: Temporal.Instant,
): Promise<{ tag: TagDto; created: boolean }> {
  const createFingerprint = computeFingerprint({ name: input.name, color: input.color });
  const loadExisting = (id: string) => async (tx: Tx) =>
    (
      await tx
        .select()
        .from(tags)
        .where(and(eq(tags.id, id), eq(tags.ownerId, userId)))
        .limit(1)
    )[0];

  if (input.id !== undefined) {
    const existing = await resolveOwnerCreateRetry(
      db,
      loadExisting(input.id),
      createFingerprint,
      'return-null',
      toTagDto,
    );
    if (existing) return { tag: existing, created: false };
  }

  try {
    return await db.transaction(async (tx) => {
      const nowTs = instantToDbTimestamp(now);
      const [inserted] = await tx
        .insert(tags)
        .values({
          ...(input.id !== undefined ? { id: input.id } : {}),
          ownerId: userId,
          name: input.name,
          color: input.color,
          createFingerprint,
          createdAt: nowTs,
          updatedAt: nowTs,
          version: 1,
        })
        .returning();
      if (!inserted) throw new Error('tag insert returned no row');
      return { tag: toTagDto(inserted), created: true };
    });
  } catch (error) {
    const pgCode = databaseErrorCode(error);
    const pgConstraint = databaseErrorConstraint(error);
    if (pgCode === '23505') {
      if (
        input.id !== undefined &&
        (pgConstraint === 'tags_pkey' || pgConstraint === 'tags_owner_lower_name_key')
      ) {
        const existing = await resolveOwnerCreateRetry(
          db,
          loadExisting(input.id),
          createFingerprint,
          'return-null',
          toTagDto,
        );
        if (existing) return { tag: existing, created: false };
        if (pgConstraint === 'tags_pkey') throw notFound();
        throw conflict('tag_name_conflict');
      }
      if (pgConstraint === 'tags_owner_lower_name_key') {
        throw conflict('tag_name_conflict');
      }
    }
    throw error;
  }
}

export async function updateTag(
  db: Db,
  userId: string,
  tagId: string,
  input: UpdateTagInput,
  now: Temporal.Instant,
): Promise<TagDto> {
  try {
    return await db.transaction(async (tx) => {
      const [tag] = await tx
        .select()
        .from(tags)
        .where(and(eq(tags.id, tagId), eq(tags.ownerId, userId), isNull(tags.deletedAt)))
        .for('update')
        .limit(1);
      if (!tag) throw notFound();
      if (tag.version !== input.version) {
        throw conflict('version_conflict', { currentVersion: tag.version });
      }

      const nowTs = instantToDbTimestamp(now);
      const [updated] = await tx
        .update(tags)
        .set({
          name: input.name ?? tag.name,
          color: input.color !== undefined ? input.color : tag.color,
          updatedAt: nowTs,
          version: tag.version + 1,
        })
        .where(eq(tags.id, tag.id))
        .returning();
      if (!updated) throw notFound();
      return toTagDto(updated);
    });
  } catch (error) {
    if (
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'tags_owner_lower_name_key'
    ) {
      throw conflict('tag_name_conflict');
    }
    throw error;
  }
}

export async function deleteTag(
  db: Db,
  userId: string,
  tagId: string,
  options: { version?: number | undefined },
  now: Temporal.Instant,
): Promise<DeleteTagResponse> {
  return db.transaction(async (tx) => {
    // Lock order: tags (FOR UPDATE) -> parent tasks (FOR UPDATE) -> subtasks (FOR UPDATE).
    const [tag] = await tx
      .select()
      .from(tags)
      .where(and(eq(tags.id, tagId), eq(tags.ownerId, userId), isNull(tags.deletedAt)))
      .for('update')
      .limit(1);
    if (!tag) throw notFound();
    if (options.version !== undefined && tag.version !== options.version) {
      throw conflict('version_conflict', { currentVersion: tag.version });
    }

    const linkedToTag = sql`EXISTS (SELECT 1 FROM task_tags tt WHERE tt.task_id = ${tasks.id} AND tt.tag_id = ${tag.id})`;
    const affectedParents = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(isNull(tasks.deletedAt), isNull(tasks.parentId), linkedToTag))
      .orderBy(asc(tasks.id))
      .for('update');
    const affectedSubtasks = await tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(isNull(tasks.deletedAt), isNotNull(tasks.parentId), linkedToTag))
      .orderBy(asc(tasks.id))
      .for('update');

    const nowTs = instantToDbTimestamp(now);
    const nextVersion = tag.version + 1;

    await tx.delete(taskTags).where(eq(taskTags.tagId, tag.id));

    const affectedTaskIds = [
      ...affectedParents.map((t) => t.id),
      ...affectedSubtasks.map((t) => t.id),
    ];
    if (affectedTaskIds.length > 0) {
      await tx
        .update(tasks)
        .set({ updatedAt: nowTs, version: sql`${tasks.version} + 1` })
        .where(inArray(tasks.id, affectedTaskIds));
    }

    await tx
      .update(tags)
      .set({ deletedAt: nowTs, updatedAt: nowTs, version: nextVersion })
      .where(eq(tags.id, tag.id));

    return { id: tag.id, version: nextVersion, deletedAt: now.toString() };
  });
}
