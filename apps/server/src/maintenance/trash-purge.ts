import { and, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { folders, lists } from '../db/schema.js';
import { purgeActionTokensBatch } from '../push/action-tokens.js';
import type { Tx } from '../tasks/reminder-jobs.js';

/** Soft-deleted domain rows older than 30 days (720 elapsed hours, civil-time independent) are hard-deleted. */
export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_HOURS = TRASH_RETENTION_DAYS * 24;

/** Maximum rows hard-deleted in a single transaction batch. */
export const DEFAULT_PURGE_BATCH_SIZE = 500;

/** Upper bound on batches per stage in a single maintenance pass so huge backlogs drain smoothly. */
export const DEFAULT_MAX_BATCHES_PER_STAGE = 100;

const TRASH_PURGE_ADVISORY_LOCK_KEY = 'brinketask:trash_purge';

export interface TrashPurgeCounts {
  readonly subtasks: number;
  readonly tasks: number;
  readonly checklistItems: number;
  readonly lists: number;
  readonly folders: number;
  readonly tags: number;
  /** True when another instance already held the advisory lock and this pass yielded cleanly. */
  readonly skipped: boolean;
}

export interface TrashPurgeTestHooks {
  /** Invoked inside a purge batch transaction immediately after acquiring the advisory lock. */
  readonly afterAdvisoryLock?: (info: {
    readonly stage: string;
    readonly batchIndex: number;
  }) => Promise<void> | void;
}

export interface TrashPurgeOptions {
  /** Maximum rows hard-deleted per transaction batch (default 500). */
  readonly batchSize?: number | undefined;
  /** Maximum batches per stage in one purge run (default 100). */
  readonly maxBatchesPerStage?: number | undefined;
  /** Test-only hooks for deterministic two-purger concurrency tests. Never set in production. */
  readonly testHooks?: TrashPurgeTestHooks | undefined;
}

/**
 * Computes the civil-time-independent cutoff instant (`now - 720 hours`).
 * Never uses `Date` or calendar-day intervals so DST transitions and PostgreSQL session `TimeZone`
 * settings never shift the 30-day retention boundary.
 */
export function computeTrashCutoff(now: Temporal.Instant): Temporal.Instant {
  return now.subtract({ hours: TRASH_RETENTION_HOURS });
}

interface BatchRunResult {
  readonly skipped: boolean;
  readonly deleted: number;
}

async function runLockedPurgeBatch(
  db: Db,
  stage: string,
  batchIndex: number,
  testHooks: TrashPurgeTestHooks | undefined,
  deleteBatch: (tx: Tx) => Promise<number>,
): Promise<BatchRunResult> {
  return db.transaction(async (tx) => {
    const [lockRow] = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${TRASH_PURGE_ADVISORY_LOCK_KEY}, 0)) AS locked`,
    );
    if (!lockRow?.locked) {
      return { skipped: true, deleted: 0 };
    }
    if (testHooks?.afterAdvisoryLock) {
      await testHooks.afterAdvisoryLock({ stage, batchIndex });
    }
    const deleted = await deleteBatch(tx);
    return { skipped: false, deleted };
  });
}

async function drainStage(
  db: Db,
  stage: string,
  batchSize: number,
  maxBatches: number,
  testHooks: TrashPurgeTestHooks | undefined,
  deleteBatch: (tx: Tx) => Promise<number>,
): Promise<{ readonly deleted: number; readonly skipped: boolean }> {
  let totalDeleted = 0;
  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const result = await runLockedPurgeBatch(db, stage, batchIndex, testHooks, deleteBatch);
    if (result.skipped) {
      return { deleted: totalDeleted, skipped: true };
    }
    totalDeleted += result.deleted;
    if (result.deleted < batchSize) {
      break;
    }
  }
  return { deleted: totalDeleted, skipped: false };
}

/**
 * Hard-deletes domain rows soft-deleted strictly more than 30 days (`720 hours`) before `now`,
 * in DATA-MODEL dependency order (`subtasks -> parent tasks -> checklist items -> lists -> folders -> tags`):
 *
 * - Bounded transaction size (`batchSize` rows per transaction) with `FOR UPDATE SKIP LOCKED`
 *   in deterministic `id ASC` order.
 * - Serialized across instances via transaction-scoped `pg_try_advisory_xact_lock` so concurrent
 *   purgers never race across stages (e.g. deleting a parent while another purger deletes its subtasks)
 *   and never block or deadlock.
 * - Preserves what must survive: completed (non-deleted) tasks and their `task_completions` history,
 *   revoked `push_subscriptions` (preserving `notification_deliveries.subscription_id` FK history),
 *   soft-deleted `reminders` of active tasks (preserving delivery/report history), Inbox lists,
 *   and any soft-deleted row within the 30-day retention window.
 */
export async function purgeExpiredTrash(
  db: Db,
  now: Temporal.Instant,
  options: TrashPurgeOptions = {},
): Promise<TrashPurgeCounts> {
  const batchSize = options.batchSize ?? DEFAULT_PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatchesPerStage ?? DEFAULT_MAX_BATCHES_PER_STAGE;
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError('batchSize must be a positive integer');
  }
  if (!Number.isSafeInteger(maxBatches) || maxBatches < 1) {
    throw new RangeError('maxBatchesPerStage must be a positive integer');
  }

  const cutoffIso = computeTrashCutoff(now).toString();
  const counts = {
    subtasks: 0,
    tasks: 0,
    checklistItems: 0,
    lists: 0,
    folders: 0,
    tags: 0,
    skipped: false,
  };

  // Stage 1: Soft-deleted subtasks (children before parents per DATA-MODEL.md).
  const subtasksRes = await drainStage(
    db,
    'subtasks',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const deleted = await tx.execute<{ id: string }>(sql`
        WITH batch AS (
          SELECT id
          FROM tasks
          WHERE parent_id IS NOT NULL
            AND deleted_at IS NOT NULL
            AND deleted_at < ${cutoffIso}::timestamptz
          ORDER BY id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM tasks t
        USING batch b
        WHERE t.id = b.id
        RETURNING t.id
      `);
      return deleted.length;
    },
  );
  counts.subtasks = subtasksRes.deleted;
  if (subtasksRes.skipped) return { ...counts, skipped: true };

  // Stage 2: Soft-deleted parent tasks whose subtasks have already been purged.
  const tasksRes = await drainStage(
    db,
    'tasks',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const deleted = await tx.execute<{ id: string }>(sql`
        WITH batch AS (
          SELECT t.id
          FROM tasks t
          WHERE t.parent_id IS NULL
            AND t.deleted_at IS NOT NULL
            AND t.deleted_at < ${cutoffIso}::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM tasks c
              WHERE c.parent_id = t.id
            )
          ORDER BY t.id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM tasks t
        USING batch b
        WHERE t.id = b.id
        RETURNING t.id
      `);
      return deleted.length;
    },
  );
  counts.tasks = tasksRes.deleted;
  if (tasksRes.skipped) return { ...counts, skipped: true };

  // Stage 3: Standalone soft-deleted checklist items on live tasks (no dependent FK history).
  const checklistRes = await drainStage(
    db,
    'checklist_items',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const deleted = await tx.execute<{ id: string }>(sql`
        WITH batch AS (
          SELECT id
          FROM checklist_items
          WHERE deleted_at IS NOT NULL
            AND deleted_at < ${cutoffIso}::timestamptz
          ORDER BY id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM checklist_items ci
        USING batch b
        WHERE ci.id = b.id
        RETURNING ci.id
      `);
      return deleted.length;
    },
  );
  counts.checklistItems = checklistRes.deleted;
  if (checklistRes.skipped) return { ...counts, skipped: true };

  // Stage 4: Soft-deleted normal lists whose tasks have already been purged (never Inbox).
  const listsRes = await drainStage(
    db,
    'lists',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const deleted = await tx.execute<{ id: string }>(sql`
        WITH batch AS (
          SELECT l.id
          FROM lists l
          WHERE l.kind <> 'inbox'
            AND l.deleted_at IS NOT NULL
            AND l.deleted_at < ${cutoffIso}::timestamptz
            AND NOT EXISTS (
              SELECT 1 FROM tasks t
              WHERE t.list_id = l.id
            )
          ORDER BY l.id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM lists l
        USING batch b
        WHERE l.id = b.id
        RETURNING l.id
      `);
      return deleted.length;
    },
  );
  counts.lists = listsRes.deleted;
  if (listsRes.skipped) return { ...counts, skipped: true };

  // Stage 5: Soft-deleted folders (lock order: folders -> lists; detach any remaining deleted lists).
  const foldersRes = await drainStage(
    db,
    'folders',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const locked = await tx.execute<{ id: string }>(sql`
        SELECT f.id
        FROM folders f
        WHERE f.deleted_at IS NOT NULL
          AND f.deleted_at < ${cutoffIso}::timestamptz
          AND NOT EXISTS (
            SELECT 1 FROM lists l
            WHERE l.folder_id = f.id
              AND l.deleted_at IS NULL
          )
        ORDER BY f.id ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `);
      if (locked.length === 0) return 0;
      const ids = locked.map((r) => r.id);
      await tx
        .update(lists)
        .set({ folderId: null })
        .where(and(inArray(lists.folderId, ids), isNotNull(lists.deletedAt)));
      const deleted = await tx
        .delete(folders)
        .where(inArray(folders.id, ids))
        .returning({ id: folders.id });
      return deleted.length;
    },
  );
  counts.folders = foldersRes.deleted;
  if (foldersRes.skipped) return { ...counts, skipped: true };

  // Stage 6: Soft-deleted tags (task_tags rows cascade via ON DELETE CASCADE).
  const tagsRes = await drainStage(
    db,
    'tags',
    batchSize,
    maxBatches,
    options.testHooks,
    async (tx) => {
      const deleted = await tx.execute<{ id: string }>(sql`
        WITH batch AS (
          SELECT id
          FROM tags
          WHERE deleted_at IS NOT NULL
            AND deleted_at < ${cutoffIso}::timestamptz
          ORDER BY id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        DELETE FROM tags tg
        USING batch b
        WHERE tg.id = b.id
        RETURNING tg.id
      `);
      return deleted.length;
    },
  );
  counts.tags = tagsRes.deleted;
  if (tagsRes.skipped) return { ...counts, skipped: true };

  return counts;
}

/**
 * Drains expired unused notification action tokens and >7-day used tokens in bounded batches.
 * Runs in the maintenance loop even when the reminder scheduler is disabled or push is unconfigured.
 */
export async function purgeExpiredActionTokens(
  db: Db,
  now: Temporal.Instant,
  options: {
    readonly batchSize?: number | undefined;
    readonly maxBatches?: number | undefined;
  } = {},
): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_BATCHES_PER_STAGE;
  let total = 0;
  for (let i = 0; i < maxBatches; i += 1) {
    const deleted = await purgeActionTokensBatch(db, now, batchSize);
    total += deleted;
    if (deleted < batchSize) break;
  }
  return total;
}
