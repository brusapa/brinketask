import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createLogger } from '../logger.js';
import { createDatabasePing, createDb, createSql } from './client.js';
import { runMigrations } from './migrate.js';

/**
 * Runs against a real Postgres when BRINKETASK_TEST_DATABASE_URL is set (the Nix check sets it
 * up automatically); skipped otherwise.
 */
const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger('silent');

function databaseUrlFor(baseUrl: string, dbName: string): string {
  const queryIndex = baseUrl.indexOf('?');
  const prefix = queryIndex === -1 ? baseUrl : baseUrl.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : baseUrl.slice(queryIndex);
  const lastSlash = prefix.lastIndexOf('/');
  if (lastSlash === -1) throw new Error('Expected database path in connection URL');
  return `${prefix.slice(0, lastSlash + 1)}${dbName}${query}`;
}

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
    expect(rows[0]?.count).toBe(4);
  });

  it('applies 0003 cleanly on an empty database and on a database at 0002 with existing data', async () => {
    const baseUrl = databaseUrl ?? '';
    const emptyDbName = 'brinketask_test_empty_0003';
    const upgradeDbName = 'brinketask_test_upgrade_0002_0003';
    const stageDir = mkdtempSync(join(tmpdir(), 'brinketask-mig-0002-'));

    try {
      // Build a 0000..0002-only migrations folder from the real Drizzle files.
      cpSync(join(migrationsFolder, '0000_baseline.sql'), join(stageDir, '0000_baseline.sql'));
      cpSync(
        join(migrationsFolder, '0001_identity_and_lists.sql'),
        join(stageDir, '0001_identity_and_lists.sql'),
      );
      cpSync(
        join(migrationsFolder, '0002_tasks_and_reminders.sql'),
        join(stageDir, '0002_tasks_and_reminders.sql'),
      );
      cpSync(join(migrationsFolder, 'meta'), join(stageDir, 'meta'), { recursive: true });
      const journalPath = join(stageDir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>;
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 2);
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));

      await sql.unsafe(`DROP DATABASE IF EXISTS "${emptyDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${emptyDbName}"`);
      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${upgradeDbName}"`);

      // 1. Clean empty DB → 0003
      const emptyUrl = databaseUrlFor(baseUrl, emptyDbName);
      await runMigrations(emptyUrl, migrationsFolder, logger);
      const emptySql = createSql(emptyUrl, { max: 1 });
      try {
        const [countRow] = await emptySql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
        `;
        expect(countRow?.count).toBe(4);
        const tables = await emptySql<{ table_name: string }[]>`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public'
          ORDER BY table_name
        `;
        expect(tables.map((t) => t.table_name)).toEqual([
          'checklist_items',
          'folders',
          'list_members',
          'lists',
          'notification_action_tokens',
          'notification_deliveries',
          'oidc_login_states',
          'push_subscriptions',
          'reminder_jobs',
          'reminders',
          'sessions',
          'task_completions',
          'tasks',
          'users',
        ]);
      } finally {
        await emptySql.end({ timeout: 5 });
      }

      // 2. DB at 0002 with existing user + Inbox + task + reminder + pending job → upgrade to 0003
      const upgradeUrl = databaseUrlFor(baseUrl, upgradeDbName);
      await runMigrations(upgradeUrl, stageDir, logger);
      const upgradeSql = createSql(upgradeUrl, { max: 2 });
      try {
        const upgradeDb = createDb(upgradeSql);
        const { userId } = await upgradeDb.transaction((tx) =>
          upsertUserOnLogin(
            tx,
            {
              issuer: 'https://idp.example',
              subject: 'existing-user',
              email: 'existing@example.com',
              displayName: 'Existing User',
            },
            { defaultTimeZone: 'Europe/Madrid', now: new Date('2026-06-01T08:00:00Z') },
          ),
        );
        const [inbox] = await upgradeSql<{ id: string }[]>`
          SELECT id FROM lists WHERE owner_id = ${userId} AND kind = 'inbox'
        `;
        const taskId = '01950000-0000-7000-8000-000000000001';
        const reminderId = '01950000-0000-7000-8000-000000000002';
        const jobId = '01950000-0000-7000-8000-000000000003';
        await upgradeSql`
          INSERT INTO tasks (id, list_id, created_by, title, sort_key, date_kind, due_date, due_time)
          VALUES (${taskId}, ${inbox!.id}, ${userId}, 'Pay rent', 'a0', 'datetime', '2026-06-02', '09:00:00')
        `;
        await upgradeSql`
          INSERT INTO reminders (id, task_id, trigger_type, offset_minutes)
          VALUES (${reminderId}, ${taskId}, 'time', 0)
        `;
        await upgradeSql`
          INSERT INTO reminder_jobs (id, reminder_id, task_id, user_id, occurrence_date, occurrence_time, fire_at, status, generation, idempotency_key)
          VALUES (${jobId}, ${reminderId}, ${taskId}, ${userId}, '2026-06-02', '09:00:00', '2026-06-02T07:00:00Z', 'pending', 1, 'existing-job-key')
        `;

        await runMigrations(upgradeUrl, migrationsFolder, logger);

        const [countRow] = await upgradeSql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
        `;
        expect(countRow?.count).toBe(4);
        const [existingJob] = await upgradeSql<{ id: string; status: string }[]>`
          SELECT id, status FROM reminder_jobs WHERE id = ${jobId}
        `;
        expect(existingJob).toEqual({ id: jobId, status: 'pending' });
        const [regRow] = await upgradeSql<{ ok: boolean }[]>`
          SELECT (
            to_regclass('public.push_subscriptions') IS NOT NULL
            AND to_regclass('public.notification_deliveries') IS NOT NULL
            AND to_regclass('public.notification_action_tokens') IS NOT NULL
          ) AS ok
        `;
        expect(regRow?.ok).toBe(true);
        const indexes = await upgradeSql<{ indexname: string }[]>`
          SELECT indexname
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'notification_action_tokens_delivery_id_idx',
              'notification_deliveries_subscription_id_idx'
            )
          ORDER BY indexname ASC
        `;
        expect(indexes.map((r) => r.indexname)).toEqual([
          'notification_action_tokens_delivery_id_idx',
          'notification_deliveries_subscription_id_idx',
        ]);
      } finally {
        await upgradeSql.end({ timeout: 5 });
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
      await sql.unsafe(`DROP DATABASE IF EXISTS "${emptyDbName}"`);
      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
    }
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
