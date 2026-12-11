import { afterAll, describe, expect, it } from 'vitest';
import { migrationsFolder } from '../config.js';
import { createLogger } from '../logger.js';
import { createDatabasePing, createSql } from './client.js';
import { runMigrations } from './migrate.js';

/**
 * Runs against a real Postgres when BRINKETASK_TEST_DATABASE_URL is set (the Nix check sets it
 * up automatically); skipped otherwise.
 */
const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger('silent');

describe.skipIf(!databaseUrl)('database (integration)', () => {
  const sql = createSql(databaseUrl ?? '', { max: 2 });
  afterAll(() => sql.end({ timeout: 5 }));

  it('applies migrations, also when instances start concurrently', async () => {
    const url = databaseUrl ?? '';
    await Promise.all([
      runMigrations(url, migrationsFolder, logger),
      runMigrations(url, migrationsFolder, logger),
      runMigrations(url, migrationsFolder, logger),
    ]);
    await runMigrations(url, migrationsFolder, logger);

    const rows = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
    `;
    expect(rows[0]?.count).toBe(2);
  });

  it('answers the health ping', async () => {
    await expect(createDatabasePing(sql)()).resolves.toBeUndefined();
  });

  it('fails the health ping when the database is unreachable', async () => {
    const unreachable = createSql('postgres://nobody@127.0.0.1:1/none', {
      max: 1,
      connect_timeout: 1,
    });
    try {
      await expect(createDatabasePing(unreachable, 2000)()).rejects.toThrow();
    } finally {
      await unreachable.end({ timeout: 1 });
    }
  });
});
