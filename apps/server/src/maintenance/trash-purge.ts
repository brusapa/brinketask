import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { purgeActionTokensBatch } from '../push/action-tokens.js';
import type { Tx } from '../tasks/reminder-jobs.js';

/** Soft-deleted domain rows older than 30 days (720 elapsed hours, civil-time independent) are hard-deleted. */
export const TRASH_RETENTION_DAYS = 30;
export const TRASH_RETENTION_HOURS = TRASH_RETENTION_DAYS * 24;

/** Maximum rows hard-deleted or modified in a single transaction batch. */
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
  /** Maximum rows hard-deleted or modified per transaction batch (default 500). */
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

interface BatchWorkResult {
  readonly deletedParents: number;
  readonly hasMore: boolean;
}

interface BatchRunResult extends BatchWorkResult {
  readonly skipped: boolean;
}

function uuidListSql(ids: readonly string[]) {
  return sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
}

async function runLockedPurgeBatch(
  db: Db,
  stage: string,
  batchIndex: number,
  testHooks: TrashPurgeTestHooks | undefined,
  runBatch: (tx: Tx) => Promise<BatchWorkResult>,
): Promise<BatchRunResult> {
  return db.transaction(async (tx) => {
    const [lockRow] = await tx.execute<{ locked: boolean }>(
      sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${TRASH_PURGE_ADVISORY_LOCK_KEY}, 0)) AS locked`,
    );
    if (!lockRow?.locked) {
      return { skipped: true, deletedParents: 0, hasMore: false };
    }
    if (testHooks?.afterAdvisoryLock) {
      await testHooks.afterAdvisoryLock({ stage, batchIndex });
    }
    const work = await runBatch(tx);
    return { skipped: false, ...work };
  });
}

async function drainStage(
  db: Db,
  stage: string,
  maxBatches: number,
  testHooks: TrashPurgeTestHooks | undefined,
  runBatch: (tx: Tx) => Promise<BatchWorkResult>,
): Promise<{ readonly deleted: number; readonly skipped: boolean }> {
  let totalDeleted = 0;
  for (let batchIndex = 0; batchIndex < maxBatches; batchIndex += 1) {
    const result = await runLockedPurgeBatch(db, stage, batchIndex, testHooks, runBatch);
    if (result.skipped) {
      return { deleted: totalDeleted, skipped: true };
    }
    totalDeleted += result.deletedParents;
    if (!result.hasMore) {
      break;
    }
  }
  return { deleted: totalDeleted, skipped: false };
}

/**
 * Drains high-fan-out dependents of locked, purge-eligible tasks (subtasks or childless parents)
 * within the single-transaction `batchSize` row budget, then deletes the drained task rows.
 *
 * Keeps every transaction's total deleted rows (including implicit cascades = 0) at or below
 * `batchSize`, respects self-referencing `NO ACTION` FKs (`snoozed_from_job_id`, `reverts_id`) by
 * deleting leaves first, and preserves global lock ordering (`tasks -> reminder_jobs -> tokens ->
 * deliveries`) by committing before touching `reminder_jobs` if any token/delivery rows were locked.
 */
async function drainTasksBatch(
  tx: Tx,
  cutoffIso: string,
  batchSize: number,
  kind: 'subtasks' | 'parents',
): Promise<BatchWorkResult> {
  const locked =
    kind === 'subtasks'
      ? await tx.execute<{ id: string }>(sql`
          SELECT id
          FROM tasks
          WHERE parent_id IS NOT NULL
            AND deleted_at IS NOT NULL
            AND deleted_at < ${cutoffIso}::timestamptz
          ORDER BY id ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        `)
      : await tx.execute<{ id: string }>(sql`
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
        `);

  if (locked.length === 0) {
    return { deletedParents: 0, hasMore: false };
  }

  const idList = uuidListSql(locked.map((r) => r.id));
  let remaining = batchSize;

  // 1. Drain notification_action_tokens for the locked tasks' reminder_jobs.
  const deletedTokens = await tx.execute<{ token_hash: string }>(sql`
    WITH doomed AS (
      SELECT nat.token_hash
      FROM notification_action_tokens nat
      INNER JOIN reminder_jobs rj ON rj.id = nat.job_id
      WHERE rj.task_id IN (${idList})
      ORDER BY nat.token_hash ASC
      LIMIT ${remaining}
    )
    DELETE FROM notification_action_tokens nat
    USING doomed d
    WHERE nat.token_hash = d.token_hash
    RETURNING nat.token_hash
  `);
  remaining -= deletedTokens.length;
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 2. Drain notification_deliveries for the locked tasks' reminder_jobs (zero tokens left for these tasks).
  const deletedDeliveries = await tx.execute<{ id: string }>(sql`
    WITH doomed AS (
      SELECT nd.id
      FROM notification_deliveries nd
      INNER JOIN reminder_jobs rj ON rj.id = nd.job_id
      WHERE rj.task_id IN (${idList})
      ORDER BY nd.id ASC
      LIMIT ${remaining}
    )
    DELETE FROM notification_deliveries nd
    USING doomed d
    WHERE nd.id = d.id
    RETURNING nd.id
  `);
  remaining -= deletedDeliveries.length;
  if (remaining === 0 || deletedTokens.length > 0 || deletedDeliveries.length > 0) {
    // Commit before locking reminder_jobs so this transaction never locks reminder_jobs after
    // notification_action_tokens or notification_deliveries.
    return { deletedParents: 0, hasMore: true };
  }

  // 3. Drain reminder_jobs leaf-first (respects NO ACTION self-FK snoozed_from_job_id).
  while (remaining > 0) {
    const deletedJobs = await tx.execute<{ id: string }>(sql`
      WITH doomed AS (
        SELECT rj.id
        FROM reminder_jobs rj
        WHERE rj.task_id IN (${idList})
          AND NOT EXISTS (
            SELECT 1 FROM reminder_jobs child
            WHERE child.snoozed_from_job_id = rj.id
          )
        ORDER BY rj.id ASC
        LIMIT ${remaining}
      )
      DELETE FROM reminder_jobs rj
      USING doomed d
      WHERE rj.id = d.id
      RETURNING rj.id
    `);
    if (deletedJobs.length === 0) break;
    remaining -= deletedJobs.length;
  }
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 4. Drain reminders (zero reminder_jobs left for these tasks).
  const deletedReminders = await tx.execute<{ id: string }>(sql`
    WITH doomed AS (
      SELECT id
      FROM reminders
      WHERE task_id IN (${idList})
      ORDER BY id ASC
      LIMIT ${remaining}
    )
    DELETE FROM reminders r
    USING doomed d
    WHERE r.id = d.id
    RETURNING r.id
  `);
  remaining -= deletedReminders.length;
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 5. Drain task_completions leaf-first (respects NO ACTION self-FK reverts_id).
  while (remaining > 0) {
    const deletedCompletions = await tx.execute<{ id: string }>(sql`
      WITH doomed AS (
        SELECT tc.id
        FROM task_completions tc
        WHERE tc.task_id IN (${idList})
          AND NOT EXISTS (
            SELECT 1 FROM task_completions rev
            WHERE rev.reverts_id = tc.id
          )
        ORDER BY tc.id ASC
        LIMIT ${remaining}
      )
      DELETE FROM task_completions tc
      USING doomed d
      WHERE tc.id = d.id
      RETURNING tc.id
    `);
    if (deletedCompletions.length === 0) break;
    remaining -= deletedCompletions.length;
  }
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 6. Drain checklist_items belonging to the locked tasks.
  const deletedChecklist = await tx.execute<{ id: string }>(sql`
    WITH doomed AS (
      SELECT id
      FROM checklist_items
      WHERE task_id IN (${idList})
      ORDER BY id ASC
      LIMIT ${remaining}
    )
    DELETE FROM checklist_items ci
    USING doomed d
    WHERE ci.id = d.id
    RETURNING ci.id
  `);
  remaining -= deletedChecklist.length;
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 7. Drain task_tags belonging to the locked tasks.
  const deletedTaskTags = await tx.execute<{ task_id: string }>(sql`
    WITH doomed AS (
      SELECT task_id, tag_id
      FROM task_tags
      WHERE task_id IN (${idList})
      ORDER BY task_id ASC, tag_id ASC
      LIMIT ${remaining}
    )
    DELETE FROM task_tags tt
    USING doomed d
    WHERE tt.task_id = d.task_id
      AND tt.tag_id = d.tag_id
    RETURNING tt.task_id
  `);
  remaining -= deletedTaskTags.length;
  if (remaining === 0) {
    return { deletedParents: 0, hasMore: true };
  }

  // 8. All dependents of `locked` are now empty; delete up to `remaining` task rows.
  const deletedTasks = await tx.execute<{ id: string }>(sql`
    WITH doomed AS (
      SELECT id
      FROM tasks
      WHERE id IN (${idList})
      ORDER BY id ASC
      LIMIT ${remaining}
    )
    DELETE FROM tasks t
    USING doomed d
    WHERE t.id = d.id
    RETURNING t.id
  `);
  const hasMore = deletedTasks.length < locked.length || locked.length === batchSize;
  return { deletedParents: deletedTasks.length, hasMore };
}

/**
 * Hard-deletes domain rows soft-deleted strictly more than 30 days (`720 hours`) before `now`,
 * in DATA-MODEL dependency order (`subtasks -> parent tasks -> checklist items -> lists -> folders -> tags`):
 *
 * - Bounded transaction size: every transaction deletes/modifies at most `batchSize` total rows
 *   (draining dependents such as `list_members`, `task_tags`, `task_completions`, `reminders`,
 *   `reminder_jobs`, deliveries, action tokens, and detached soft-deleted lists before deleting the
 *   locked parent row) with `FOR UPDATE SKIP LOCKED` in deterministic `id ASC` order.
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
  const subtasksRes = await drainStage(db, 'subtasks', maxBatches, options.testHooks, (tx) =>
    drainTasksBatch(tx, cutoffIso, batchSize, 'subtasks'),
  );
  counts.subtasks = subtasksRes.deleted;
  if (subtasksRes.skipped) return { ...counts, skipped: true };

  // Stage 2: Soft-deleted parent tasks whose subtasks have already been purged.
  const tasksRes = await drainStage(db, 'tasks', maxBatches, options.testHooks, (tx) =>
    drainTasksBatch(tx, cutoffIso, batchSize, 'parents'),
  );
  counts.tasks = tasksRes.deleted;
  if (tasksRes.skipped) return { ...counts, skipped: true };

  // Stage 3: Standalone soft-deleted checklist items on live tasks (no dependent FK history).
  const checklistRes = await drainStage(
    db,
    'checklist_items',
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
      return { deletedParents: deleted.length, hasMore: deleted.length === batchSize };
    },
  );
  counts.checklistItems = checklistRes.deleted;
  if (checklistRes.skipped) return { ...counts, skipped: true };

  // Stage 4: Soft-deleted normal lists whose tasks have already been purged (never Inbox;
  // drain list_members in bounded batches before deleting the list row).
  const listsRes = await drainStage(db, 'lists', maxBatches, options.testHooks, async (tx) => {
    const locked = await tx.execute<{ id: string }>(sql`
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
      `);
    if (locked.length === 0) {
      return { deletedParents: 0, hasMore: false };
    }

    const idList = uuidListSql(locked.map((r) => r.id));
    let remaining = batchSize;

    const deletedMembers = await tx.execute<{ list_id: string }>(sql`
        WITH doomed AS (
          SELECT list_id, user_id
          FROM list_members
          WHERE list_id IN (${idList})
          ORDER BY list_id ASC, user_id ASC
          LIMIT ${remaining}
        )
        DELETE FROM list_members lm
        USING doomed d
        WHERE lm.list_id = d.list_id
          AND lm.user_id = d.user_id
        RETURNING lm.list_id
      `);
    remaining -= deletedMembers.length;
    if (remaining === 0) {
      return { deletedParents: 0, hasMore: true };
    }

    const deleted = await tx.execute<{ id: string }>(sql`
        WITH doomed AS (
          SELECT l.id
          FROM lists l
          WHERE l.id IN (${idList})
            AND NOT EXISTS (
              SELECT 1 FROM list_members lm
              WHERE lm.list_id = l.id
            )
          ORDER BY l.id ASC
          LIMIT ${remaining}
        )
        DELETE FROM lists l
        USING doomed d
        WHERE l.id = d.id
        RETURNING l.id
      `);
    const hasMore = deleted.length < locked.length || locked.length === batchSize;
    return { deletedParents: deleted.length, hasMore };
  });
  counts.lists = listsRes.deleted;
  if (listsRes.skipped) return { ...counts, skipped: true };

  // Stage 5: Soft-deleted folders (lock order: folders -> lists; detach remaining deleted lists in bounded batches).
  const foldersRes = await drainStage(db, 'folders', maxBatches, options.testHooks, async (tx) => {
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
    if (locked.length === 0) {
      return { deletedParents: 0, hasMore: false };
    }

    const idList = uuidListSql(locked.map((r) => r.id));
    let remaining = batchSize;

    const detached = await tx.execute<{ id: string }>(sql`
        WITH doomed AS (
          SELECT id
          FROM lists
          WHERE folder_id IN (${idList})
            AND deleted_at IS NOT NULL
          ORDER BY id ASC
          LIMIT ${remaining}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE lists l
        SET folder_id = NULL
        FROM doomed d
        WHERE l.id = d.id
        RETURNING l.id
      `);
    remaining -= detached.length;
    if (remaining === 0) {
      return { deletedParents: 0, hasMore: true };
    }

    const deleted = await tx.execute<{ id: string }>(sql`
        WITH doomed AS (
          SELECT f.id
          FROM folders f
          WHERE f.id IN (${idList})
            AND NOT EXISTS (
              SELECT 1 FROM lists l
              WHERE l.folder_id = f.id
            )
          ORDER BY f.id ASC
          LIMIT ${remaining}
        )
        DELETE FROM folders f
        USING doomed d
        WHERE f.id = d.id
        RETURNING f.id
      `);
    const madeProgress = detached.length > 0 || deleted.length > 0;
    const hasMore = madeProgress && (deleted.length < locked.length || locked.length === batchSize);
    return { deletedParents: deleted.length, hasMore };
  });
  counts.folders = foldersRes.deleted;
  if (foldersRes.skipped) return { ...counts, skipped: true };

  // Stage 6: Soft-deleted tags (drain task_tags in bounded batches before deleting the tag row).
  const tagsRes = await drainStage(db, 'tags', maxBatches, options.testHooks, async (tx) => {
    const locked = await tx.execute<{ id: string }>(sql`
        SELECT id
        FROM tags
        WHERE deleted_at IS NOT NULL
          AND deleted_at < ${cutoffIso}::timestamptz
        ORDER BY id ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      `);
    if (locked.length === 0) {
      return { deletedParents: 0, hasMore: false };
    }

    const idList = uuidListSql(locked.map((r) => r.id));
    let remaining = batchSize;

    const deletedTaskTags = await tx.execute<{ tag_id: string }>(sql`
        WITH doomed AS (
          SELECT task_id, tag_id
          FROM task_tags
          WHERE tag_id IN (${idList})
          ORDER BY tag_id ASC, task_id ASC
          LIMIT ${remaining}
        )
        DELETE FROM task_tags tt
        USING doomed d
        WHERE tt.task_id = d.task_id
          AND tt.tag_id = d.tag_id
        RETURNING tt.tag_id
      `);
    remaining -= deletedTaskTags.length;
    if (remaining === 0) {
      return { deletedParents: 0, hasMore: true };
    }

    const deleted = await tx.execute<{ id: string }>(sql`
        WITH doomed AS (
          SELECT tg.id
          FROM tags tg
          WHERE tg.id IN (${idList})
            AND NOT EXISTS (
              SELECT 1 FROM task_tags tt
              WHERE tt.tag_id = tg.id
            )
          ORDER BY tg.id ASC
          LIMIT ${remaining}
        )
        DELETE FROM tags tg
        USING doomed d
        WHERE tg.id = d.id
        RETURNING tg.id
      `);
    const hasMore = deleted.length < locked.length || locked.length === batchSize;
    return { deletedParents: deleted.length, hasMore };
  });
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
