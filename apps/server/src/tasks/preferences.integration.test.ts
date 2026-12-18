import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  meResponseSchema,
  next7ViewResponseSchema,
  type Me,
  type PushPlatform,
  type SnoozeReminderResponse,
  type TaskDto,
} from '@brinketask/core';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { createSession } from '../auth/sessions.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { pushSubscriptions, reminderJobs, reminders, tasks } from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import type {
  PushProvider,
  PushSendOptions,
  PushSendResult,
  PushSubscriptionTarget,
} from '../push/provider.js';
import { createSchedulerHealthProbe } from '../scheduler/health.js';
import { ReminderScheduler } from '../scheduler/scheduler.js';
import { instantToDbTimestamp } from './clock.js';
import { ApiError } from './errors.js';
import {
  computeReminderJobIdempotencyKey,
  RECOMPUTE_BATCH_SIZE,
  recomputeFloatingReminderJobsForUser,
} from './reminder-jobs.js';
import { completeTask, updateUserProfile } from './service.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  readonly id: string;
  readonly cookie: string;
  readonly inboxId: string;
}

interface ReminderJobDbRow {
  readonly id: string;
  readonly reminder_id: string;
  readonly task_id: string;
  readonly user_id: string;
  readonly occurrence_date: string;
  readonly occurrence_time: string | null;
  readonly fire_at: Date;
  readonly status: string;
  readonly snoozed_from_job_id: string | null;
}

class RecordingPushProvider implements PushProvider {
  readonly platform: PushPlatform = 'webpush';
  readonly sent: Array<{
    readonly subscription: PushSubscriptionTarget;
    readonly payload: string;
    readonly options: PushSendOptions | undefined;
  }> = [];

  send(
    subscription: PushSubscriptionTarget,
    payload: string,
    options?: PushSendOptions,
  ): Promise<PushSendResult> {
    this.sent.push({ subscription, payload, options });
    return Promise.resolve({ outcome: 'accepted', statusCode: 201 });
  }
}

