import type { Db } from '../db/client.js';
import { summarizeError } from '../db/errors.js';
import type { Logger } from '../logger.js';
import {
  purgeExpiredActionTokens,
  purgeExpiredTrash,
  type TrashPurgeCounts,
  type TrashPurgeOptions,
} from '../maintenance/trash-purge.js';
import { instantToDbTimestamp, type InstantClock } from '../tasks/clock.js';
import { purgeExpiredLoginStates } from './login-states.js';
import { purgeExpiredSessions } from './sessions.js';

/** Default interval for periodic maintenance (sessions, OIDC states, action tokens, 30-day trash). */
export const PURGE_INTERVAL_MS = 15 * 60_000;

/** Deletes expired sessions and OIDC login states once. */
export async function purgeExpired(db: Db, now: Date) {
  const sessions = await purgeExpiredSessions(db, now);
  const loginStates = await purgeExpiredLoginStates(db, now);
  return { sessions, loginStates };
}

export interface MaintenancePurgeSummary {
  readonly sessions: number;
  readonly loginStates: number;
  readonly actionTokens: number;
  readonly trash: TrashPurgeCounts;
}

/**
 * Runs one full maintenance pass: expired sessions, expired OIDC login states, expired/old-used
 * notification action tokens, and 30-day soft-deleted trash purge (subtasks -> tasks ->
 * checklist items -> lists -> folders -> tags).
 */
export async function runMaintenancePurge(
  db: Db,
  now: Temporal.Instant,
  options?: TrashPurgeOptions,
): Promise<MaintenancePurgeSummary> {
  const { sessions, loginStates } = await purgeExpired(db, instantToDbTimestamp(now));
  const actionTokens = await purgeExpiredActionTokens(db, now, {
    batchSize: options?.batchSize,
    maxBatches: options?.maxBatchesPerStage,
  });
  const trash = await purgeExpiredTrash(db, now, options);
  return { sessions, loginStates, actionTokens, trash };
}

function hasAnyPurgedRows(summary: MaintenancePurgeSummary): boolean {
  return (
    summary.sessions > 0 ||
    summary.loginStates > 0 ||
    summary.actionTokens > 0 ||
    summary.trash.subtasks > 0 ||
    summary.trash.tasks > 0 ||
    summary.trash.checklistItems > 0 ||
    summary.trash.lists > 0 ||
    summary.trash.folders > 0 ||
    summary.trash.tags > 0
  );
}

/**
 * Runs {@link runMaintenancePurge} now and then every `intervalMs` (default {@link PURGE_INTERVAL_MS}),
 * in-process. A failed run is logged and retried at the next interval. Returns a stop function that
 * clears the timer and awaits any in-flight maintenance pass.
 */
export function startPurge(
  db: Db,
  logger: Logger,
  options: {
    readonly intervalMs?: number | undefined;
    readonly now?: InstantClock | undefined;
    readonly batchSize?: number | undefined;
  } = {},
): () => Promise<void> {
  const now: InstantClock = options.now ?? (() => Temporal.Now.instant());
  let inFlight: Promise<void> | null = null;
  let stopped = false;

  const run = (): Promise<void> => {
    if (stopped || inFlight !== null) return inFlight ?? Promise.resolve();
    const pass = (async () => {
      try {
        const purged = await runMaintenancePurge(db, now(), { batchSize: options.batchSize });
        if (hasAnyPurgedRows(purged)) {
          logger.info(purged, 'maintenance purge completed');
        } else if (purged.trash.skipped) {
          logger.debug(purged, 'maintenance trash purge skipped (held by another instance)');
        }
      } catch (error) {
        logger.warn({ error: summarizeError(error) }, 'maintenance purge failed');
      } finally {
        inFlight = null;
      }
    })();
    inFlight = pass;
    return pass;
  };

  void run();
  const timer = setInterval(() => void run(), options.intervalMs ?? PURGE_INTERVAL_MS);
  timer.unref();

  return async () => {
    stopped = true;
    clearInterval(timer);
    if (inFlight !== null) {
      await inFlight;
    }
  };
}
