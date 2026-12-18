import {
  NOTIFICATION_ACTIONS,
  type NotificationAction,
  type NotificationActionResponse,
  type SnoozePreset,
} from '@brinketask/core';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { hashToken, isTokenShaped, randomToken } from '../auth/tokens.js';
import type { Db } from '../db/client.js';
import {
  notificationActionTokens,
  notificationDeliveries,
  reminderJobs,
  tasks,
  users,
} from '../db/schema.js';
import { instantToDbTimestamp } from '../tasks/clock.js';
import { ApiError, badRequest } from '../tasks/errors.js';
import type { Tx } from '../tasks/reminder-jobs.js';
import {
  advanceOrCompleteTaskInTx,
  NeedsAppForOpenSubtasksError,
  snoozeFromJobInTx,
} from '../tasks/service.js';

export const ACTION_TOKEN_TTL_SECONDS = 24 * 60 * 60; // 24 hours
export const ACTION_TOKEN_USED_RETENTION_DAYS = 7;

const SNOOZE_ACTION_TO_PRESET: Record<Exclude<NotificationAction, 'complete'>, SnoozePreset> = {
  snooze_10m: '10m',
  snooze_1h: '1h',
  snooze_tomorrow: 'tomorrow',
};

/**
 * Issues a single-use action token for one `(job, delivery)` inside an existing transaction.
 * Stores only its SHA-256 hash; returns the raw 256-bit base64url token for inclusion in the
 * encrypted push payload (never stored, never logged).
 */
export async function issueActionTokenInTx(
  tx: Tx,
  params: {
    readonly userId: string;
    readonly jobId: string;
    readonly deliveryId: string;
    readonly taskVersion: number;
    readonly now: Temporal.Instant;
    readonly allowedActions?: readonly NotificationAction[] | undefined;
  },
): Promise<string> {
  const rawToken = randomToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = params.now.add({ seconds: ACTION_TOKEN_TTL_SECONDS });

  await tx.insert(notificationActionTokens).values({
    tokenHash,
    userId: params.userId,
    jobId: params.jobId,
    deliveryId: params.deliveryId,
    generation: params.taskVersion,
    allowedActions: [...(params.allowedActions ?? NOTIFICATION_ACTIONS)],
    expiresAt: instantToDbTimestamp(expiresAt),
    usedAt: null,
  });

  return rawToken;
}

/**
 * Executes a cookie-free notification action (`POST /api/v1/notification-actions`) in ONE
 * transaction following the global lock order (`parent task` -> `task` -> `reminder_jobs` ->
 * `notification_action_tokens` -> `notification_deliveries`) to avoid deadlocks across sibling
 * device races and concurrent app mutations.
 */