describe.skipIf(!databaseUrl)('profile & preferences REST API (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 10 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-prefs-api-'));

  let currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

  const capturedLogs: Record<string, unknown>[] = [];
  const testLogger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        capturedLogs.push(JSON.parse(line) as Record<string, unknown>);
      },
    },
  );

  let pushProvider: RecordingPushProvider;
  let scheduler: ReminderScheduler;
  let app: ReturnType<typeof createApp>;
  let alice: TestUser;
  let bob: TestUser;

  async function seedUser(subject: string, timeZone = 'Europe/Madrid'): Promise<TestUser> {
    const { userId } = await db.transaction((tx) =>
      upsertUserOnLogin(
        tx,
        {
          issuer: 'https://idp.example',
          subject,
          email: `${subject}@example.com`,
          displayName: subject,
        },
        { defaultTimeZone: timeZone, now: nowDate() },
      ),
    );
    const { token } = await createSession(db, {
      userId,
      now: nowDate(),
      userAgent: 'vitest',
      ip: '192.0.2.30',
    });
    const [inbox] = await sql<{ id: string }[]>`
      SELECT id FROM lists WHERE owner_id = ${userId} AND kind = 'inbox'
    `;
    return {
      id: userId,
      cookie: `${SESSION_COOKIE}=${token}`,
      inboxId: inbox!.id,
    };
  }

  async function seedPushSubscription(userId: string, suffix = '1'): Promise<string> {
    const [sub] = await db
      .insert(pushSubscriptions)
      .values({
        userId,
        endpoint: `https://push.example.com/sub/${userId}/${suffix}`,
        p256dh:
          'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U',
        auth: 'tBHItJI5svbpez7KI4CCXg',
        userAgent: 'vitest',
        deviceLabel: `Device ${suffix}`,
        platform: 'webpush',
        createdAt: nowDate(),
      })
      .returning({ id: pushSubscriptions.id });
    return sub!.id;
  }

  function apiRequest(
    user: TestUser | null,
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { ...extraHeaders };
    if (user) headers.cookie = user.cookie;
    if (method !== 'GET' && method !== 'HEAD' && !('origin' in headers)) {
      headers.origin = PUBLIC_URL;
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return Promise.resolve(app.request(`/api/v1${path}`, init));
  }

  async function queryJobsByTask(taskId: string): Promise<ReminderJobDbRow[]> {
    return sql<ReminderJobDbRow[]>`
      SELECT id, reminder_id, task_id, user_id, occurrence_date::text, occurrence_time::text,
             fire_at, status, snoozed_from_job_id
      FROM reminder_jobs
      WHERE task_id = ${taskId}
      ORDER BY fire_at ASC, id ASC
    `;
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl ?? '', migrationsFolder, testLogger);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await appSql.end({ timeout: 5 });
    rmSync(staticDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    capturedLogs.length = 0;
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members, tasks, checklist_items, task_completions, reminders, reminder_jobs, push_subscriptions, notification_deliveries, notification_action_tokens CASCADE`;
    pushProvider = new RecordingPushProvider();
    const providers = new Map<PushPlatform, PushProvider>([['webpush', pushProvider]]);
    scheduler = new ReminderScheduler({
      db,
      logger: testLogger,
      providers,
      enabled: true,
      now: nowInstant,
    });
    app = createApp({
      logger: testLogger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: createSchedulerHealthProbe({ db, scheduler, now: nowInstant }),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: undefined,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.30',
        now: nowDate,
      },
      nowInstant,
    });
    alice = await seedUser('alice', 'Europe/Madrid');
    bob = await seedUser('bob', 'Europe/Madrid');
  });

  it('rejects unauthenticated GET and PATCH /me with 401 and foreign Origin with 403', async () => {
    const getUnauth = await apiRequest(null, 'GET', '/me');
    expect(getUnauth.status).toBe(401);
    expect(await getUnauth.json()).toEqual({ error: 'unauthenticated' });

    const patchUnauth = await apiRequest(null, 'PATCH', '/me', { version: 1, theme: 'dark' });
    expect(patchUnauth.status).toBe(401);
    expect(await patchUnauth.json()).toEqual({ error: 'unauthenticated' });

    const badOrigin = await apiRequest(
      alice,
      'PATCH',
      '/me',
      { version: 1, theme: 'dark' },
      { origin: 'https://evil.example' },
    );
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual({ error: 'invalid_origin' });
  });

  it('GET /me returns full default preferences and PATCH /me applies partial updates with validation', async () => {
    const initialRes = await apiRequest(alice, 'GET', '/me');
    expect(initialRes.status).toBe(200);
    expect(initialRes.headers.get('cache-control')).toBe('no-store');
    const initial = meResponseSchema.parse(await initialRes.json());
    expect(initial).toEqual({
      id: alice.id,
      displayName: 'alice',
      email: 'alice@example.com',
      timeZone: 'Europe/Madrid',
      locale: 'en',
      weekStart: 1,
      dateFormat: 'dd/MM/yyyy',
      timeFormat24h: true,
      defaultAlldayReminderTime: '06:00',
      theme: 'system',
      version: 1,
    });

    // Validation errors -> 400 with exact stable error codes (never bumping version)
    const invalidCases: ReadonlyArray<{ body: unknown; error: string }> = [
      { body: { theme: 'dark' }, error: 'invalid_version' },
      { body: { version: 0, theme: 'dark' }, error: 'invalid_version' },
      { body: { version: 1 }, error: 'empty_patch' },
      { body: { version: 1, timezone: 'America/New_York' }, error: 'unknown_field' },
      { body: { version: 1, email: 'spoof@example.com' }, error: 'unknown_field' },
      { body: { version: 1, timeZone: '+02:00' }, error: 'invalid_time_zone' },
      { body: { version: 1, timeZone: 'Etc/GMT+5' }, error: 'invalid_time_zone' },
      { body: { version: 1, timeZone: 'SystemV/EST5' }, error: 'invalid_time_zone' },
      { body: { version: 1, timeZone: 'Mars/Olympus' }, error: 'invalid_time_zone' },
      { body: { version: 1, weekStart: 0 }, error: 'invalid_week_start' },
      { body: { version: 1, weekStart: 8 }, error: 'invalid_week_start' },
      { body: { version: 1, weekStart: 2.5 }, error: 'invalid_week_start' },
      { body: { version: 1, dateFormat: 'DD/MM/YYYY' }, error: 'invalid_date_format' },
      { body: { version: 1, timeFormat24h: 'true' }, error: 'invalid_time_format_24h' },
      {
        body: { version: 1, defaultAlldayReminderTime: '6:00' },
        error: 'invalid_default_allday_reminder_time',
      },
      {
        body: { version: 1, defaultAlldayReminderTime: '06:00:00' },
        error: 'invalid_default_allday_reminder_time',
      },
      {
        body: { version: 1, defaultAlldayReminderTime: '24:00' },
        error: 'invalid_default_allday_reminder_time',
      },
      { body: { version: 1, theme: 'sepia' }, error: 'invalid_theme' },
      { body: { version: 1, locale: 'es' }, error: 'invalid_locale' },
      { body: { version: 1, locale: 'en-US' }, error: 'invalid_locale' },
    ];

    for (const tc of invalidCases) {
      const res = await apiRequest(alice, 'PATCH', '/me', tc.body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: tc.error });
    }

    // Malformed JSON -> 400 invalid_json
    const badJson = await app.request('/api/v1/me', {
      method: 'PATCH',
      headers: {
        cookie: alice.cookie,
        origin: PUBLIC_URL,
        'content-type': 'application/json',
      },
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: 'invalid_json' });

    // Partial update 1: theme + weekStart + dateFormat
    const p1Res = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      weekStart: 7,
      dateFormat: 'yyyy-MM-dd',
      theme: 'dark',
    });
    expect(p1Res.status).toBe(200);
    const p1 = meResponseSchema.parse(await p1Res.json());
    expect(p1).toEqual({
      ...initial,
      weekStart: 7,
      dateFormat: 'yyyy-MM-dd',
      theme: 'dark',
      version: 2,
    });

    // Partial update 2: IANA link canonicalization + timeFormat24h + defaultAlldayReminderTime + locale
    const p2Res = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'Asia/Calcutta',
      timeFormat24h: false,
      defaultAlldayReminderTime: '08:30',
      locale: 'en',
    });
    expect(p2Res.status).toBe(200);
    const p2 = meResponseSchema.parse(await p2Res.json());
    expect(p2).toEqual({
      ...p1,
      timeZone: 'Asia/Kolkata',
      timeFormat24h: false,
      defaultAlldayReminderTime: '08:30',
      locale: 'en',
      version: 3,
    });

    // Subsequent GET /me returns the exact persisted state
    const afterGetRes = await apiRequest(alice, 'GET', '/me');
    expect(afterGetRes.status).toBe(200);
    expect(meResponseSchema.parse(await afterGetRes.json())).toEqual(p2);

    // Stale version -> 409 version_conflict with currentVersion
    const staleRes = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      theme: 'light',
    });
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toEqual({ error: 'version_conflict', currentVersion: 3 });
  });

  it('zone change Madrid -> New York -> Madrid recomputes floating & all-day pending jobs and leaves pinned, non-pending, and snooze chains untouched', async () => {
    // 2026-06-15: Europe/Madrid is CEST (UTC+2), America/New_York is EDT (UTC-4).
    // 1. Floating datetime with 2 reminders: at time (09:00) and 30 min before (08:30)
    const floating = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Floating 09:00',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        reminders: [
          { kind: 'offset', offsetMinutes: 0 },
          { kind: 'offset', offsetMinutes: 30 },
        ],
      })
    ).json()) as TaskDto;

    // 2. All-day task with 2 reminders: default (06:00) on day, explicit 09:30 1 day before
    const allday = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'All-day task',
        dateKind: 'allday',
        dueDate: '2026-06-15',
        reminders: [
          { kind: 'allday', daysBefore: 0 },
          { kind: 'allday', daysBefore: 1, atTime: '09:30' },
        ],
      })
    ).json()) as TaskDto;

    // 3. Pinned datetime task in Asia/Tokyo (UTC+9): 09:00 JST = 00:00Z
    const pinned = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Pinned Tokyo 09:00',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        timeZone: 'Asia/Tokyo',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    // 4. Floating task with already-fired reminder + relative +10m snooze child (must keep offset!)
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:00Z');
    const snoozedTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Snoozed floating task',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '09:00', // 07:00Z in Madrid -> already fired at 07:05Z
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const snoozeRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${snoozedTask.id}/reminders/${snoozedTask.reminders[0]!.id}/snooze`,
      { preset: '10m' },
    );
    expect(snoozeRes.status).toBe(200);
    const snoozed = (await snoozeRes.json()) as SnoozeReminderResponse;
    expect(snoozed.status).toBe('snoozed');
    expect(snoozed.fireAt).toBe('2026-06-01T07:15:00Z');

    // 4b. Floating task with `tomorrow` snooze child (frozen instant computed at snooze time)
    const tomorrowSnoozedTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Tomorrow-snoozed floating task',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '09:00', // 07:00Z in Madrid -> already fired at 07:05Z
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const tomorrowSnoozeRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${tomorrowSnoozedTask.id}/reminders/${tomorrowSnoozedTask.reminders[0]!.id}/snooze`,
      { preset: 'tomorrow' },
    );
    expect(tomorrowSnoozeRes.status).toBe(200);
    const tomorrowSnoozed = (await tomorrowSnoozeRes.json()) as SnoozeReminderResponse;
    expect(tomorrowSnoozed.status).toBe('snoozed');
    expect(tomorrowSnoozed.fireAt).toBe('2026-06-02T07:00:00Z');

    // 5. Non-pending jobs (dispatching, done, cancelled, expired) on a floating task -> untouched
    const statusTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Non-pending statuses',
        dateKind: 'datetime',
        dueDate: '2026-06-20',
        dueTime: '12:00',
        reminders: [
          { kind: 'offset', offsetMinutes: 0 },
          { kind: 'offset', offsetMinutes: 10 },
          { kind: 'offset', offsetMinutes: 20 },
          { kind: 'offset', offsetMinutes: 30 },
        ],
      })
    ).json()) as TaskDto;
    const statusJobsBefore = await queryJobsByTask(statusTask.id);
    expect(statusJobsBefore).toHaveLength(4);
    const nonPendingStatuses = ['dispatching', 'done', 'cancelled', 'expired'] as const;
    for (let i = 0; i < nonPendingStatuses.length; i += 1) {
      await sql`
        UPDATE reminder_jobs
        SET status = ${nonPendingStatuses[i]!}
        WHERE id = ${statusJobsBefore[i]!.id}
      `;
    }
    const statusSnapshotBefore = (await queryJobsByTask(statusTask.id)).map((j) => ({
      id: j.id,
      status: j.status,
      fireAt: j.fire_at.toISOString(),
    }));

    // Verify initial Madrid instants
    const floatingMadrid = (await queryJobsByTask(floating.id)).map((j) => j.fire_at.toISOString());
    const alldayMadrid = (await queryJobsByTask(allday.id)).map((j) => j.fire_at.toISOString());
    const pinnedBefore = await queryJobsByTask(pinned.id);
    expect(floatingMadrid).toEqual(['2026-06-15T06:30:00.000Z', '2026-06-15T07:00:00.000Z']);
    expect(alldayMadrid).toEqual(['2026-06-14T07:30:00.000Z', '2026-06-15T04:00:00.000Z']);
    expect(pinnedBefore.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T00:00:00.000Z']);

    // Switch Madrid -> America/New_York (EDT = UTC-4, via IANA link US/Eastern)
    const toNyRes = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      timeZone: 'US/Eastern',
    });
    expect(toNyRes.status).toBe(200);
    const toNy = (await toNyRes.json()) as Me;
    expect(toNy.timeZone).toBe('America/New_York');
    expect(toNy.version).toBe(2);

    const floatingNy = (await queryJobsByTask(floating.id)).map((j) => j.fire_at.toISOString());
    const alldayNy = (await queryJobsByTask(allday.id)).map((j) => j.fire_at.toISOString());
    expect(floatingNy).toEqual(['2026-06-15T12:30:00.000Z', '2026-06-15T13:00:00.000Z']);
    expect(alldayNy).toEqual(['2026-06-14T13:30:00.000Z', '2026-06-15T10:00:00.000Z']);

    // Pinned job untouched (same id & fire_at)
    const pinnedAfterNy = await queryJobsByTask(pinned.id);
    expect(pinnedAfterNy.map((j) => ({ id: j.id, fireAt: j.fire_at.toISOString() }))).toEqual(
      pinnedBefore.map((j) => ({ id: j.id, fireAt: j.fire_at.toISOString() })),
    );

    // Snooze child kept its exact relative +10m fire_at (2026-06-01T07:15:00.000Z)
    const snoozeJobsAfterNy = (await queryJobsByTask(snoozedTask.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(snoozeJobsAfterNy).toHaveLength(1);
    expect(snoozeJobsAfterNy[0]?.id).toBe(snoozed.jobId);
    expect(snoozeJobsAfterNy[0]?.snoozed_from_job_id).not.toBeNull();
    expect(snoozeJobsAfterNy[0]?.fire_at.toISOString()).toBe('2026-06-01T07:15:00.000Z');

    // `tomorrow` snooze child remains a frozen instant computed at snooze time (2026-06-02T07:00:00.000Z)
    const tomorrowSnoozeJobsAfterNy = (await queryJobsByTask(tomorrowSnoozedTask.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(tomorrowSnoozeJobsAfterNy).toHaveLength(1);
    expect(tomorrowSnoozeJobsAfterNy[0]?.id).toBe(tomorrowSnoozed.jobId);
    expect(tomorrowSnoozeJobsAfterNy[0]?.snoozed_from_job_id).not.toBeNull();
    expect(tomorrowSnoozeJobsAfterNy[0]?.fire_at.toISOString()).toBe('2026-06-02T07:00:00.000Z');

    // Non-pending jobs (dispatching/done/cancelled/expired) completely untouched
    const statusSnapshotAfterNy = (await queryJobsByTask(statusTask.id)).map((j) => ({
      id: j.id,
      status: j.status,
      fireAt: j.fire_at.toISOString(),
    }));
    expect(statusSnapshotAfterNy).toEqual(statusSnapshotBefore);

    // Switch back America/New_York -> Europe/Madrid
    const backMadridRes = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'Europe/Madrid',
    });
    expect(backMadridRes.status).toBe(200);
    expect(((await backMadridRes.json()) as Me).version).toBe(3);

    expect((await queryJobsByTask(floating.id)).map((j) => j.fire_at.toISOString())).toEqual(
      floatingMadrid,
    );
    expect((await queryJobsByTask(allday.id)).map((j) => j.fire_at.toISOString())).toEqual(
      alldayMadrid,
    );
    expect((await queryJobsByTask(pinned.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T00:00:00.000Z',
    ]);
  });

  it('resolves DST spring-forward gaps and fall-back overlaps on the new zone with disambiguation: compatible', async () => {
    currentInstant = Temporal.Instant.from('2026-01-15T12:00:00Z');

    // 2026-03-08 02:30: valid in Europe/Madrid (CET = UTC+1 -> 01:30Z),
    // nonexistent in America/New_York (spring forward 02:00->03:00 -> shifts to 03:30 EDT = 07:30Z).
    const nyGapDatetime = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'NY spring gap datetime',
        dateKind: 'datetime',
        dueDate: '2026-03-08',
        dueTime: '02:30',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    const nyGapAllday = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'NY spring gap allday',
        dateKind: 'allday',
        dueDate: '2026-03-08',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '02:30' }],
      })
    ).json()) as TaskDto;

    // 2026-11-01 01:30: ambiguous in America/New_York (fall back 02:00->01:00);
    // compatible picks FIRST instant = 01:30 EDT (UTC-4) = 05:30Z.
    const nyOverlapDatetime = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'NY fall overlap datetime',
        dateKind: 'datetime',
        dueDate: '2026-11-01',
        dueTime: '01:30',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    // 2026-03-29 02:30: valid in America/New_York (EDT = UTC-4 -> 06:30Z),
    // nonexistent in Europe/Madrid (spring forward 02:00->03:00 -> shifts to 03:30 CEST = 01:30Z).
    const madridGapDatetime = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Madrid spring gap',
        dateKind: 'datetime',
        dueDate: '2026-03-29',
        dueTime: '02:30',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    // 2026-10-25 02:30: ambiguous in Europe/Madrid (fall back 03:00->02:00);
    // compatible picks FIRST instant = 02:30 CEST (UTC+2) = 00:30Z.
    const madridOverlapDatetime = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Madrid fall overlap',
        dateKind: 'datetime',
        dueDate: '2026-10-25',
        dueTime: '02:30',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    // Switch Europe/Madrid -> America/New_York
    const toNy = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      timeZone: 'America/New_York',
    });
    expect(toNy.status).toBe(200);

    expect((await queryJobsByTask(nyGapDatetime.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-03-08T07:30:00.000Z',
    ]);
    expect((await queryJobsByTask(nyGapAllday.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-03-08T07:30:00.000Z',
    ]);
    expect(
      (await queryJobsByTask(nyOverlapDatetime.id)).map((j) => j.fire_at.toISOString()),
    ).toEqual(['2026-11-01T05:30:00.000Z']);
    expect(
      (await queryJobsByTask(madridGapDatetime.id)).map((j) => j.fire_at.toISOString()),
    ).toEqual(['2026-03-29T06:30:00.000Z']);

    // Switch America/New_York -> Europe/Madrid
    const toMadrid = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'Europe/Madrid',
    });
    expect(toMadrid.status).toBe(200);

    expect(
      (await queryJobsByTask(madridGapDatetime.id)).map((j) => j.fire_at.toISOString()),
    ).toEqual(['2026-03-29T01:30:00.000Z']);
    expect(
      (await queryJobsByTask(madridOverlapDatetime.id)).map((j) => j.fire_at.toISOString()),
    ).toEqual(['2026-10-25T00:30:00.000Z']);
  });

  it('applies the 1-hour late-delivery rule when zone change moves jobs into the past (< 1h due & sent, > 1h expired & logged)', async () => {
    await seedPushSubscription(alice.id);

    // Start Alice in America/New_York (EDT = UTC-4) at now = 2026-06-15T10:00:00Z (06:00 NY).
    currentInstant = Temporal.Instant.from('2026-06-15T10:00:00Z');
    const initNy = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      timeZone: 'America/New_York',
    });
    expect(initNy.status).toBe(200);

    // All three tasks are in the FUTURE in New York (13:00Z..15:30Z) before switching to Madrid (UTC+2):
    // - Task A (11:30): in Madrid = 09:30Z -> 30 min late (< 1 h) -> stays pending -> sent!
    // - Task B (11:00): in Madrid = 09:00Z -> exact 60 min late (boundary, not > 1 h) -> stays pending -> sent!
    // - Task C (10:59): in Madrid = 08:59Z -> 61 min late (> 1 h) -> immediately expired & logged!
    // - Task D (09:00): in Madrid = 07:00Z -> 3 h late (> 1 h) -> immediately expired & logged!
    const taskA = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: '30m late in Madrid',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '11:30',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const taskB = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Exact 60m boundary in Madrid',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '11:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const taskC = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: '61m late in Madrid',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '10:59',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const taskD = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: '3h late in Madrid',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    capturedLogs.length = 0;

    // Switch New York -> Europe/Madrid (UTC+2)
    const switchRes = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'Europe/Madrid',
    });
    expect(switchRes.status).toBe(200);

    const [jobA] = await queryJobsByTask(taskA.id);
    const [jobB] = await queryJobsByTask(taskB.id);
    const [jobC] = await queryJobsByTask(taskC.id);
    const [jobD] = await queryJobsByTask(taskD.id);

    // < 1 h and == 1 h stay pending with recomputed fire_at; > 1 h are expired (never dropped)
    expect(jobA?.status).toBe('pending');
    expect(jobA?.fire_at.toISOString()).toBe('2026-06-15T09:30:00.000Z');
    expect(jobB?.status).toBe('pending');
    expect(jobB?.fire_at.toISOString()).toBe('2026-06-15T09:00:00.000Z');
    expect(jobC?.status).toBe('expired');
    expect(jobC?.fire_at.toISOString()).toBe('2026-06-15T08:59:00.000Z');
    expect(jobD?.status).toBe('expired');
    expect(jobD?.fire_at.toISOString()).toBe('2026-06-15T07:00:00.000Z');

    // Structured log recorded both expired jobs
    const expiryLog = capturedLogs.find(
      (entry) =>
        entry.msg ===
        'reminder jobs expired after profile time zone change (overdue by more than 1 hour)',
    );
    expect(expiryLog).toBeDefined();
    expect(expiryLog?.userId).toBe(alice.id);
    expect(expiryLog?.expiredCount).toBe(2);
    expect((expiryLog?.jobIds as string[]).sort()).toEqual([jobC!.id, jobD!.id].sort());

    // Scheduler tick sends A and B (2 sends) and does NOT send expired C and D
    const summary = await scheduler.tick();
    expect(summary.claimedJobs).toBe(2);
    expect(summary.sentDeliveries).toBe(2);
    expect(pushProvider.sent).toHaveLength(2);

    expect((await queryJobsByTask(taskA.id))[0]?.status).toBe('done');
    expect((await queryJobsByTask(taskB.id))[0]?.status).toBe('done');
    expect((await queryJobsByTask(taskC.id))[0]?.status).toBe('expired');
    expect((await queryJobsByTask(taskD.id))[0]?.status).toBe('expired');

    const deliveries = await sql<{ job_id: string; status: string }[]>`
      SELECT job_id, status FROM notification_deliveries ORDER BY job_id ASC
    `;
    expect(deliveries).toEqual(
      [
        { job_id: jobA!.id, status: 'accepted' },
        { job_id: jobB!.id, status: 'accepted' },
      ].sort((a, b) => a.job_id.localeCompare(b.job_id)),
    );

    // /healthz stays 200 ok (expired jobs do not cause spurious 503 overdue_jobs)
    const healthRes = await app.request('/healthz');
    expect(healthRes.status).toBe(200);
  });

  it('serializes concurrent PATCH /me deterministically (one 200, one 409 version_conflict)', async () => {
    const conn1Sql = createSql(databaseUrl!, { max: 1 });
    const conn1Db = createDb(conn1Sql);
    const conn2Sql = createSql(databaseUrl!, { max: 1 });
    const conn2Db = createDb(conn2Sql);

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirstLocked!: () => void;
    const firstLocked = new Promise<void>((resolve) => {
      signalFirstLocked = resolve;
    });

    try {
      const p1 = updateUserProfile(
        conn1Db,
        alice.id,
        { version: 1, theme: 'dark' },
        nowInstant(),
        testLogger,
        {
          afterUserLocked: async () => {
            signalFirstLocked();
            await firstGate;
          },
        },
      );

      await firstLocked;

      // Start second concurrent PATCH with the same version=1 while first holds `users FOR UPDATE`.
      const p2 = updateUserProfile(
        conn2Db,
        alice.id,
        { version: 1, theme: 'light' },
        nowInstant(),
        testLogger,
      );

      // Wait deterministically until PostgreSQL reports p2 is blocked on a row lock.
      let blocked = false;
      for (let i = 0; i < 100; i += 1) {
        const waiters = await sql<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database()
            AND cardinality(pg_blocking_pids(pid)) > 0
        `;
        if (waiters.length > 0) {
          blocked = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(blocked).toBe(true);

      releaseFirst();
      const [r1, r2] = await Promise.allSettled([p1, p2]);

      expect(r1.status).toBe('fulfilled');
      if (r1.status === 'fulfilled') {
        expect(r1.value.theme).toBe('dark');
        expect(r1.value.version).toBe(2);
      }

      expect(r2.status).toBe('rejected');
      if (r2.status === 'rejected') {
        expect(r2.reason).toBeInstanceOf(ApiError);
        const err = r2.reason as ApiError;
        expect(err.status).toBe(409);
        expect(err.code).toBe('version_conflict');
        expect(err.details).toEqual({ currentVersion: 2 });
      }
    } finally {
      releaseFirst();
      await Promise.allSettled([conn1Sql.end({ timeout: 5 }), conn2Sql.end({ timeout: 5 })]);
    }
  });

  it('handles concurrent PATCH /me and scheduler claim in both orders with zero duplicate sends and zero lost jobs', async () => {
    await seedPushSubscription(alice.id);

    // --- Race A: PATCH /me locks pending due job first; scheduler ticks concurrently ---
    // At 2026-06-15T07:05:00Z, floating 09:00 Madrid (07:00Z) is due (5 min overdue).
    // Switching to America/New_York moves it to 13:00Z (in the future!).
    currentInstant = Temporal.Instant.from('2026-06-15T07:05:00Z');
    const taskA = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Race A floating',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    const patchSql = createSql(databaseUrl!, { max: 1 });
    const patchDb = createDb(patchSql);
    let signalJobsLocked!: () => void;
    const jobsLocked = new Promise<void>((resolve) => {
      signalJobsLocked = resolve;
    });
    let releasePatch!: () => void;
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });

    try {
      const patchPromise = updateUserProfile(
        patchDb,
        alice.id,
        { version: 1, timeZone: 'America/New_York' },
        nowInstant(),
        testLogger,
        {
          afterJobsLocked: async () => {
            signalJobsLocked();
            await patchGate;
          },
        },
      );

      await jobsLocked;

      // Scheduler ticks while PATCH /me holds `FOR UPDATE OF rj`: SKIP LOCKED skips the job!
      const duringTick = await scheduler.tick();
      expect(duringTick.claimedJobs).toBe(0);
      expect(duringTick.sentDeliveries).toBe(0);
      expect(pushProvider.sent).toHaveLength(0);

      releasePatch();
      const updatedMe = await patchPromise;
      expect(updatedMe.timeZone).toBe('America/New_York');
      expect(updatedMe.version).toBe(2);

      // Immediately after PATCH commits, job is pending at 13:00Z -> still 0 sends at 07:05Z
      const afterTickEarly = await scheduler.tick();
      expect(afterTickEarly.claimedJobs).toBe(0);
      expect(pushProvider.sent).toHaveLength(0);
      expect((await queryJobsByTask(taskA.id))[0]?.fire_at.toISOString()).toBe(
        '2026-06-15T13:00:00.000Z',
      );

      // Advance clock to 13:00Z -> scheduler delivers it EXACTLY ONCE (not lost, not duplicated)
      currentInstant = Temporal.Instant.from('2026-06-15T13:00:00Z');
      const atNewTimeTick = await scheduler.tick();
      expect(atNewTimeTick.claimedJobs).toBe(1);
      expect(atNewTimeTick.sentDeliveries).toBe(1);
      expect(pushProvider.sent).toHaveLength(1);
      expect((await queryJobsByTask(taskA.id))[0]?.status).toBe('done');
    } finally {
      releasePatch();
      await patchSql.end({ timeout: 5 });
    }

    // --- Race B: Scheduler claims job into 'dispatching' first; PATCH /me runs concurrently ---
    pushProvider.sent.length = 0;
    currentInstant = Temporal.Instant.from('2026-06-16T13:05:00Z');
    const taskB = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Race B floating',
        dateKind: 'datetime',
        dueDate: '2026-06-16',
        dueTime: '09:00', // 13:00Z in NY -> due at 13:05Z
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    let signalDispatching!: () => void;
    const dispatchingReached = new Promise<void>((resolve) => {
      signalDispatching = resolve;
    });
    let releaseDelivery!: () => void;
    const deliveryGate = new Promise<void>((resolve) => {
      releaseDelivery = resolve;
    });

    const hookedScheduler = new ReminderScheduler({
      db,
      logger: testLogger,
      providers: new Map<PushPlatform, PushProvider>([['webpush', pushProvider]]),
      enabled: true,
      now: nowInstant,
      testHooks: {
        beforePrepareSecondLock: async () => {
          signalDispatching();
          await deliveryGate;
        },
      },
    });

    try {
      const tickPromise = hookedScheduler.tick();
      await dispatchingReached;

      // Job is now 'dispatching'; PATCH /me switches zone back to Europe/Madrid concurrently.
      const patchRes = await apiRequest(alice, 'PATCH', '/me', {
        version: 2,
        timeZone: 'Europe/Madrid',
      });
      expect(patchRes.status).toBe(200);

      // The 'dispatching' job was NOT modified or expired by PATCH /me!
      const [midJob] = await queryJobsByTask(taskB.id);
      expect(midJob?.status).toBe('dispatching');
      expect(midJob?.fire_at.toISOString()).toBe('2026-06-16T13:00:00.000Z');

      releaseDelivery();
      const tickSummary = await tickPromise;
      expect(tickSummary.claimedJobs).toBe(1);
      expect(tickSummary.sentDeliveries).toBe(1);
      expect(pushProvider.sent).toHaveLength(1);
      expect((await queryJobsByTask(taskB.id))[0]?.status).toBe('done');
    } finally {
      releaseDelivery();
    }
  });

  it('defaultAlldayReminderTime change only affects reminders created afterwards and display-only prefs keep Next 7 Days unchanged', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');

    // Create two all-day tasks BEFORE changing defaultAlldayReminderTime (default is 06:00):
    // - one omitting atTime (snapshots 06:00)
    // - one with explicit atTime 07:30
    const beforeDefault = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Created before default change (omitted atTime)',
        dateKind: 'allday',
        dueDate: '2026-06-15',
        reminders: [{ kind: 'allday', daysBefore: 0 }],
      })
    ).json()) as TaskDto;
    expect(beforeDefault.reminders[0]?.atTime).toBe('06:00:00');

    const beforeExplicit = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Created before default change (explicit atTime)',
        dateKind: 'allday',
        dueDate: '2026-06-15',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '07:30' }],
      })
    ).json()) as TaskDto;

    // Change defaultAlldayReminderTime to 08:45 and display-only prefs
    const patchPrefs = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      defaultAlldayReminderTime: '08:45',
      weekStart: 7,
      dateFormat: 'MM/dd/yyyy',
      timeFormat24h: false,
    });
    expect(patchPrefs.status).toBe(200);

    // Existing reminders keep their stored time and unchanged fire_at (06:00 -> 04:00Z, 07:30 -> 05:30Z)
    expect((await queryJobsByTask(beforeDefault.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T04:00:00.000Z',
    ]);
    expect((await queryJobsByTask(beforeExplicit.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T05:30:00.000Z',
    ]);

    // Newly created all-day reminder omitting atTime uses the new default 08:45 (06:45Z in Madrid)
    const afterDefault = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Created after default change',
        dateKind: 'allday',
        dueDate: '2026-06-15',
        reminders: [{ kind: 'allday', daysBefore: 0 }],
      })
    ).json()) as TaskDto;
    expect(afterDefault.reminders[0]?.atTime).toBe('08:45:00');
    expect((await queryJobsByTask(afterDefault.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T06:45:00.000Z',
    ]);

    // Even after a subsequent timeZone change to America/New_York, the older reminder STILL uses 06:00 (10:00Z),
    // while the newer reminder uses 08:45 (12:45Z)!
    const switchNy = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'America/New_York',
    });
    expect(switchNy.status).toBe(200);
    expect((await queryJobsByTask(beforeDefault.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T10:00:00.000Z',
    ]);
    expect((await queryJobsByTask(beforeExplicit.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T11:30:00.000Z',
    ]);
    expect((await queryJobsByTask(afterDefault.id)).map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T12:45:00.000Z',
    ]);

    // Next 7 Days remains strictly today..today+6 (not week-start aligned)
    const next7Res = await apiRequest(alice, 'GET', '/views/next7');
    expect(next7Res.status).toBe(200);
    const next7 = next7ViewResponseSchema.parse(await next7Res.json());
    expect(next7.days.map((d) => d.date)).toEqual([
      '2026-06-01',
      '2026-06-02',
      '2026-06-03',
      '2026-06-04',
      '2026-06-05',
      '2026-06-06',
      '2026-06-07',
    ]);
  });

  it('isolates two users completely: Alice preference & zone changes never touch Bob profile or jobs', async () => {
    const bobFloating = (await (
      await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: 'Bob floating',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const bobAllday = (await (
      await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: 'Bob allday',
        dateKind: 'allday',
        dueDate: '2026-06-15',
        reminders: [{ kind: 'allday', daysBefore: 0 }],
      })
    ).json()) as TaskDto;

    const bobMeBefore = meResponseSchema.parse(await (await apiRequest(bob, 'GET', '/me')).json());
    const bobFloatingJobsBefore = await queryJobsByTask(bobFloating.id);
    const bobAlldayJobsBefore = await queryJobsByTask(bobAllday.id);

    const alicePatch = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      timeZone: 'America/New_York',
      weekStart: 7,
      dateFormat: 'MM/dd/yyyy',
      timeFormat24h: false,
      defaultAlldayReminderTime: '09:00',
      theme: 'dark',
    });
    expect(alicePatch.status).toBe(200);

    // Bob's profile, version, and all pending jobs are completely untouched
    const bobMeAfter = meResponseSchema.parse(await (await apiRequest(bob, 'GET', '/me')).json());
    expect(bobMeAfter).toEqual(bobMeBefore);
    expect(await queryJobsByTask(bobFloating.id)).toEqual(bobFloatingJobsBefore);
    expect(await queryJobsByTask(bobAllday.id)).toEqual(bobAlldayJobsBefore);
  });

  it('recomputes >= 2,000 pending jobs in bounded set-based batches with exact UTC instants', async () => {
    const FLOATING_COUNT = 1100;
    const ALLDAY_COUNT = 1100;
    const TOTAL_PENDING = FLOATING_COUNT + ALLDAY_COUNT; // 2,200 pending jobs
    const PINNED_COUNT = 10;
    const BOB_COUNT = 10;

    const nowTs = nowDate();
    const taskRows: (typeof tasks.$inferInsert)[] = [];
    const reminderRows: (typeof reminders.$inferInsert)[] = [];
    const jobRows: (typeof reminderJobs.$inferInsert)[] = [];

    // Bulk-seed 1,100 floating datetime + 1,100 all-day tasks for Alice (2026-06-15)
    for (let i = 0; i < FLOATING_COUNT; i += 1) {
      const taskId = uuidv7();
      const remId = uuidv7();
      taskRows.push({
        id: taskId,
        listId: alice.inboxId,
        createdBy: alice.id,
        title: `Bulk floating ${i}`,
        sortKey: `a${String(i).padStart(4, '0')}`,
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00:00',
        timeZone: null,
        dueAt: null,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      reminderRows.push({
        id: remId,
        taskId,
        triggerType: 'time',
        offsetMinutes: 0,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      jobRows.push({
        reminderId: remId,
        taskId,
        userId: alice.id,
        occurrenceDate: '2026-06-15',
        occurrenceTime: '09:00:00',
        fireAt: new Date('2026-06-15T07:00:00.000Z'), // Madrid CEST
        status: 'pending',
        generation: 1,
        snoozedFromJobId: null,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: remId,
          occurrenceDate: '2026-06-15',
          occurrenceTime: '09:00:00',
          generation: 1,
          snoozedFromJobId: null,
        }),
      });
    }

    for (let i = 0; i < ALLDAY_COUNT; i += 1) {
      const taskId = uuidv7();
      const remId = uuidv7();
      taskRows.push({
        id: taskId,
        listId: alice.inboxId,
        createdBy: alice.id,
        title: `Bulk allday ${i}`,
        sortKey: `b${String(i).padStart(4, '0')}`,
        dateKind: 'allday',
        dueDate: '2026-06-15',
        dueTime: null,
        timeZone: null,
        dueAt: null,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      reminderRows.push({
        id: remId,
        taskId,
        triggerType: 'time',
        daysBefore: 0,
        atTime: '06:00:00',
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      jobRows.push({
        reminderId: remId,
        taskId,
        userId: alice.id,
        occurrenceDate: '2026-06-15',
        occurrenceTime: null,
        fireAt: new Date('2026-06-15T04:00:00.000Z'), // Madrid CEST
        status: 'pending',
        generation: 1,
        snoozedFromJobId: null,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: remId,
          occurrenceDate: '2026-06-15',
          occurrenceTime: null,
          generation: 1,
          snoozedFromJobId: null,
        }),
      });
    }

    // 10 pinned tasks for Alice + 10 floating tasks for Bob (must stay untouched)
    for (let i = 0; i < PINNED_COUNT; i += 1) {
      const taskId = uuidv7();
      const remId = uuidv7();
      taskRows.push({
        id: taskId,
        listId: alice.inboxId,
        createdBy: alice.id,
        title: `Bulk pinned ${i}`,
        sortKey: `c${String(i).padStart(4, '0')}`,
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00:00',
        timeZone: 'Asia/Tokyo',
        dueAt: new Date('2026-06-15T00:00:00.000Z'),
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      reminderRows.push({
        id: remId,
        taskId,
        triggerType: 'time',
        offsetMinutes: 0,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      jobRows.push({
        reminderId: remId,
        taskId,
        userId: alice.id,
        occurrenceDate: '2026-06-15',
        occurrenceTime: '09:00:00',
        fireAt: new Date('2026-06-15T00:00:00.000Z'),
        status: 'pending',
        generation: 1,
        snoozedFromJobId: null,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: remId,
          occurrenceDate: '2026-06-15',
          occurrenceTime: '09:00:00',
          generation: 1,
          snoozedFromJobId: null,
        }),
      });
    }

    for (let i = 0; i < BOB_COUNT; i += 1) {
      const taskId = uuidv7();
      const remId = uuidv7();
      taskRows.push({
        id: taskId,
        listId: bob.inboxId,
        createdBy: bob.id,
        title: `Bulk bob ${i}`,
        sortKey: `d${String(i).padStart(4, '0')}`,
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00:00',
        timeZone: null,
        dueAt: null,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      reminderRows.push({
        id: remId,
        taskId,
        triggerType: 'time',
        offsetMinutes: 0,
        createdAt: nowTs,
        updatedAt: nowTs,
        version: 1,
      });
      jobRows.push({
        reminderId: remId,
        taskId,
        userId: bob.id,
        occurrenceDate: '2026-06-15',
        occurrenceTime: '09:00:00',
        fireAt: new Date('2026-06-15T07:00:00.000Z'),
        status: 'pending',
        generation: 1,
        snoozedFromJobId: null,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: remId,
          occurrenceDate: '2026-06-15',
          occurrenceTime: '09:00:00',
          generation: 1,
          snoozedFromJobId: null,
        }),
      });
    }

    // Insert seed rows in chunks
    for (let offset = 0; offset < taskRows.length; offset += 500) {
      await db.insert(tasks).values(taskRows.slice(offset, offset + 500));
    }
    for (let offset = 0; offset < reminderRows.length; offset += 500) {
      await db.insert(reminders).values(reminderRows.slice(offset, offset + 500));
    }
    for (let offset = 0; offset < jobRows.length; offset += 500) {
      await db.insert(reminderJobs).values(jobRows.slice(offset, offset + 500));
    }

    // Verify bounded batch count directly via recomputeFloatingReminderJobsForUser
    const directStats = await db.transaction((tx) =>
      recomputeFloatingReminderJobsForUser(tx, {
        userId: alice.id,
        fromTimeZone: 'Europe/Madrid',
        newTimeZone: 'America/New_York',
        defaultAlldayReminderTime: '06:00:00',
        now: nowInstant(),
        logger: testLogger,
      }),
    );
    expect(directStats).toEqual({
      updatedCount: TOTAL_PENDING,
      expiredCount: 0,
      batches: Math.ceil(TOTAL_PENDING / RECOMPUTE_BATCH_SIZE),
    });
    expect(directStats.batches).toBe(3);

    // Verify exact grouped counts in PostgreSQL after moving to America/New_York
    const nyBuckets = await sql<{ user_id: string; fire_at: Date; cnt: string }[]>`
      SELECT user_id, fire_at, count(*)::text AS cnt
      FROM reminder_jobs
      WHERE status = 'pending'
      GROUP BY user_id, fire_at
      ORDER BY user_id ASC, fire_at ASC
    `;
    const aliceNyCounts = nyBuckets
      .filter((b) => b.user_id === alice.id)
      .map((b) => ({ fireAt: b.fire_at.toISOString(), count: Number(b.cnt) }));
    const bobNyCounts = nyBuckets
      .filter((b) => b.user_id === bob.id)
      .map((b) => ({ fireAt: b.fire_at.toISOString(), count: Number(b.cnt) }));

    expect(aliceNyCounts).toEqual([
      { fireAt: '2026-06-15T00:00:00.000Z', count: PINNED_COUNT },
      { fireAt: '2026-06-15T10:00:00.000Z', count: ALLDAY_COUNT },
      { fireAt: '2026-06-15T13:00:00.000Z', count: FLOATING_COUNT },
    ]);
    expect(bobNyCounts).toEqual([{ fireAt: '2026-06-15T07:00:00.000Z', count: BOB_COUNT }]);

    // Now test the full HTTP PATCH /me round-trip back to Europe/Madrid across all 2,200 jobs
    // (First sync Alice's stored zone to America/New_York via HTTP, then switch back to Europe/Madrid)
    const patchToNy = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      timeZone: 'America/New_York',
    });
    expect(patchToNy.status).toBe(200);

    const patchBackMadrid = await apiRequest(alice, 'PATCH', '/me', {
      version: 2,
      timeZone: 'Europe/Madrid',
    });
    expect(patchBackMadrid.status).toBe(200);

    const madridBuckets = await sql<{ user_id: string; fire_at: Date; cnt: string }[]>`
      SELECT user_id, fire_at, count(*)::text AS cnt
      FROM reminder_jobs
      WHERE status = 'pending'
      GROUP BY user_id, fire_at
      ORDER BY user_id ASC, fire_at ASC
    `;
    const aliceMadridCounts = madridBuckets
      .filter((b) => b.user_id === alice.id)
      .map((b) => ({ fireAt: b.fire_at.toISOString(), count: Number(b.cnt) }));
    expect(aliceMadridCounts).toEqual([
      { fireAt: '2026-06-15T00:00:00.000Z', count: PINNED_COUNT },
      { fireAt: '2026-06-15T04:00:00.000Z', count: ALLDAY_COUNT },
      { fireAt: '2026-06-15T07:00:00.000Z', count: FLOATING_COUNT },
    ]);
  });

  it('POST /tasks/:id/reminders retry with omitted atTime succeeds after default change while explicit mismatch returns 409 id_conflict', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const task = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'All-day task for idempotent reminder retry',
        dateKind: 'allday',
        dueDate: '2026-06-15',
      })
    ).json()) as TaskDto;

    // 1. Create reminder omitting atTime while default is 06:00 -> 201 with snapshotted 06:00:00
    const implicitRemId = uuidv7();
    const createRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      reminder: { id: string; atTime: string | null; daysBefore: number | null };
      taskVersion: number;
    };
    expect(createdBody.reminder.id).toBe(implicitRemId);
    expect(createdBody.reminder.atTime).toBe('06:00:00');
    expect(createdBody.taskVersion).toBe(2);

    // 2. Change user's defaultAlldayReminderTime from 06:00 -> 09:00
    const patchRes = await apiRequest(alice, 'PATCH', '/me', {
      version: 1,
      defaultAlldayReminderTime: '09:00',
    });
    expect(patchRes.status).toBe(200);

    // 3. Retry identical payload (omitted atTime) -> 200 with existing snapshotted reminder
    const retryOmitted = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
    });
    expect(retryOmitted.status).toBe(200);
    expect(await retryOmitted.json()).toEqual(createdBody);

    // 4. Retry with explicit atTime: null -> 200
    const retryNull = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
      atTime: null,
    });
    expect(retryNull.status).toBe(200);
    expect(await retryNull.json()).toEqual(createdBody);

    // 5. Retry with a different explicit atTime (09:00) -> 409 id_conflict
    const retryDiffExplicit = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
      atTime: '09:00',
    });
    expect(retryDiffExplicit.status).toBe(409);
    expect(await retryDiffExplicit.json()).toEqual({ error: 'id_conflict' });

    // 6. Retry with matching explicit atTime (06:00) -> 200
    const retrySameExplicit = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
      atTime: '06:00',
    });
    expect(retrySameExplicit.status).toBe(200);
    expect(await retrySameExplicit.json()).toEqual(createdBody);

    // 7. Retry with different daysBefore (omitted atTime) -> 409 id_conflict
    const retryDiffDays = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 1,
    });
    expect(retryDiffDays.status).toBe(409);
    expect(await retryDiffDays.json()).toEqual({ error: 'id_conflict' });

    // 8. Legacy NULL at_time row: omitted atTime matches -> 200, explicit atTime conflicts -> 409
    await sql`UPDATE reminders SET at_time = NULL WHERE id = ${implicitRemId}`;
    const retryLegacyOmitted = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
    });
    expect(retryLegacyOmitted.status).toBe(200);
    const retryLegacyExplicit = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
      id: implicitRemId,
      kind: 'allday',
      daysBefore: 0,
      atTime: '09:00',
    });
    expect(retryLegacyExplicit.status).toBe(409);
    expect(await retryLegacyExplicit.json()).toEqual({ error: 'id_conflict' });
  });

  it('advanceOrCompleteTaskInTx locks users FOR SHARE before locking tasks (no AB-BA lock inversion with PATCH /me)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const recurring = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Daily recurring task for lock-order verification',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '09:00',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    const conn1Sql = createSql(databaseUrl!, { max: 1 });
    const conn1Db = createDb(conn1Sql);
    const conn2Sql = createSql(databaseUrl!, { max: 1 });
    const conn2Db = createDb(conn2Sql);
    const probeSql = createSql(databaseUrl!, { max: 1 });

    let releasePatch!: () => void;
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    let signalUserLocked!: () => void;
    const userLocked = new Promise<void>((resolve) => {
      signalUserLocked = resolve;
    });

    try {
      const [holderRow] = await conn1Sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const holderPid = holderRow!.pid;

      const patchPromise = updateUserProfile(
        conn1Db,
        alice.id,
        { version: 1, timeZone: 'America/New_York' },
        nowInstant(),
        testLogger,
        {
          afterUserLocked: async () => {
            signalUserLocked();
            await patchGate;
          },
        },
      );

      await userLocked;

      // Start completeTask while PATCH /me holds `users FOR UPDATE`.
      const completePromise = completeTask(
        conn2Db,
        alice.id,
        recurring.id,
        { version: 1 },
        nowInstant(),
      );

      // Deterministically wait until completeTask is blocked on conn1's `users` lock.
      let blockedOnHolder = false;
      for (let i = 0; i < 200; i += 1) {
        const waiters = await sql<{ pid: number }[]>`
          SELECT pid FROM pg_stat_activity
          WHERE datname = current_database()
            AND ${holderPid} = ANY(pg_blocking_pids(pid))
        `;
        if (waiters.length > 0) {
          blockedOnHolder = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(blockedOnHolder).toBe(true);

      // While completeTask is blocked waiting for `users FOR SHARE`, it MUST NOT hold any lock
      // on `tasks` (otherwise a concurrent caller locking `users` -> `tasks` would invert order).
      const probeLockedId = await probeSql.begin(async (probeTx) => {
        const rows = await probeTx<{ id: string }[]>`
          SELECT id FROM tasks WHERE id = ${recurring.id} FOR UPDATE NOWAIT
        `;
        return rows[0]?.id ?? null;
      });
      expect(probeLockedId).toBe(recurring.id);

      releasePatch();
      const [patchResult, completeResult] = await Promise.allSettled([
        patchPromise,
        completePromise,
      ]);

      expect(patchResult.status).toBe('fulfilled');
      expect(completeResult.status).toBe('fulfilled');

      // Recurring task advanced to 2026-06-16 09:00 under the newly committed America/New_York zone (13:00Z).
      const pendingJobs = (await queryJobsByTask(recurring.id)).filter(
        (j) => j.status === 'pending',
      );
      expect(pendingJobs).toHaveLength(1);
      expect(pendingJobs[0]?.occurrence_date).toBe('2026-06-16');
      expect(pendingJobs[0]?.fire_at.toISOString()).toBe('2026-06-16T13:00:00.000Z');
    } finally {
      releasePatch();
      await Promise.allSettled([
        conn1Sql.end({ timeout: 5 }),
        conn2Sql.end({ timeout: 5 }),
        probeSql.end({ timeout: 5 }),
      ]);
    }
  });
});
