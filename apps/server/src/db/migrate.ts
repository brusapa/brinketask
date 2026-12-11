import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import type { Logger } from '../logger.js';
import { createSql } from './client.js';

/** Arbitrary constant key for `pg_advisory_lock`, shared by every BrinkeTask instance. */
const MIGRATION_LOCK_KEY = 4_217_350_061;

/**
 * Applies pending migrations while holding a session-level Postgres advisory lock, so that
 * several instances starting at the same time never migrate concurrently.
 */
export async function runMigrations(
  databaseUrl: string,
  migrationsFolder: string,
  logger: Logger,
): Promise<void> {
  // A single connection: the advisory lock belongs to the session that took it.
  const sql = createSql(databaseUrl, { max: 1 });
  try {
    logger.info('acquiring migration lock');
    await sql`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`;
    try {
      logger.info({ migrationsFolder }, 'applying database migrations');
      await migrate(drizzle(sql), { migrationsFolder });
      logger.info('database migrations up to date');
    } finally {
      // Never let a failed unlock (for example on a dropped connection) replace the original
      // error. Session-level advisory locks are released anyway when the connection closes.
      try {
        await sql`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`;
      } catch (unlockError) {
        logger.warn({ err: unlockError }, 'failed to release the migration lock');
      }
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
