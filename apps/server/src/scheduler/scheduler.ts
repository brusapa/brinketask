import { REMINDER_EXPIRY_MINUTES, type PushPlatform } from '@brinketask/core';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { summarizeError } from '../db/errors.js';
import {
  notificationActionTokens,
  notificationDeliveries,
  pushSubscriptions,
  reminderJobs,
  tasks,
} from '../db/schema.js';
import type { Logger } from '../logger.js';
import { issueActionTokenInTx, purgeActionTokensBatch } from '../push/action-tokens.js';
import { buildReminderPushPayload } from '../push/payload.js';
import type { PushProvider } from '../push/provider.js';
import { applySubscriptionSendOutcome } from '../push/subscriptions.js';
import { dbTimestampToInstant, instantToDbTimestamp, type InstantClock } from '../tasks/clock.js';
import type { Tx } from '../tasks/reminder-jobs.js';

export const SCHEDULER_POLL_INTERVAL_MS = 15_000;
export const JOB_CLAIM_TTL_SECONDS = 120;
export const DELIVERY_CLAIM_TTL_SECONDS = 120;
export const JOB_EXPIRY_OVERDUE_SECONDS = REMINDER_EXPIRY_MINUTES * 60; // 3600 s (1 h)
export const MAX_DELIVERY_ATTEMPTS = 3;
export const RETRY_BACKOFF_BASE_SECONDS = 30;
export const TOKEN_PURGE_INTERVAL_SECONDS = 15 * 60;
const DEFAULT_BATCH_SIZE = 50;
const TERMINAL_DELIVERY_STATUSES = ['accepted', 'gone', 'failed'] as const;

export interface SchedulerTestHooks {
  readonly afterCandidatesSelected?: (info: { deliveryIds: readonly string[] }) => Promise<void>;
  readonly beforePrepareSecondLock?: (info: {
    deliveryId: string;
    jobId: string;
    backendPid: number;
  }) => Promise<void>;
  readonly beforeOutcomeSecondLock?: (info: {
    deliveryId: string;
    jobId: string;
    backendPid: number;
  }) => Promise<void>;
}

export interface ReminderSchedulerOptions {
  readonly db: Db;
  readonly logger: Logger;
  /** Map of platform -> PushProvider. Empty / undefined means push is not configured; scheduler claims nothing. */
  readonly providers?: ReadonlyMap<PushPlatform, PushProvider> | undefined;
  /** Whether the scheduler is enabled (`BRINKETASK_SCHEDULER`, default true). */
  readonly enabled: boolean;
  /** Injected clock returning current UTC instant. Never uses Date.now() internally. */
  readonly now: InstantClock;
  readonly pollIntervalMs?: number | undefined;
  readonly batchSize?: number | undefined;
  /** Test-only hooks for deterministic lock-order concurrency tests. Never set in production. */
  readonly testHooks?: SchedulerTestHooks | undefined;
}

export interface SchedulerTickSummary {
  readonly claimedJobs: number;
  readonly expiredJobs: number;
  readonly handledJobs: number;
  readonly sentDeliveries: number;
  readonly purgedTokens: number;
}

interface PreparedDeliverySend {
  readonly deliveryId: string;
  readonly jobId: string;
  readonly tag: string;
  readonly attempts: number;
  readonly subscription: {
    readonly id: string;
    readonly platform: PushPlatform;
    readonly endpoint: string;
    readonly p256dh: string;
    readonly auth: string;
  };
  readonly payloadJson: string;
}

type PrepareDeliveryResult =
  | { readonly kind: 'ready'; readonly prepared: PreparedDeliverySend }
  | { readonly kind: 'finalize'; readonly jobId: string }
  | { readonly kind: 'skip' };

async function finalizeJobIfAllDeliveriesTerminal(tx: Tx, jobId: string): Promise<void> {
  const deliveries = await tx
    .select({ status: notificationDeliveries.status, error: notificationDeliveries.error })
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.jobId, jobId));
  if (deliveries.length === 0) return;
  const allTerminal = deliveries.every((d) =>
    (TERMINAL_DELIVERY_STATUSES as readonly string[]).includes(d.status),
  );
  if (!allTerminal) return;

  const hasAcceptedDelivery = deliveries.some((d) => d.status === 'accepted');
  const hasExpiredDelivery = deliveries.some((d) => d.status === 'failed' && d.error === 'expired');
  await tx
    .update(reminderJobs)
    .set({
      status: hasExpiredDelivery && !hasAcceptedDelivery ? 'expired' : 'done',
      claimExpiresAt: null,
    })
    .where(and(eq(reminderJobs.id, jobId), eq(reminderJobs.status, 'dispatching')));
}