export async function executeNotificationAction(
  db: Db,
  params: {
    readonly token: string;
    readonly action: string;
    /** Present only if the caller also sent a valid session cookie; must match `token.userId`. */
    readonly sessionUserId: string | null;
  },
  now: Temporal.Instant,
): Promise<NotificationActionResponse> {
  if (!isTokenShaped(params.token)) {
    throw new ApiError(401, 'invalid_token');
  }
  const tokenHash = hashToken(params.token);
  const nowTs = instantToDbTimestamp(now);

  try {
    return await db.transaction(async (tx) => {
      // 1. Lightweight lookup (no lock yet) to reject unknown tokens, cross-user sessions, and
      // disallowed actions before acquiring locks or mutating anything.
      const [meta] = await tx
        .select({
          tokenHash: notificationActionTokens.tokenHash,
          userId: notificationActionTokens.userId,
          jobId: notificationActionTokens.jobId,
          deliveryId: notificationActionTokens.deliveryId,
          allowedActions: notificationActionTokens.allowedActions,
        })
        .from(notificationActionTokens)
        .where(eq(notificationActionTokens.tokenHash, tokenHash))
        .limit(1);

      if (!meta) {
        throw new ApiError(401, 'invalid_token');
      }
      if (params.sessionUserId !== null && params.sessionUserId !== meta.userId) {
        throw new ApiError(401, 'invalid_token');
      }
      if (!meta.allowedActions.includes(params.action)) {
        throw badRequest('unsupported_action');
      }

      // 2. Acquire locks in global hierarchy: users -> parent task -> task -> reminder_jobs.
      await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, meta.userId))
        .for('share')
        .limit(1);

      const [jobMeta] = await tx
        .select({ taskId: reminderJobs.taskId, userId: reminderJobs.userId })
        .from(reminderJobs)
        .where(eq(reminderJobs.id, meta.jobId))
        .limit(1);

      const membershipCondition = sql`EXISTS (
        SELECT 1 FROM list_members lm
        JOIN lists l ON l.id = lm.list_id
        WHERE lm.list_id = ${tasks.listId}
          AND lm.user_id = ${meta.userId}
          AND lm.role <> 'viewer'
          AND l.deleted_at IS NULL
      )`;

      let lockedTask: typeof tasks.$inferSelect | null = null;
      if (jobMeta && jobMeta.userId === meta.userId) {
        const [taskMeta] = await tx
          .select({ parentId: tasks.parentId })
          .from(tasks)
          .where(and(eq(tasks.id, jobMeta.taskId), isNull(tasks.deletedAt), membershipCondition))
          .limit(1);
        if (taskMeta) {
          if (taskMeta.parentId !== null) {
            await tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(
                and(eq(tasks.id, taskMeta.parentId), isNull(tasks.deletedAt), membershipCondition),
              )
              .for('share')
              .limit(1);
          }
          const [taskRow] = await tx
            .select()
            .from(tasks)
            .where(and(eq(tasks.id, jobMeta.taskId), isNull(tasks.deletedAt), membershipCondition))
            .for('update')
            .limit(1);
          lockedTask = taskRow ?? null;
        }
      }

      const [lockedJob] = await tx
        .select()
        .from(reminderJobs)
        .where(eq(reminderJobs.id, meta.jobId))
        .for('update')
        .limit(1);

      // 3. Atomic single-use token consumption (serialized by the job lock above across siblings).
      const [consumed] = await tx
        .update(notificationActionTokens)
        .set({ usedAt: nowTs })
        .where(
          and(
            eq(notificationActionTokens.tokenHash, tokenHash),
            isNull(notificationActionTokens.usedAt),
            gt(notificationActionTokens.expiresAt, nowTs),
            sql`${params.action} = ANY(${notificationActionTokens.allowedActions})`,
          ),
        )
        .returning();

      if (!consumed) {
        const [current] = await tx
          .select({
            usedAt: notificationActionTokens.usedAt,
            expiresAt: notificationActionTokens.expiresAt,
            allowedActions: notificationActionTokens.allowedActions,
          })
          .from(notificationActionTokens)
          .where(eq(notificationActionTokens.tokenHash, tokenHash))
          .limit(1);
        if (!current) {
          throw new ApiError(401, 'invalid_token');
        }
        // Used tokens return 200 already_handled even after expiry (SPEC §5.6 / Deliverable 6).
        if (current.usedAt !== null) {
          return { status: 'already_handled' };
        }
        if (current.expiresAt.getTime() <= nowTs.getTime()) {
          throw new ApiError(401, 'token_expired');
        }
        throw badRequest('unsupported_action');
      }

      const markSiblingsAndDelivery = async () => {
        await tx
          .update(notificationActionTokens)
          .set({ usedAt: nowTs })
          .where(
            and(
              eq(notificationActionTokens.jobId, consumed.jobId),
              isNull(notificationActionTokens.usedAt),
            ),
          );
        await tx
          .update(notificationDeliveries)
          .set({ clickedAt: nowTs, action: params.action })
          .where(eq(notificationDeliveries.id, consumed.deliveryId));
      };

      // 4. Re-check durable handled state under the job lock before applying any effects.
      if (lockedJob && lockedJob.handledAt !== null) {
        await tx
          .update(notificationActionTokens)
          .set({ usedAt: nowTs })
          .where(
            and(
              eq(notificationActionTokens.jobId, consumed.jobId),
              isNull(notificationActionTokens.usedAt),
            ),
          );
        return { status: 'already_handled' };
      }

      // 5. Verify generation equals current tasks.version (and task/job are still live & open).
      if (
        !lockedJob ||
        lockedJob.userId !== consumed.userId ||
        !lockedTask ||
        lockedTask.deletedAt !== null ||
        lockedTask.status !== 'open' ||
        consumed.generation !== lockedTask.version
      ) {
        await markSiblingsAndDelivery();
        return { status: 'stale' };
      }

      const action = params.action as NotificationAction;

      // 6. Apply effect inside the SAME transaction.
      if (action === 'complete') {
        await advanceOrCompleteTaskInTx(
          tx,
          consumed.userId,
          lockedTask.id,
          {
            mode: 'complete',
            expectedVersion: null,
            completeSubtasks: undefined,
            rejectIfNonRecurringWithOpenSubtasks: true,
          },
          now,
        );
        await tx
          .update(reminderJobs)
          .set({ handledAt: nowTs })
          .where(eq(reminderJobs.id, lockedJob.id));
        await markSiblingsAndDelivery();
        return { status: 'handled', action: 'complete', taskId: lockedTask.id };
      }

      const preset = SNOOZE_ACTION_TO_PRESET[action];
      const snoozeResult = await snoozeFromJobInTx(tx, {
        userId: consumed.userId,
        task: lockedTask,
        sourceJob: lockedJob,
        preset,
        now,
      });
      await markSiblingsAndDelivery();

      if (snoozeResult.status === 'already_handled') {
        return { status: 'already_handled' };
      }
      return {
        status: 'handled',
        action,
        taskId: lockedTask.id,
        snoozedUntil: snoozeResult.fireAt,
      };
    });
  } catch (error) {
    if (error instanceof NeedsAppForOpenSubtasksError) {
      // Transaction rolled back cleanly: token remains unconsumed and no task effects were applied.
      return {
        status: 'needs_app',
        taskId: error.taskId,
        url: `/tasks/${error.taskId}`,
      };
    }
    throw error;
  }
}

/**
 * Deletes one batch of expired unused action tokens and used action tokens older than 7 days.
 * Idempotent and bounded by `batchSize`.
 */
export async function purgeActionTokensBatch(
  db: Db,
  now: Temporal.Instant,
  batchSize = 500,
): Promise<number> {
  const nowIso = now.toString();
  const usedCutoffIso = now.subtract({ hours: ACTION_TOKEN_USED_RETENTION_DAYS * 24 }).toString();
  const deleted = await db.execute<{ token_hash: string }>(sql`
    DELETE FROM notification_action_tokens
    WHERE token_hash IN (
      SELECT token_hash
      FROM notification_action_tokens
      WHERE (used_at IS NULL AND expires_at <= ${nowIso}::timestamptz)
         OR (used_at IS NOT NULL AND used_at <= ${usedCutoffIso}::timestamptz)
      LIMIT ${batchSize}
    )
    RETURNING token_hash
  `);
  return deleted.length;
}
