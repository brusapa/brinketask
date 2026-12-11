import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { dbTimestampToInstant, type InstantClock } from '../tasks/clock.js';
import type { ReminderScheduler } from './scheduler.js';

/** Maximum allowed overdue age (seconds) for an unclaimed pending job before `/healthz` fails. */
export const HEALTH_OVERDUE_THRESHOLD_SECONDS = 120;
/** Maximum allowed gap (seconds) since the last scheduler progress heartbeat before `/healthz` fails. */
export const HEALTH_STALLED_THRESHOLD_SECONDS = 60;

export type SchedulerHealthCheck =
  | { readonly status: 'ok'; readonly lastTickAt: string | null }
  | { readonly status: 'disabled' }
  | { readonly status: 'unconfigured'; readonly reason: 'push_not_configured' }
  | {
      readonly status: 'error';
      readonly error: 'scheduler_stalled';
      readonly secondsSinceLastTick: number;
    }
  | {
      readonly status: 'error';
      readonly error: 'overdue_jobs';
      readonly oldestOverdueSeconds: number;
    };

export type SchedulerHealthProbe = () => Promise<SchedulerHealthCheck>;

/**
 * Builds the `/healthz` scheduler health probe (SPEC §6, P1-T3 Deliverable 8):
 * - `BRINKETASK_SCHEDULER=false` -> `{ status: 'disabled' }` (does not fail `/healthz`).
 * - VAPID not configured -> `{ status: 'unconfigured', reason: 'push_not_configured' }` (does not fail `/healthz`).
 * - Enabled & configured:
 *   - fails (503) if the loop has not completed a tick for > 60 s;
 *   - fails (503) if any pending `reminder_jobs` row is > 120 s overdue and unclaimed.
 */
export function createSchedulerHealthProbe(params: {
  readonly db: Db;
  readonly scheduler: ReminderScheduler;
  readonly now: InstantClock;
}): SchedulerHealthProbe {
  const { db, scheduler, now } = params;

  return async (): Promise<SchedulerHealthCheck> => {
    if (!scheduler.enabled) {
      return { status: 'disabled' };
    }
    if (!scheduler.configured) {
      return { status: 'unconfigured', reason: 'push_not_configured' };
    }

    const nowInstant = now();
    const lastTickAt = scheduler.getLastTickAt();
    const lastProgressAt = scheduler.getLastProgressAt();
    const reference = lastProgressAt ?? lastTickAt ?? scheduler.getStartedAt();
    const secondsSinceLastTick = Math.floor(
      (nowInstant.epochMilliseconds - reference.epochMilliseconds) / 1000,
    );
    if (secondsSinceLastTick > HEALTH_STALLED_THRESHOLD_SECONDS) {
      return {
        status: 'error',
        error: 'scheduler_stalled',
        secondsSinceLastTick,
      };
    }

    const overdueCutoffIso = nowInstant
      .subtract({ seconds: HEALTH_OVERDUE_THRESHOLD_SECONDS })
      .toString();
    const rows = await db.execute<{ oldest_fire_at: Date | null }>(sql`
      SELECT min(fire_at) AS oldest_fire_at
      FROM reminder_jobs
      WHERE status = 'pending'
        AND fire_at < ${overdueCutoffIso}::timestamptz
    `);
    const oldest = rows[0]?.oldest_fire_at;
    if (oldest !== null && oldest !== undefined) {
      const oldestInstant = dbTimestampToInstant(new Date(oldest));
      const oldestOverdueSeconds = Math.floor(
        (nowInstant.epochMilliseconds - oldestInstant.epochMilliseconds) / 1000,
      );
      return {
        status: 'error',
        error: 'overdue_jobs',
        oldestOverdueSeconds,
      };
    }

    return {
      status: 'ok',
      lastTickAt: lastTickAt ? lastTickAt.toString() : null,
    };
  };
}
