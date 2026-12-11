import type { Db } from '../db/client.js';
import { summarizeError } from '../db/errors.js';
import type { Logger } from '../logger.js';
import { purgeExpiredLoginStates } from './login-states.js';
import { purgeExpiredSessions } from './sessions.js';

/** How often expired sessions and login states are deleted. */
export const PURGE_INTERVAL_MS = 15 * 60_000;

/** Deletes expired sessions and OIDC login states once. */
export async function purgeExpired(db: Db, now: Date) {
  const sessions = await purgeExpiredSessions(db, now);
  const loginStates = await purgeExpiredLoginStates(db, now);
  return { sessions, loginStates };
}

/**
 * Runs {@link purgeExpired} now and then every {@link PURGE_INTERVAL_MS}, in-process. Expired rows
 * are already ignored when read, so the purge only keeps the tables small; a failed run is logged
 * and retried at the next interval. Returns a function that stops it.
 */
export function startPurge(
  db: Db,
  logger: Logger,
  options: { intervalMs?: number; now?: () => Date } = {},
): () => void {
  const now = options.now ?? (() => new Date());
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const purged = await purgeExpired(db, now());
      if (purged.sessions > 0 || purged.loginStates > 0) {
        logger.info(purged, 'purged expired sessions and login states');
      }
    } catch (error) {
      logger.warn(
        { error: summarizeError(error) },
        'purge of expired sessions and login states failed',
      );
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), options.intervalMs ?? PURGE_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