export function computeRetryBackoffSeconds(attempts: number, retryAfterSeconds?: number): number {
  const exponential = RETRY_BACKOFF_BASE_SECONDS * 4 ** Math.max(0, attempts - 1);
  return retryAfterSeconds !== undefined ? Math.max(exponential, retryAfterSeconds) : exponential;
}

/**
 * Durable in-process reminder scheduler.
 *
 * Delivery semantics: at-least-once across crashes.
 * - Jobs are claimed with `FOR UPDATE SKIP LOCKED` and a 2-minute lease (`claim_expires_at`).
 * - Deliveries are the unit of sending and retry (up to 3 attempts, exponential backoff).
 * - Already `accepted` deliveries are never resent even if a job lease expires.
 * - Crash window: a crash strictly between provider 2xx acceptance and the post-send DB commit
 *   may cause one duplicate send on lease expiry, carrying the exact same `tag` so the browser
 *   replaces it.
 */
export class ReminderScheduler {
  readonly enabled: boolean;
  readonly configured: boolean;
  private readonly db: Db;
  private readonly logger: Logger;
  private readonly providers: ReadonlyMap<PushPlatform, PushProvider>;
  private readonly now: InstantClock;
  private readonly pollIntervalMs: number;
  private readonly batchSize: number;
  private readonly testHooks: SchedulerTestHooks | undefined;

  private readonly startedAt: Temporal.Instant;
  private lastTickAt: Temporal.Instant | null = null;
  private lastProgressAt: Temporal.Instant | null = null;
  private lastPurgeAt: Temporal.Instant | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlightTick: Promise<SchedulerTickSummary> | null = null;
  private stopped = false;

  constructor(options: ReminderSchedulerOptions) {
    this.db = options.db;
    this.logger = options.logger;
    this.providers = options.providers ?? new Map();
    this.enabled = options.enabled;
    this.configured = this.providers.size > 0;
    this.now = options.now;
    this.pollIntervalMs = options.pollIntervalMs ?? SCHEDULER_POLL_INTERVAL_MS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.testHooks = options.testHooks;
    this.startedAt = this.now();
  }

  getStartedAt(): Temporal.Instant {
    return this.startedAt;
  }

  getLastTickAt(): Temporal.Instant | null {
    return this.lastTickAt;
  }

  getLastProgressAt(): Temporal.Instant | null {
    return this.lastProgressAt;
  }

  private recordProgress(): void {
    this.lastProgressAt = this.now();
  }

