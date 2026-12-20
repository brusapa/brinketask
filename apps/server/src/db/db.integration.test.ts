import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { migrationsFolder } from '../config.js';
import { createLogger } from '../logger.js';
import { updateUserProfile } from '../tasks/service.js';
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
    expect(rows[0]?.count).toBe(10);
  });

  it('applies migrations cleanly on an empty database and upgrades from 0003 with existing data', async () => {
    const baseUrl = databaseUrl ?? '';
    const emptyDbName = 'brinketask_test_empty_0004';
    const upgradeDbName = 'brinketask_test_upgrade_0003_0004';
    const stageDir = mkdtempSync(join(tmpdir(), 'brinketask-mig-0003-'));

    try {
      // Build a 0000..0003-only migrations folder from the real Drizzle files.
      cpSync(join(migrationsFolder, '0000_baseline.sql'), join(stageDir, '0000_baseline.sql'));
      cpSync(
        join(migrationsFolder, '0001_identity_and_lists.sql'),
        join(stageDir, '0001_identity_and_lists.sql'),
      );
      cpSync(
        join(migrationsFolder, '0002_tasks_and_reminders.sql'),
        join(stageDir, '0002_tasks_and_reminders.sql'),
      );
      cpSync(
        join(migrationsFolder, '0003_push_and_notifications.sql'),
        join(stageDir, '0003_push_and_notifications.sql'),
      );
      cpSync(join(migrationsFolder, 'meta'), join(stageDir, 'meta'), { recursive: true });
      const journalPath = join(stageDir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>;
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 3);
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));

      await sql.unsafe(`DROP DATABASE IF EXISTS "${emptyDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${emptyDbName}"`);
      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${upgradeDbName}"`);

      // 1. Clean empty DB → 0004
      const emptyUrl = databaseUrlFor(baseUrl, emptyDbName);
      await runMigrations(emptyUrl, migrationsFolder, logger);
      const emptySql = createSql(emptyUrl, { max: 1 });
      try {
        const [countRow] = await emptySql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
        `;
        expect(countRow?.count).toBe(10);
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
          'tags',
          'task_completions',
          'task_tags',
          'tasks',
          'users',
        ]);
      } finally {
        await emptySql.end({ timeout: 5 });
      }

      // 2. DB at 0003 with existing user + Inbox + folder + list + task + reminder + pending job → upgrade to 0004
      const upgradeUrl = databaseUrlFor(baseUrl, upgradeDbName);
      await runMigrations(upgradeUrl, stageDir, logger);
      const upgradeSql = createSql(upgradeUrl, { max: 2 });
      try {
        const userId = '01950000-0000-7000-8000-000000000010';
        const inboxId = '01950000-0000-7000-8000-000000000011';
        const folderId = '01950000-0000-7000-8000-000000000012';
        const workListId = '01950000-0000-7000-8000-000000000013';
        const taskId = '01950000-0000-7000-8000-000000000001';
        const reminderId = '01950000-0000-7000-8000-000000000002';
        const jobId = '01950000-0000-7000-8000-000000000003';
        await upgradeSql`
          INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name, time_zone)
          VALUES (${userId}, 'https://idp.example', 'existing-user', 'existing@example.com', 'Existing User', 'Europe/Madrid')
        `;
        await upgradeSql`
          INSERT INTO folders (id, owner_id, name, sort_key)
          VALUES (${folderId}, ${userId}, 'Existing Folder', 'a0')
        `;
        await upgradeSql`
          INSERT INTO lists (id, owner_id, folder_id, name, color, sort_key, kind)
          VALUES
            (${inboxId}, ${userId}, NULL, 'Inbox', NULL, 'a0', 'inbox'),
            (${workListId}, ${userId}, ${folderId}, 'Work', '#3b82f6', 'a1', 'normal')
        `;
        await upgradeSql`
          INSERT INTO list_members (list_id, user_id, role)
          VALUES (${inboxId}, ${userId}, 'owner'), (${workListId}, ${userId}, 'owner')
        `;
        await upgradeSql`
          INSERT INTO tasks (id, list_id, created_by, title, sort_key, date_kind, due_date, due_time)
          VALUES (${taskId}, ${inboxId}, ${userId}, 'Pay rent', 'a0', 'datetime', '2026-06-02', '09:00:00')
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
        expect(countRow?.count).toBe(10);
        const [existingUser] = await upgradeSql<{ version: number; updated_at: Date }[]>`
          SELECT version, updated_at FROM users WHERE id = ${userId}
        `;
        expect(existingUser?.version).toBe(1);
        expect(existingUser?.updated_at).toBeInstanceOf(Date);
        const [existingJob] = await upgradeSql<{ id: string; status: string }[]>`
          SELECT id, status FROM reminder_jobs WHERE id = ${jobId}
        `;
        expect(existingJob).toEqual({ id: jobId, status: 'pending' });
        const [regRow] = await upgradeSql<{ ok: boolean }[]>`
          SELECT (
            to_regclass('public.tags') IS NOT NULL
            AND to_regclass('public.task_tags') IS NOT NULL
          ) AS ok
        `;
        expect(regRow?.ok).toBe(true);
        const indexes = await upgradeSql<{ indexname: string }[]>`
          SELECT indexname
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'checklist_items_text_trgm_idx',
              'folders_owner_sort_key_idx',
              'list_members_user_id_idx',
              'lists_folder_id_idx',
              'lists_owner_sort_key_idx',
              'reminder_jobs_user_id_fire_at_idx',
              'tags_owner_id_idx',
              'tags_owner_lower_name_key',
              'task_completions_completed_at_id_idx',
              'task_tags_tag_id_idx',
              'tasks_completed_list_completed_at_idx',
              'tasks_open_list_due_date_idx'
            )
          ORDER BY indexname ASC
        `;
        expect(indexes.map((r) => r.indexname)).toEqual([
          'checklist_items_text_trgm_idx',
          'folders_owner_sort_key_idx',
          'list_members_user_id_idx',
          'lists_folder_id_idx',
          'lists_owner_sort_key_idx',
          'reminder_jobs_user_id_fire_at_idx',
          'tags_owner_id_idx',
          'tags_owner_lower_name_key',
          'task_completions_completed_at_id_idx',
          'task_tags_tag_id_idx',
          'tasks_completed_list_completed_at_idx',
          'tasks_open_list_due_date_idx',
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

  it('upgrades from 0006 to 0007, backfilling legacy NULL all-day reminders so later default and zone changes preserve 06:00 local', async () => {
    const baseUrl = databaseUrl ?? '';
    const upgradeDbName = 'brinketask_test_upgrade_0006_0007';
    const stageDir = mkdtempSync(join(tmpdir(), 'brinketask-mig-0006-'));

    try {
      const pre0007Files = [
        '0000_baseline.sql',
        '0001_identity_and_lists.sql',
        '0002_tasks_and_reminders.sql',
        '0003_push_and_notifications.sql',
        '0004_organization.sql',
        '0005_smart_lists_indexes.sql',
        '0006_search_indexes.sql',
      ];
      for (const file of pre0007Files) {
        cpSync(join(migrationsFolder, file), join(stageDir, file));
      }
      cpSync(join(migrationsFolder, 'meta'), join(stageDir, 'meta'), { recursive: true });
      const journalPath = join(stageDir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>;
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 6);
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));

      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${upgradeDbName}"`);

      const upgradeUrl = databaseUrlFor(baseUrl, upgradeDbName);
      await runMigrations(upgradeUrl, stageDir, logger);

      const upgradeSql = createSql(upgradeUrl, { max: 2 });
      const upgradeAppSql = createSql(upgradeUrl, { max: 2 });
      const upgradeDb = createDb(upgradeAppSql);
      try {
        const userId = '01950000-0000-7000-8000-000000000101';
        const inboxId = '01950000-0000-7000-8000-000000000102';
        const alldayTaskId = '01950000-0000-7000-8000-000000000103';
        const noJobTaskId = '01950000-0000-7000-8000-000000000104';
        const datetimeTaskId = '01950000-0000-7000-8000-000000000105';
        const legacyRemId = '01950000-0000-7000-8000-000000000106';
        const explicitRemId = '01950000-0000-7000-8000-000000000107';
        const noJobLegacyRemId = '01950000-0000-7000-8000-000000000108';
        const offsetRemId = '01950000-0000-7000-8000-000000000109';
        const legacyJobId = '01950000-0000-7000-8000-00000000010a';
        const explicitJobId = '01950000-0000-7000-8000-00000000010b';

        await upgradeSql`
          INSERT INTO users (id, oidc_issuer, oidc_subject, email, display_name, time_zone, default_allday_reminder_time)
          VALUES (${userId}, 'https://idp.example', 'legacy-user', 'legacy@example.com', 'Legacy User', 'Europe/Madrid', '06:00:00')
        `;
        await upgradeSql`
          INSERT INTO lists (id, owner_id, folder_id, name, color, sort_key, kind)
          VALUES (${inboxId}, ${userId}, NULL, 'Inbox', NULL, 'a0', 'inbox')
        `;
        await upgradeSql`
          INSERT INTO list_members (list_id, user_id, role)
          VALUES (${inboxId}, ${userId}, 'owner')
        `;
        await upgradeSql`
          INSERT INTO tasks (id, list_id, created_by, title, sort_key, date_kind, due_date, due_time)
          VALUES
            (${alldayTaskId}, ${inboxId}, ${userId}, 'Legacy all-day task', 'a0', 'allday', '2026-06-15', NULL),
            (${noJobTaskId}, ${inboxId}, ${userId}, 'Legacy all-day task without pending job', 'a1', 'allday', '2026-06-20', NULL),
            (${datetimeTaskId}, ${inboxId}, ${userId}, 'Legacy datetime task', 'a2', 'datetime', '2026-06-15', '09:00:00')
        `;
        await upgradeSql`
          INSERT INTO reminders (id, task_id, trigger_type, offset_minutes, days_before, at_time)
          VALUES
            (${legacyRemId}, ${alldayTaskId}, 'time', NULL, 0, NULL),
            (${explicitRemId}, ${alldayTaskId}, 'time', NULL, 0, '07:30:00'),
            (${noJobLegacyRemId}, ${noJobTaskId}, 'time', NULL, 1, NULL),
            (${offsetRemId}, ${datetimeTaskId}, 'time', 15, NULL, NULL)
        `;
        await upgradeSql`
          INSERT INTO reminder_jobs (id, reminder_id, task_id, user_id, occurrence_date, occurrence_time, fire_at, status, generation, idempotency_key)
          VALUES
            (${legacyJobId}, ${legacyRemId}, ${alldayTaskId}, ${userId}, '2026-06-15', NULL, '2026-06-15T04:00:00Z', 'pending', 1, 'legacy-allday-job'),
            (${explicitJobId}, ${explicitRemId}, ${alldayTaskId}, ${userId}, '2026-06-15', NULL, '2026-06-15T05:30:00Z', 'pending', 1, 'explicit-allday-job')
        `;

        // Upgrade from 0006 -> 0007
        await runMigrations(upgradeUrl, migrationsFolder, logger);

        const backfilled = await upgradeSql<{ id: string; at_time: string | null }[]>`
          SELECT id, at_time::text AS at_time
          FROM reminders
          WHERE id IN (${legacyRemId}, ${explicitRemId}, ${noJobLegacyRemId}, ${offsetRemId})
          ORDER BY id ASC
        `;
        expect(backfilled).toEqual([
          { id: legacyRemId, at_time: '06:00:00' },
          { id: explicitRemId, at_time: '07:30:00' },
          { id: noJobLegacyRemId, at_time: '06:00:00' },
          { id: offsetRemId, at_time: null },
        ]);

        const fixedNow = Temporal.Instant.from('2026-06-01T07:00:00Z');
        // 1. Change default_allday_reminder_time from 06:00 -> 09:00
        const afterDefaultChange = await updateUserProfile(
          upgradeDb,
          userId,
          { version: 1, defaultAlldayReminderTime: '09:00' },
          fixedNow,
          logger,
        );
        expect(afterDefaultChange.version).toBe(2);
        expect(afterDefaultChange.defaultAlldayReminderTime).toBe('09:00');

        const jobsAfterDefault = await upgradeSql<{ id: string; fire_at: Date }[]>`
          SELECT id, fire_at FROM reminder_jobs WHERE id IN (${legacyJobId}, ${explicitJobId}) ORDER BY id ASC
        `;
        expect(
          jobsAfterDefault.map((j) => ({ id: j.id, fireAt: j.fire_at.toISOString() })),
        ).toEqual([
          { id: legacyJobId, fireAt: '2026-06-15T04:00:00.000Z' },
          { id: explicitJobId, fireAt: '2026-06-15T05:30:00.000Z' },
        ]);

        // 2. Change time zone Europe/Madrid -> America/New_York; legacy reminder must use 06:00 EDT (10:00Z), not 09:00 EDT (13:00Z)
        const afterZoneChange = await updateUserProfile(
          upgradeDb,
          userId,
          { version: 2, timeZone: 'America/New_York' },
          fixedNow,
          logger,
        );
        expect(afterZoneChange.version).toBe(3);
        expect(afterZoneChange.timeZone).toBe('America/New_York');

        const jobsAfterZone = await upgradeSql<{ id: string; fire_at: Date }[]>`
          SELECT id, fire_at FROM reminder_jobs WHERE id IN (${legacyJobId}, ${explicitJobId}) ORDER BY id ASC
        `;
        expect(jobsAfterZone.map((j) => ({ id: j.id, fireAt: j.fire_at.toISOString() }))).toEqual([
          { id: legacyJobId, fireAt: '2026-06-15T10:00:00.000Z' },
          { id: explicitJobId, fireAt: '2026-06-15T11:30:00.000Z' },
        ]);
      } finally {
        await upgradeAppSql.end({ timeout: 5 });
        await upgradeSql.end({ timeout: 5 });
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
    }
  });

  it('upgrades from 0007 to 0008, preserving retry tokens, backfilling actioned_at and adding report index', async () => {
    const baseUrl = databaseUrl ?? '';
    const upgradeDbName = 'brinketask_test_upgrade_0007_0008';
    const stageDir = mkdtempSync(join(tmpdir(), 'brinketask-mig-0007-'));

    try {
      const pre0008Files = [
        '0000_baseline.sql',
        '0001_identity_and_lists.sql',
        '0002_tasks_and_reminders.sql',
        '0003_push_and_notifications.sql',
        '0004_organization.sql',
        '0005_smart_lists_indexes.sql',
        '0006_search_indexes.sql',
        '0007_user_preferences_version.sql',
      ];
      for (const file of pre0008Files) {
        cpSync(join(migrationsFolder, file), join(stageDir, file));
      }
      cpSync(join(migrationsFolder, 'meta'), join(stageDir, 'meta'), { recursive: true });
      const journalPath = join(stageDir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>;
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 7);
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));

      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${upgradeDbName}"`);

      const upgradeUrl = databaseUrlFor(baseUrl, upgradeDbName);
      await runMigrations(upgradeUrl, stageDir, logger);

      const upgradeSql = createSql(upgradeUrl, { max: 2 });
      try {
        const userId = '01950000-0000-7000-8000-000000000201';
        const inboxId = '01950000-0000-7000-8000-000000000202';
        const taskId = '01950000-0000-7000-8000-000000000203';
        const remId = '01950000-0000-7000-8000-000000000204';
        const jobId = '01950000-0000-7000-8000-000000000205';
        const subId = '01950000-0000-7000-8000-000000000206';
        const delivId = '01950000-0000-7000-8000-000000000207';

        await upgradeSql`
          INSERT INTO users (id, oidc_issuer, oidc_subject, time_zone)
          VALUES (${userId}, 'https://idp.example', 'upgrade-0008', 'Europe/Madrid')
        `;
        await upgradeSql`
          INSERT INTO lists (id, owner_id, name, sort_key, kind)
          VALUES (${inboxId}, ${userId}, 'Inbox', 'a0', 'inbox')
        `;
        await upgradeSql`
          INSERT INTO list_members (list_id, user_id, role)
          VALUES (${inboxId}, ${userId}, 'owner')
        `;
        await upgradeSql`
          INSERT INTO tasks (id, list_id, created_by, title, sort_key, date_kind, due_date, due_time)
          VALUES (${taskId}, ${inboxId}, ${userId}, 'Legacy retry task', 'a0', 'datetime', '2026-06-15', '09:00:00')
        `;
        await upgradeSql`
          INSERT INTO reminders (id, task_id, trigger_type, offset_minutes)
          VALUES (${remId}, ${taskId}, 'time', 0)
        `;
        await upgradeSql`
          INSERT INTO reminder_jobs (id, reminder_id, task_id, user_id, occurrence_date, occurrence_time, fire_at, status, generation, idempotency_key)
          VALUES (${jobId}, ${remId}, ${taskId}, ${userId}, '2026-06-15', '09:00:00', '2026-06-15T07:00:00Z', 'done', 1, 'upgrade-0008-job')
        `;
        await upgradeSql`
          INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
          VALUES (${subId}, ${userId}, 'https://push.example/0008', 'key', 'auth', 'UA')
        `;
        await upgradeSql`
          INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag, clicked_at, action)
          VALUES (${delivId}, ${jobId}, ${subId}, 'accepted', 2, '2026-06-15T07:00:35Z', 201, ${`reminder:${jobId}`}, '2026-06-15T07:01:00Z', 'complete')
        `;
        await upgradeSql`
          INSERT INTO notification_action_tokens (token_hash, user_id, job_id, delivery_id, generation, allowed_actions, expires_at, used_at)
          VALUES
            ('legacy-attempt-1', ${userId}, ${jobId}, ${delivId}, 1, ARRAY['complete'], '2026-06-16T07:00:05Z', NULL),
            ('legacy-attempt-2', ${userId}, ${jobId}, ${delivId}, 1, ARRAY['complete'], '2026-06-16T07:00:35Z', NULL),
            ('legacy-used-row', ${userId}, ${jobId}, ${delivId}, 1, ARRAY['complete'], '2026-06-16T07:00:00Z', '2026-06-15T07:01:00Z')
        `;

        await runMigrations(upgradeUrl, migrationsFolder, logger);

        const remainingTokens = await upgradeSql<{ token_hash: string; used_at: Date | null }[]>`
          SELECT token_hash, used_at FROM notification_action_tokens
          WHERE delivery_id = ${delivId}
          ORDER BY token_hash ASC
        `;
        expect(remainingTokens.map((r) => r.token_hash)).toEqual([
          'legacy-attempt-1',
          'legacy-attempt-2',
          'legacy-used-row',
        ]);

        const [delivAfter] = await upgradeSql<
          {
            first_attempt_at: Date | null;
            clicked_at: Date | null;
            actioned_at: Date | null;
            action: string | null;
          }[]
        >`
          SELECT first_attempt_at, clicked_at, actioned_at, action FROM notification_deliveries WHERE id = ${delivId}
        `;
        expect(delivAfter).toEqual({
          first_attempt_at: null,
          clicked_at: null,
          actioned_at: new Date('2026-06-15T07:01:00.000Z'),
          action: 'complete',
        });
      } finally {
        await upgradeSql.end({ timeout: 5 });
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
    }
  });

  it('upgrades from 0008 to 0009, enabling kind=reopened with required reverts_id while preserving existing completions', async () => {
    const baseUrl = databaseUrl ?? '';
    const upgradeDbName = 'brinketask_test_upgrade_0008_0009';
    const stageDir = mkdtempSync(join(tmpdir(), 'brinketask-mig-0008-'));

    try {
      const pre0009Files = [
        '0000_baseline.sql',
        '0001_identity_and_lists.sql',
        '0002_tasks_and_reminders.sql',
        '0003_push_and_notifications.sql',
        '0004_organization.sql',
        '0005_smart_lists_indexes.sql',
        '0006_search_indexes.sql',
        '0007_user_preferences_version.sql',
        '0008_notification_report_and_tokens.sql',
      ];
      for (const file of pre0009Files) {
        cpSync(join(migrationsFolder, file), join(stageDir, file));
      }
      cpSync(join(migrationsFolder, 'meta'), join(stageDir, 'meta'), { recursive: true });
      const journalPath = join(stageDir, 'meta', '_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: Array<{ idx: number }>;
      };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 8);
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));

      await sql.unsafe(`DROP DATABASE IF EXISTS "${upgradeDbName}"`);
      await sql.unsafe(`CREATE DATABASE "${upgradeDbName}"`);

      const upgradeUrl = databaseUrlFor(baseUrl, upgradeDbName);
      await runMigrations(upgradeUrl, stageDir, logger);

      const upgradeSql = createSql(upgradeUrl, { max: 2 });
      try {
        const userId = '01950000-0000-7000-8000-000000000301';
        const inboxId = '01950000-0000-7000-8000-000000000302';
        const taskId = '01950000-0000-7000-8000-000000000303';
        const completionId = '01950000-0000-7000-8000-000000000304';
        const reopenedId = '01950000-0000-7000-8000-000000000305';
        const invalidReopenedId = '01950000-0000-7000-8000-000000000306';
        const invalidCompletedId = '01950000-0000-7000-8000-000000000307';

        await upgradeSql`
          INSERT INTO users (id, oidc_issuer, oidc_subject, time_zone)
          VALUES (${userId}, 'https://idp.example', 'upgrade-0009', 'Europe/Madrid')
        `;
        await upgradeSql`
          INSERT INTO lists (id, owner_id, name, sort_key, kind)
          VALUES (${inboxId}, ${userId}, 'Inbox', 'a0', 'inbox')
        `;
        await upgradeSql`
          INSERT INTO list_members (list_id, user_id, role)
          VALUES (${inboxId}, ${userId}, 'owner')
        `;
        await upgradeSql`
          INSERT INTO tasks (id, list_id, created_by, title, sort_key, status, completed_at, completed_by)
          VALUES (${taskId}, ${inboxId}, ${userId}, 'Completed pre-0009', 'a0', 'completed', '2026-06-15T08:00:00Z', ${userId})
        `;
        await upgradeSql`
          INSERT INTO task_completions (id, task_id, completed_at, completed_by, kind, reverts_id, snapshot)
          VALUES (${completionId}, ${taskId}, '2026-06-15T08:00:00Z', ${userId}, 'completed', NULL, '{"taskVersion":1}'::jsonb)
        `;

        await runMigrations(upgradeUrl, migrationsFolder, logger);

        const [countRow] = await upgradeSql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations
        `;
        expect(countRow?.count).toBe(10);

        // `kind = 'reopened'` without `reverts_id` must be rejected by task_completions_reverts_check.
        await expect(
          upgradeSql`
            INSERT INTO task_completions (id, task_id, completed_at, completed_by, kind, reverts_id, snapshot)
            VALUES (${invalidReopenedId}, ${taskId}, '2026-06-15T09:00:00Z', ${userId}, 'reopened', NULL, '{"taskVersion":2}'::jsonb)
          `,
        ).rejects.toThrow();

        // `kind = 'completed'` with `reverts_id` must still be rejected.
        await expect(
          upgradeSql`
            INSERT INTO task_completions (id, task_id, completed_at, completed_by, kind, reverts_id, snapshot)
            VALUES (${invalidCompletedId}, ${taskId}, '2026-06-15T09:00:00Z', ${userId}, 'completed', ${completionId}, '{"taskVersion":2}'::jsonb)
          `,
        ).rejects.toThrow();

        // `kind = 'reopened'` referencing the existing completion succeeds.
        await upgradeSql`
          INSERT INTO task_completions (id, task_id, completed_at, completed_by, kind, reverts_id, snapshot)
          VALUES (${reopenedId}, ${taskId}, '2026-06-15T09:00:00Z', ${userId}, 'reopened', ${completionId}, '{"taskVersion":2}'::jsonb)
        `;

        const rows = await upgradeSql<{ id: string; kind: string; reverts_id: string | null }[]>`
          SELECT id, kind, reverts_id FROM task_completions WHERE task_id = ${taskId} ORDER BY id ASC
        `;
        expect(rows).toEqual([
          { id: completionId, kind: 'completed', reverts_id: null },
          { id: reopenedId, kind: 'reopened', reverts_id: completionId },
        ]);
      } finally {
        await upgradeSql.end({ timeout: 5 });
      }
    } finally {
      rmSync(stageDir, { recursive: true, force: true });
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