  /** Starts polling immediately and then every `pollIntervalMs`. No-op if disabled or unconfigured. */
  start(): void {
    if (!this.enabled || !this.configured) {
      return;
    }
    if (this.timer !== null) return;
    this.stopped = false;
    void this.runTickSafe();
    this.timer = setInterval(() => {
      void this.runTickSafe();
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  /** Stops the polling loop and awaits any in-flight tick cleanly. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.inFlightTick !== null) {
      try {
        await this.inFlightTick;
      } catch {
        // Logged by runTickSafe.
      }
    }
  }

  private runTickSafe(): Promise<SchedulerTickSummary> {
    return this.tick().catch((error: unknown) => {
      this.logger.warn({ error: summarizeError(error) }, 'scheduler tick failed');
      return { claimedJobs: 0, expiredJobs: 0, handledJobs: 0, sentDeliveries: 0, purgedTokens: 0 };
    });
  }

  /**
   * Executes one full scheduler cycle (claim due jobs, dispatch claimable deliveries, finalize
   * completed jobs, and run periodic action-token maintenance purge).
   * Single-flight within an instance; safe to call directly from deterministic tests.
   */
  async tick(): Promise<SchedulerTickSummary> {
    if (!this.enabled || !this.configured) {
      return { claimedJobs: 0, expiredJobs: 0, handledJobs: 0, sentDeliveries: 0, purgedTokens: 0 };
    }
    if (this.inFlightTick !== null) {
      return this.inFlightTick;
    }
    const run = this.executeTick().finally(() => {
      this.inFlightTick = null;
    });
    this.inFlightTick = run;
    return run;
  }

  private async executeTick(): Promise<SchedulerTickSummary> {
    let totalClaimedJobs = 0;
    let totalExpiredJobs = 0;
    let totalHandledJobs = 0;
    let totalSentDeliveries = 0;

    // 1. Claim due pending jobs and expired dispatching leases (bounded loop to drain backlogs).
    for (let iter = 0; iter < 20 && !this.stopped; iter += 1) {
      const { claimed, expired, handled, count } = await this.claimDueJobsBatch();
      totalClaimedJobs += claimed;
      totalExpiredJobs += expired;
      totalHandledJobs += handled;
      this.recordProgress();
      if (count < this.batchSize) break;
    }

    // 2. Claim and dispatch due deliveries (pending or expired sending lease).
    for (let iter = 0; iter < 20 && !this.stopped; iter += 1) {
      const candidateIds = await this.findClaimableDeliveryIds();
      if (candidateIds.length === 0) break;
      await this.testHooks?.afterCandidatesSelected?.({ deliveryIds: candidateIds });
      for (const deliveryId of candidateIds) {
        if (this.stopped) break;
        const sent = await this.processOneDelivery(deliveryId);
        if (sent) totalSentDeliveries += 1;
        this.recordProgress();
      }
      if (candidateIds.length < this.batchSize) break;
    }

    // 3. Finalize any dispatching jobs whose deliveries are all terminal.
    await this.finalizeCompletedJobs();
    this.recordProgress();

    // 4. Periodic, batched, idempotent action-token purge.
    let purgedTokens = 0;
    const nowInstant = this.now();
    const shouldPurge =
      this.lastPurgeAt === null ||
      Temporal.Instant.compare(
        nowInstant,
        this.lastPurgeAt.add({ seconds: TOKEN_PURGE_INTERVAL_SECONDS }),
      ) >= 0;
    if (shouldPurge) {
      purgedTokens = await purgeActionTokensBatch(this.db, nowInstant, 500);
      this.lastPurgeAt = nowInstant;
      if (purgedTokens > 0) {
        this.logger.info({ purgedTokens }, 'purged expired or old used notification action tokens');
      }
    }

    const finishedAt = this.now();
    this.lastTickAt = finishedAt;
    this.lastProgressAt = finishedAt;
    return {
      claimedJobs: totalClaimedJobs,
      expiredJobs: totalExpiredJobs,
      handledJobs: totalHandledJobs,
      sentDeliveries: totalSentDeliveries,
      purgedTokens,
    };
  }

  private async claimDueJobsBatch(): Promise<{
    claimed: number;
    expired: number;
    handled: number;
    count: number;
  }> {
    const nowInstant = this.now();
    const nowIso = nowInstant.toString();
    const nowTs = instantToDbTimestamp(nowInstant);
    const claimExpiresTs = instantToDbTimestamp(nowInstant.add({ seconds: JOB_CLAIM_TTL_SECONDS }));
    const expiryCutoff = nowInstant.subtract({ seconds: JOB_EXPIRY_OVERDUE_SECONDS });

    return this.db.transaction(async (tx) => {
      const dueJobs = await tx.execute<{
        id: string;
        task_id: string;
        user_id: string;
        fire_at: Date;
        status: string;
        handled_at: Date | null;
      }>(sql`
        SELECT id, task_id, user_id, fire_at, status, handled_at
        FROM reminder_jobs
        WHERE (status = 'pending' AND fire_at <= ${nowIso}::timestamptz)
           OR (status = 'dispatching' AND claim_expires_at <= ${nowIso}::timestamptz)
        ORDER BY fire_at ASC, id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT ${this.batchSize}
      `);

      let claimed = 0;
      let expired = 0;
      let handled = 0;

      for (const job of dueJobs) {
        if (job.handled_at !== null) {
          const closedDeliveries = await tx
            .update(notificationDeliveries)
            .set({
              status: 'failed',
              error: 'job_handled',
              claimExpiresAt: null,
              nextRetryAt: null,
            })
            .where(
              and(
                eq(notificationDeliveries.jobId, job.id),
                sql`(${notificationDeliveries.status} = 'pending' OR (${notificationDeliveries.status} = 'sending' AND (${notificationDeliveries.claimExpiresAt} IS NULL OR ${notificationDeliveries.claimExpiresAt} <= ${nowIso}::timestamptz)))`,
              ),
            )
            .returning({ id: notificationDeliveries.id });
          await tx
            .update(reminderJobs)
            .set({ status: 'done', claimExpiresAt: null })
            .where(
              and(
                eq(reminderJobs.id, job.id),
                sql`${reminderJobs.status} IN ('pending', 'dispatching')`,
              ),
            );
          handled += 1;
          this.logger.info(
            {
              jobId: job.id,
              taskId: job.task_id,
              closedDeliveries: closedDeliveries.length,
            },
            'reminder job already handled during claim (closed remaining deliveries)',
          );
          continue;
        }

        const fireAtInstant = dbTimestampToInstant(new Date(job.fire_at));
        const isOverdueExpired = Temporal.Instant.compare(fireAtInstant, expiryCutoff) < 0;

        if (job.status === 'pending' && isOverdueExpired) {
          await tx
            .update(reminderJobs)
            .set({ status: 'expired', claimedAt: nowTs, claimExpiresAt: null })
            .where(eq(reminderJobs.id, job.id));
          expired += 1;
          const overdueSeconds = Math.floor(
            (nowInstant.epochMilliseconds - fireAtInstant.epochMilliseconds) / 1000,
          );
          this.logger.info(
            { jobId: job.id, taskId: job.task_id, overdueSeconds },
            'reminder job expired (overdue by more than 1 hour)',
          );
          continue;
        }

        if (job.status === 'dispatching' && isOverdueExpired) {
          const existingDeliveries = await tx
            .select({ status: notificationDeliveries.status })
            .from(notificationDeliveries)
            .where(eq(notificationDeliveries.jobId, job.id));

          if (
            existingDeliveries.length > 0 &&
            existingDeliveries.every((d) =>
              (TERMINAL_DELIVERY_STATUSES as readonly string[]).includes(d.status),
            )
          ) {
            await finalizeJobIfAllDeliveriesTerminal(tx, job.id);
            continue;
          }

          const expiredDeliveries = await tx
            .update(notificationDeliveries)
            .set({
              status: 'failed',
              error: 'expired',
              claimExpiresAt: null,
              nextRetryAt: null,
            })
            .where(
              and(
                eq(notificationDeliveries.jobId, job.id),
                sql`(${notificationDeliveries.status} = 'pending' OR (${notificationDeliveries.status} = 'sending' AND (${notificationDeliveries.claimExpiresAt} IS NULL OR ${notificationDeliveries.claimExpiresAt} <= ${nowIso}::timestamptz)))`,
              ),
            )
            .returning({ id: notificationDeliveries.id });

          const stillActive = await tx
            .select({ id: notificationDeliveries.id })
            .from(notificationDeliveries)
            .where(
              and(
                eq(notificationDeliveries.jobId, job.id),
                sql`${notificationDeliveries.status} NOT IN ('accepted', 'gone', 'failed')`,
              ),
            )
            .limit(1);

          const overdueSeconds = Math.floor(
            (nowInstant.epochMilliseconds - fireAtInstant.epochMilliseconds) / 1000,
          );
          if (stillActive.length === 0) {
            const hasAccepted = existingDeliveries.some((d) => d.status === 'accepted');
            if (hasAccepted) {
              await tx
                .update(reminderJobs)
                .set({ status: 'done', claimedAt: nowTs, claimExpiresAt: null })
                .where(eq(reminderJobs.id, job.id));
              this.logger.info(
                {
                  jobId: job.id,
                  taskId: job.task_id,
                  overdueSeconds,
                  expiredDeliveries: expiredDeliveries.length,
                },
                'reminder job finalized as done during overdue recovery (expired remaining deliveries)',
              );
            } else {
              await tx
                .update(reminderJobs)
                .set({ status: 'expired', claimedAt: nowTs, claimExpiresAt: null })
                .where(eq(reminderJobs.id, job.id));
              expired += 1;
              this.logger.info(
                {
                  jobId: job.id,
                  taskId: job.task_id,
                  overdueSeconds,
                  expiredDeliveries: expiredDeliveries.length,
                },
                'reminder job expired during recovery (overdue by more than 1 hour)',
              );
            }
          } else {
            await tx
              .update(reminderJobs)
              .set({ claimedAt: nowTs, claimExpiresAt: claimExpiresTs })
              .where(eq(reminderJobs.id, job.id));
          }
          continue;
        }

        await tx
          .update(reminderJobs)
          .set({
            status: 'dispatching',
            claimedAt: nowTs,
            claimExpiresAt: claimExpiresTs,
          })
          .where(eq(reminderJobs.id, job.id));
        claimed += 1;

        const activeSubs = await tx
          .select({ id: pushSubscriptions.id })
          .from(pushSubscriptions)
          .where(
            and(eq(pushSubscriptions.userId, job.user_id), isNull(pushSubscriptions.revokedAt)),
          );

        if (activeSubs.length > 0) {
          const tag = `reminder:${job.id}`;
          await tx
            .insert(notificationDeliveries)
            .values(
              activeSubs.map((sub) => ({
                jobId: job.id,
                subscriptionId: sub.id,
                status: 'pending',
                attempts: 0,
                nextRetryAt: nowTs,
                tag,
              })),
            )
            .onConflictDoNothing({
              target: [notificationDeliveries.jobId, notificationDeliveries.subscriptionId],
            });
        }

        const allDeliveries = await tx
          .select({ status: notificationDeliveries.status })
          .from(notificationDeliveries)
          .where(eq(notificationDeliveries.jobId, job.id));

        if (allDeliveries.length === 0) {
          await tx
            .update(reminderJobs)
            .set({ status: 'done', claimExpiresAt: null })
            .where(eq(reminderJobs.id, job.id));
          this.logger.info(
            { jobId: job.id, taskId: job.task_id },
            'reminder job marked done (zero active subscriptions)',
          );
        } else if (
          allDeliveries.every((d) =>
            (TERMINAL_DELIVERY_STATUSES as readonly string[]).includes(d.status),
          )
        ) {
          await tx
            .update(reminderJobs)
            .set({ status: 'done', claimExpiresAt: null })
            .where(eq(reminderJobs.id, job.id));
        }
      }

      return { claimed, expired, handled, count: dueJobs.length };
    });
  }

  private async findClaimableDeliveryIds(): Promise<string[]> {
    const nowIso = this.now().toString();
    const rows = await this.db.execute<{ id: string }>(sql`
      SELECT d.id
      FROM notification_deliveries d
      JOIN reminder_jobs j ON j.id = d.job_id
      WHERE j.status = 'dispatching'
        AND (
          (d.status = 'pending' AND (d.next_retry_at IS NULL OR d.next_retry_at <= ${nowIso}::timestamptz))
          OR (d.status = 'sending' AND d.claim_expires_at <= ${nowIso}::timestamptz)
        )
      ORDER BY COALESCE(d.next_retry_at, j.fire_at) ASC, d.id ASC
      LIMIT ${this.batchSize}
    `);
    return rows.map((r) => r.id);
  }

  /**
   * Claims one delivery in a short transaction (re-checking job liveness by `status`),
   * sends outside the transaction, then records the outcome in a second short transaction.
   * Returns `true` if a provider send was actually attempted.
   */
  private async processOneDelivery(deliveryId: string): Promise<boolean> {
    const nowInstant = this.now();
    const nowTs = instantToDbTimestamp(nowInstant);
    const claimExpiresTs = instantToDbTimestamp(
      nowInstant.add({ seconds: DELIVERY_CLAIM_TTL_SECONDS }),
    );

    const prepareResult = await this.db.transaction(async (tx): Promise<PrepareDeliveryResult> => {
      // 1. Read the delivery's job_id without a lock so we can acquire locks in the global order
      // (task -> reminder_jobs -> notification_action_tokens -> notification_deliveries).
      const [deliveryMeta] = await tx
        .select({ jobId: notificationDeliveries.jobId })
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.id, deliveryId))
        .limit(1);
      if (!deliveryMeta) return { kind: 'skip' };

      // 2. Lock the job FIRST (`FOR SHARE SKIP LOCKED`). If a concurrent cancel, snooze, or
      // outcome holds an exclusive lock on the job, skip this delivery for now instead of
      // blocking or deadlocking.
      const [job] = await tx
        .select()
        .from(reminderJobs)
        .where(eq(reminderJobs.id, deliveryMeta.jobId))
        .for('share', { skipLocked: true })
        .limit(1);
      if (!job) return { kind: 'skip' };

      if (this.testHooks?.beforePrepareSecondLock) {
        const [pidRow] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid()::int AS pid`,
        );
        await this.testHooks.beforePrepareSecondLock({
          deliveryId,
          jobId: job.id,
          backendPid: pidRow!.pid,
        });
      }

      // 3. Lock the delivery (`FOR UPDATE SKIP LOCKED`) and re-check its state and attempt fence.
      const [delivery] = await tx
        .select()
        .from(notificationDeliveries)
        .where(
          and(eq(notificationDeliveries.id, deliveryId), eq(notificationDeliveries.jobId, job.id)),
        )
        .for('update', { skipLocked: true })
        .limit(1);
      if (!delivery) return { kind: 'skip' };

      // Hard guard: terminal deliveries (especially 'accepted') are never sent again.
      if ((TERMINAL_DELIVERY_STATUSES as readonly string[]).includes(delivery.status)) {
        return { kind: 'skip' };
      }
      if (
        delivery.status === 'pending' &&
        delivery.nextRetryAt !== null &&
        delivery.nextRetryAt.getTime() > nowTs.getTime()
      ) {
        return { kind: 'skip' };
      }
      if (
        delivery.status === 'sending' &&
        (delivery.claimExpiresAt === null || delivery.claimExpiresAt.getTime() > nowTs.getTime())
      ) {
        return { kind: 'skip' };
      }

      // Staleness check right before sending: job liveness is decided strictly by `status`
      // (a concurrent complete/edit/delete sets status='cancelled'), NOT by comparing
      // reminder_jobs.generation against tasks.version (DATA-MODEL.md).
      if (job.status !== 'dispatching') {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'job_cancelled',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'skip' };
      }

      if (job.handledAt !== null) {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'job_handled',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'finalize', jobId: job.id };
      }

      const [usedToken] = await tx
        .select({ tokenHash: notificationActionTokens.tokenHash })
        .from(notificationActionTokens)
        .where(
          and(
            eq(notificationActionTokens.deliveryId, delivery.id),
            isNotNull(notificationActionTokens.usedAt),
          ),
        )
        .limit(1);
      if (usedToken) {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'job_handled',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'finalize', jobId: job.id };
      }

      const expiryCutoff = nowInstant.subtract({ seconds: JOB_EXPIRY_OVERDUE_SECONDS });
      const fireAtInstant = dbTimestampToInstant(job.fireAt);
      if (Temporal.Instant.compare(fireAtInstant, expiryCutoff) < 0) {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'expired',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        const overdueSeconds = Math.floor(
          (nowInstant.epochMilliseconds - fireAtInstant.epochMilliseconds) / 1000,
        );
        this.logger.info(
          { jobId: job.id, taskId: job.taskId, deliveryId: delivery.id, overdueSeconds },
          'notification delivery expired before send (overdue by more than 1 hour)',
        );
        return { kind: 'finalize', jobId: job.id };
      }

      if (delivery.attempts >= MAX_DELIVERY_ATTEMPTS) {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'max_attempts_exceeded',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'finalize', jobId: job.id };
      }

      const [subscription] = await tx
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.id, delivery.subscriptionId))
        .limit(1);

      if (!subscription || subscription.revokedAt !== null) {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'gone',
            error: 'subscription_revoked',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'finalize', jobId: job.id };
      }

      const [task] = await tx
        .select({
          id: tasks.id,
          title: tasks.title,
          version: tasks.version,
          status: tasks.status,
          deletedAt: tasks.deletedAt,
        })
        .from(tasks)
        .where(eq(tasks.id, job.taskId))
        .limit(1);

      if (!task || task.deletedAt !== null || task.status !== 'open') {
        await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            error: 'task_unavailable',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(eq(notificationDeliveries.id, delivery.id));
        return { kind: 'finalize', jobId: job.id };
      }

      const nextAttempts = delivery.attempts + 1;
      const nowIso = nowInstant.toString();
      const claimedDelivery = await tx
        .update(notificationDeliveries)
        .set({
          status: 'sending',
          attempts: nextAttempts,
          claimExpiresAt: claimExpiresTs,
          firstAttemptAt: sql`COALESCE(${notificationDeliveries.firstAttemptAt}, ${nowIso}::timestamptz)`,
        })
        .where(
          and(
            eq(notificationDeliveries.id, delivery.id),
            eq(notificationDeliveries.attempts, delivery.attempts),
          ),
        )
        .returning({ id: notificationDeliveries.id });
      if (claimedDelivery.length === 0) return { kind: 'skip' };

      // Issue a single-use action token bound to tasks.version AT SEND TIME.
      const rawToken = await issueActionTokenInTx(tx, {
        userId: job.userId,
        jobId: job.id,
        deliveryId: delivery.id,
        taskVersion: task.version,
        now: nowInstant,
      });

      const payloadJson = JSON.stringify(
        buildReminderPushPayload({
          taskId: task.id,
          taskTitle: task.title,
          tag: delivery.tag,
          token: rawToken,
        }),
      );

      return {
        kind: 'ready',
        prepared: {
          deliveryId: delivery.id,
          jobId: job.id,
          tag: delivery.tag,
          attempts: nextAttempts,
          subscription: {
            id: subscription.id,
            platform: subscription.platform as PushPlatform,
            endpoint: subscription.endpoint,
            p256dh: subscription.p256dh,
            auth: subscription.auth,
          },
          payloadJson,
        },
      };
    });

    if (prepareResult.kind === 'finalize') {
      await this.finalizeJobInTx(prepareResult.jobId);
      return false;
    }
    if (prepareResult.kind !== 'ready') return false;
    const { prepared } = prepareResult;

    // Outbound provider HTTP call happens outside any DB transaction.
    const provider = this.providers.get(prepared.subscription.platform);
    const result = provider
      ? await provider.send(prepared.subscription, prepared.payloadJson, {
          ttlSeconds: JOB_EXPIRY_OVERDUE_SECONDS,
          urgency: 'high',
        })
      : { outcome: 'failed' as const, statusCode: null, error: 'unsupported_platform' };

    const doneInstant = this.now();
    const doneTs = instantToDbTimestamp(doneInstant);

    const claimFence = and(
      eq(notificationDeliveries.id, prepared.deliveryId),
      eq(notificationDeliveries.status, 'sending'),
      eq(notificationDeliveries.attempts, prepared.attempts),
    );

    const applied = await this.db.transaction(async (tx): Promise<boolean> => {
      // Lock the job FIRST (`FOR UPDATE`) to follow global lock order (task -> reminder_jobs ->
      // tokens -> notification_deliveries) and avoid lock-upgrade deadlocks before the fenced
      // delivery update, retryable job-lease extension, and job finalization.
      const [lockedJob] = await tx
        .select({ id: reminderJobs.id })
        .from(reminderJobs)
        .where(eq(reminderJobs.id, prepared.jobId))
        .for('update')
        .limit(1);
      if (!lockedJob) {
        return false;
      }

      if (this.testHooks?.beforeOutcomeSecondLock) {
        const [pidRow] = await tx.execute<{ pid: number }>(
          sql`SELECT pg_backend_pid()::int AS pid`,
        );
        await this.testHooks.beforeOutcomeSecondLock({
          deliveryId: prepared.deliveryId,
          jobId: prepared.jobId,
          backendPid: pidRow!.pid,
        });
      }

      let updated: { id: string }[];
      if (result.outcome === 'accepted') {
        updated = await tx
          .update(notificationDeliveries)
          .set({
            status: 'accepted',
            sentAt: doneTs,
            statusCode: result.statusCode,
            error: null,
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(claimFence)
          .returning({ id: notificationDeliveries.id });
      } else if (result.outcome === 'gone') {
        updated = await tx
          .update(notificationDeliveries)
          .set({
            status: 'gone',
            statusCode: result.statusCode,
            error: result.error ?? 'gone',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(claimFence)
          .returning({ id: notificationDeliveries.id });
      } else if (result.outcome === 'retryable' && prepared.attempts < MAX_DELIVERY_ATTEMPTS) {
        const backoffSecs = computeRetryBackoffSeconds(prepared.attempts, result.retryAfterSeconds);
        const nextRetryInstant = doneInstant.add({ seconds: backoffSecs });
        const nextRetryTs = instantToDbTimestamp(nextRetryInstant);
        const extendedJobLeaseIso = nextRetryInstant
          .add({ seconds: JOB_CLAIM_TTL_SECONDS })
          .toString();
        updated = await tx
          .update(notificationDeliveries)
          .set({
            status: 'pending',
            nextRetryAt: nextRetryTs,
            statusCode: result.statusCode,
            error: result.error ?? 'retryable',
            claimExpiresAt: null,
          })
          .where(claimFence)
          .returning({ id: notificationDeliveries.id });
        if (updated.length > 0) {
          await tx
            .update(reminderJobs)
            .set({
              claimExpiresAt: sql`GREATEST(COALESCE(${reminderJobs.claimExpiresAt}, ${extendedJobLeaseIso}::timestamptz), ${extendedJobLeaseIso}::timestamptz)`,
            })
            .where(
              and(eq(reminderJobs.id, prepared.jobId), eq(reminderJobs.status, 'dispatching')),
            );
        }
      } else {
        updated = await tx
          .update(notificationDeliveries)
          .set({
            status: 'failed',
            statusCode: result.statusCode,
            error: result.error ?? 'failed',
            claimExpiresAt: null,
            nextRetryAt: null,
          })
          .where(claimFence)
          .returning({ id: notificationDeliveries.id });
      }

      if (updated.length === 0) {
        return false;
      }

      await applySubscriptionSendOutcome(tx, prepared.subscription.id, result, doneInstant);
      await finalizeJobIfAllDeliveriesTerminal(tx, prepared.jobId);
      return true;
    });

    if (!applied) {
      this.logger.info(
        {
          jobId: prepared.jobId,
          deliveryId: prepared.deliveryId,
          subscriptionId: prepared.subscription.id,
          outcome: result.outcome,
          statusCode: result.statusCode,
          attempts: prepared.attempts,
        },
        'discarded stale notification delivery outcome after lease loss',
      );
      return true;
    }

    this.logger.info(
      {
        jobId: prepared.jobId,
        deliveryId: prepared.deliveryId,
        subscriptionId: prepared.subscription.id,
        outcome: result.outcome,
        statusCode: result.statusCode,
        attempts: prepared.attempts,
        ...(result.error ? { error: result.error } : {}),
      },
      'notification delivery attempt finished',
    );

    return true;
  }

  private async finalizeJobInTx(jobId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [lockedJob] = await tx
        .select({ id: reminderJobs.id })
        .from(reminderJobs)
        .where(and(eq(reminderJobs.id, jobId), eq(reminderJobs.status, 'dispatching')))
        .for('update', { skipLocked: true })
        .limit(1);
      if (!lockedJob) return;
      await finalizeJobIfAllDeliveriesTerminal(tx, jobId);
    });
  }

  private async finalizeCompletedJobs(): Promise<void> {
    await this.db.execute(sql`
      UPDATE reminder_jobs j
      SET status = CASE
            WHEN EXISTS (
              SELECT 1 FROM notification_deliveries d
              WHERE d.job_id = j.id
                AND d.status = 'failed'
                AND d.error = 'expired'
            ) AND NOT EXISTS (
              SELECT 1 FROM notification_deliveries d
              WHERE d.job_id = j.id
                AND d.status = 'accepted'
            ) THEN 'expired'
            ELSE 'done'
          END,
          claim_expires_at = NULL
      WHERE j.status = 'dispatching'
        AND EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.job_id = j.id)
        AND NOT EXISTS (
          SELECT 1 FROM notification_deliveries d
          WHERE d.job_id = j.id
            AND d.status NOT IN ('accepted', 'gone', 'failed')
        )
    `);
  }
}
