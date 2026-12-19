import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  notificationReportResponseSchema,
  type NotificationClickResponse,
  type NotificationReportResponse,
  type PushNotificationPayload,
  type PushPlatform,
  type PushSubscriptionDto,
  type TaskDto,
} from '@brinketask/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { createSession } from '../auth/sessions.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { uuidv7 } from '../db/uuid.js';
import { createLogger } from '../logger.js';
import { ReminderScheduler } from '../scheduler/scheduler.js';
import { instantToDbTimestamp } from '../tasks/clock.js';
import {
  createLoopbackTestOutboundPolicy,
  decryptAes128GcmPayload,
  generateFakeDeviceKeys,
  generateTestVapidConfig,
  startFakePushServer,
  type FakeDeviceKeys,
  type FakePushServer,
} from '../test/fake-push-provider.js';
import type { PushProvider } from './provider.js';
import { WebPushProvider } from './web-push-provider.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  id: string;
  cookie: string;
  inboxId: string;
}

interface SubscribedDevice {
  id: string;
  endpoint: string;
  keys: FakeDeviceKeys;
}

describe.skipIf(!databaseUrl)('notification report and click tracking (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 10 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-notif-report-'));
  const vapid = generateTestVapidConfig('mailto:report-test@example.com');
  const outboundPolicy = createLoopbackTestOutboundPolicy();
  const logger = createLogger('silent');

  let pushServer: FakePushServer;
  let webPushProvider: WebPushProvider;
  let providers: Map<PushPlatform, PushProvider>;
  let scheduler: ReminderScheduler;
  let app: ReturnType<typeof createApp>;
  let currentInstant = Temporal.Instant.from('2026-06-14T12:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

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
      ip: '192.0.2.20',
    });
    const [inbox] = await sql<{ id: string }[]>`
      SELECT id FROM lists WHERE owner_id = ${userId} AND kind = 'inbox' LIMIT 1
    `;
    return { id: userId, cookie: `${SESSION_COOKIE}=${token}`, inboxId: inbox!.id };
  }

  async function apiRequest(
    user: TestUser | null,
    method: string,
    path: string,
    body?: unknown,
    opts?: { origin?: string | null },
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (user) headers.Cookie = user.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      if (opts?.origin !== null) {
        headers.Origin = opts?.origin ?? PUBLIC_URL;
      }
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return app.request(`/api/v1${path}`, init);
  }

  async function subscribeDevice(user: TestUser, label: string): Promise<SubscribedDevice> {
    const keys = generateFakeDeviceKeys();
    const idSlug = uuidv7();
    const endpoint = pushServer.endpointFor(idSlug);
    const res = await apiRequest(user, 'POST', '/push/subscriptions', {
      endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      deviceLabel: label,
    });
    expect(res.status).toBe(201);
    const { subscription } = (await res.json()) as { subscription: PushSubscriptionDto };
    return { id: subscription.id, endpoint, keys };
  }

  function decryptPayloads(device: SubscribedDevice): PushNotificationPayload[] {
    const path = new URL(device.endpoint).pathname;
    return pushServer.requests
      .filter((r) => r.path === path)
      .map(
        (r) => JSON.parse(decryptAes128GcmPayload(r.body, device.keys)) as PushNotificationPayload,
      );
  }

  async function seedBaseReminder(user: TestUser, title = 'Report seed task') {
    const taskId = uuidv7();
    const reminderId = uuidv7();
    await sql`
      INSERT INTO tasks (id, list_id, created_by, title, sort_key, date_kind, due_date, due_time)
      VALUES (${taskId}, ${user.inboxId}, ${user.id}, ${title}, 'a0', 'datetime', '2026-06-10', '09:00:00')
    `;
    await sql`
      INSERT INTO reminders (id, task_id, trigger_type, offset_minutes)
      VALUES (${reminderId}, ${taskId}, 'time', 0)
    `;
    const subId1 = uuidv7();
    const subId2 = uuidv7();
    await sql`
      INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent)
      VALUES
        (${subId1}, ${user.id}, ${`https://push.example/sub/${subId1}`}, 'k1', 'a1', 'UA1'),
        (${subId2}, ${user.id}, ${`https://push.example/sub/${subId2}`}, 'k2', 'a2', 'UA2')
    `;
    return { taskId, reminderId, subId1, subId2 };
  }

  async function insertJob(params: {
    userId: string;
    taskId: string;
    reminderId: string;
    fireAt: string;
    status: 'pending' | 'dispatching' | 'done' | 'cancelled' | 'expired';
  }): Promise<string> {
    const id = uuidv7();
    await sql`
      INSERT INTO reminder_jobs (
        id, reminder_id, task_id, user_id, occurrence_date, occurrence_time,
        fire_at, status, generation, idempotency_key
      )
      VALUES (
        ${id}, ${params.reminderId}, ${params.taskId}, ${params.userId}, '2026-06-10', '09:00:00',
        ${params.fireAt}::timestamptz, ${params.status}, 1, ${`seed:${id}`}
      )
    `;
    return id;
  }

  async function insertDelivery(params: {
    jobId: string;
    subscriptionId: string;
    status: 'pending' | 'sending' | 'accepted' | 'gone' | 'failed';
    attempts?: number;
    firstAttemptAt?: string | null;
    sentAt?: string | null;
    statusCode?: number | null;
    error?: string | null;
    clickedAt?: string | null;
    action?: string | null;
  }): Promise<string> {
    const id = uuidv7();
    await sql`
      INSERT INTO notification_deliveries (
        id, job_id, subscription_id, status, attempts, first_attempt_at, sent_at,
        status_code, error, tag, clicked_at, action
      )
      VALUES (
        ${id}, ${params.jobId}, ${params.subscriptionId}, ${params.status}, ${params.attempts ?? 1},
        ${params.firstAttemptAt ?? null}::timestamptz, ${params.sentAt ?? null}::timestamptz,
        ${params.statusCode ?? null}, ${params.error ?? null}, ${`reminder:${params.jobId}`},
        ${params.clickedAt ?? null}::timestamptz, ${params.action ?? null}
      )
    `;
    return id;
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl!, migrationsFolder, logger);
    pushServer = await startFakePushServer();
    webPushProvider = new WebPushProvider({
      vapid,
      outboundPolicy,
      totalTimeoutMs: 5_000,
    });
    providers = new Map<PushPlatform, PushProvider>([['webpush', webPushProvider]]);
    scheduler = new ReminderScheduler({
      db,
      logger,
      providers,
      enabled: true,
      now: nowInstant,
    });
    app = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: {} as never,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.20',
        now: nowDate,
      },
      push: {
        vapidPublicKey: vapid.publicKey,
        provider: webPushProvider,
        outboundPolicy,
      },
      nowInstant,
    });
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-06-14T12:00:00Z');
    pushServer.reset();
    await sql`TRUNCATE users, oidc_login_states CASCADE`;
    alice = await seedUser('alice-report', 'Europe/Madrid');
    bob = await seedUser('bob-report', 'America/New_York');
  });

  afterAll(async () => {
    await pushServer.close();
    await appSql.end({ timeout: 5 });
    await sql.end({ timeout: 5 });
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('computes exact report counts, percentiles, 60 s SLA, and daily series across every status', async () => {
    const seed = await seedBaseReminder(alice);

    // Day 2026-06-10 (Europe/Madrid = UTC+2):
    // J1: done, accepted in 2,000 ms, body-clicked (clicked_at set, action = null)
    const j1 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-10T07:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j1,
      subscriptionId: seed.subId1,
      status: 'accepted',
      firstAttemptAt: '2026-06-10T07:00:01Z',
      sentAt: '2026-06-10T07:00:02Z', // 2000 ms
      statusCode: 201,
      clickedAt: '2026-06-10T07:00:30Z',
      action: null,
    });

    // J2: done, 2 devices: sub1 accepted in 5,000 ms + actioned 'complete', sub2 gone (410, OS/browser failure)
    const j2 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-10T08:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j2,
      subscriptionId: seed.subId1,
      status: 'accepted',
      firstAttemptAt: '2026-06-10T08:00:04Z',
      sentAt: '2026-06-10T08:00:05Z', // 5000 ms
      statusCode: 201,
      clickedAt: '2026-06-10T08:00:20Z',
      action: 'complete',
    });
    await insertDelivery({
      jobId: j2,
      subscriptionId: seed.subId2,
      status: 'gone',
      statusCode: 410,
      error: 'gone',
    });

    // J3: done, accepted in 10,000 ms + actioned 'snooze_10m'; sub2 closed as 'job_handled' (not a failure!)
    const j3 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-10T09:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j3,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-10T09:00:10Z', // 10000 ms
      statusCode: 201,
      clickedAt: '2026-06-10T09:00:15Z',
      action: 'snooze_10m',
    });
    await insertDelivery({
      jobId: j3,
      subscriptionId: seed.subId2,
      status: 'failed',
      error: 'job_handled',
    });

    // Day 2026-06-11:
    // J4: done, slow accepted in 90,000 ms (>= 60 s -> misses SLA!) + actioned 'snooze_1h'
    const j4 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-11T07:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j4,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-11T07:01:30Z', // 90000 ms
      statusCode: 201,
      clickedAt: '2026-06-11T07:02:00Z',
      action: 'snooze_1h',
    });

    // J5: done, provider 503 failure after 3 retries (counts in failed + SLA denominator)
    const j5 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-11T08:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j5,
      subscriptionId: seed.subId1,
      status: 'failed',
      attempts: 3,
      statusCode: 503,
      error: 'provider_503',
    });

    // J6: expired at claim time (> 1 h late, 0 deliveries -> counts in expired + SLA denominator)
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-11T09:00:00Z',
      status: 'expired',
    });

    // J7: cancelled job with a job_cancelled delivery (counts in cancelled, NOT failed, NOT SLA denominator)
    const j7 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-11T10:00:00Z',
      status: 'cancelled',
    });
    await insertDelivery({
      jobId: j7,
      subscriptionId: seed.subId1,
      status: 'failed',
      attempts: 0,
      error: 'job_cancelled',
    });

    // Day 2026-06-12 (note: 2026-06-11T22:30:00Z is 2026-06-12 00:30+02:00 in Europe/Madrid!):
    // J8: done, accepted in 1,000 ms + actioned 'snooze_tomorrow'
    const j8 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-11T22:30:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: j8,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-11T22:30:01Z', // 1000 ms
      statusCode: 201,
      clickedAt: '2026-06-11T22:31:00Z',
      action: 'snooze_tomorrow',
    });

    // J9: done with 0 active subscriptions (excluded from SLA denominator)
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-12T08:00:00Z',
      status: 'done',
    });

    // Day 2026-06-14:
    // J10: pending in the future (15:00Z > now 12:00Z -> scheduled only, excluded from SLA denominator)
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-14T15:00:00Z',
      status: 'pending',
    });

    // Out-of-range job on 2026-06-09 (must NOT be included in [2026-06-10, 2026-06-14])
    const outOfRange = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-09T12:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: outOfRange,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-09T12:00:01Z',
      statusCode: 201,
    });

    const res = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-10&to=2026-06-14',
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as NotificationReportResponse;
    expect(notificationReportResponseSchema.safeParse(body).success).toBe(true);

    // Accepted latencies (ms): [1000, 2000, 5000, 10000, 90000]
    // percentile_cont(0.5) = 5000; percentile_cont(0.95) = 10000 + 0.8 * 80000 = 74000; max = 90000
    // Eligible SLA items: 5 accepted + 1 failed (J5) + 1 expired (J6) = 7; within 60s = 4 (J1, J2, J3, J8)
    expect(body.range).toEqual({
      from: '2026-06-10',
      to: '2026-06-14',
      timeZone: 'Europe/Madrid',
      days: 5,
    });
    expect(body.counts).toEqual({
      scheduled: 10,
      accepted: 5,
      failed: 1,
      gone: 1,
      expired: 1,
      cancelled: 1,
      clicked: 1,
      actioned: 4,
      actionedByAction: {
        complete: 1,
        snooze_10m: 1,
        snooze_1h: 1,
        snooze_tomorrow: 1,
      },
    });
    expect(body.latency).toEqual({
      sampleCount: 5,
      p50Ms: 5000,
      p95Ms: 74000,
      maxMs: 90000,
      slaThresholdMs: 60_000,
      within60sCount: 4,
      eligibleCount: 7,
      within60sShare: 4 / 7,
      slaMet: false,
    });
    expect(body.daily).toEqual([
      {
        date: '2026-06-10',
        scheduled: 3,
        accepted: 3,
        failed: 0,
        gone: 1,
        expired: 0,
        cancelled: 0,
        clicked: 1,
        actioned: 2,
        within60sCount: 3,
        eligibleCount: 3,
      },
      {
        date: '2026-06-11',
        scheduled: 4,
        accepted: 1,
        failed: 1,
        gone: 0,
        expired: 1,
        cancelled: 1,
        clicked: 0,
        actioned: 1,
        within60sCount: 0,
        eligibleCount: 3,
      },
      {
        date: '2026-06-12',
        scheduled: 2,
        accepted: 1,
        failed: 0,
        gone: 0,
        expired: 0,
        cancelled: 0,
        clicked: 0,
        actioned: 1,
        within60sCount: 1,
        eligibleCount: 1,
      },
      {
        date: '2026-06-13',
        scheduled: 0,
        accepted: 0,
        failed: 0,
        gone: 0,
        expired: 0,
        cancelled: 0,
        clicked: 0,
        actioned: 0,
        within60sCount: 0,
        eligibleCount: 0,
      },
      {
        date: '2026-06-14',
        scheduled: 1,
        accepted: 0,
        failed: 0,
        gone: 0,
        expired: 0,
        cancelled: 0,
        clicked: 0,
        actioned: 0,
        within60sCount: 0,
        eligibleCount: 0,
      },
    ]);
  });

  it('enforces the strict < 60 s SLA and excludes OS/browser gone failures from the SLA denominator', async () => {
    const seed = await seedBaseReminder(alice);

    // 2 accepted strictly < 60 s (59,999 ms boundary included!) + 1 gone (410) + 1 cancelled -> 100% PASS
    const jFast = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-14T08:00:00.000Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: jFast,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-14T08:00:59.999Z', // 59,999 ms < 60,000 ms
      statusCode: 201,
    });
    await insertDelivery({
      jobId: jFast,
      subscriptionId: seed.subId2,
      status: 'gone',
      statusCode: 410,
      error: 'gone',
    });

    const jCancelled = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-14T09:00:00.000Z',
      status: 'cancelled',
    });
    await insertDelivery({
      jobId: jCancelled,
      subscriptionId: seed.subId1,
      status: 'failed',
      error: 'job_cancelled',
    });

    const passRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-14&to=2026-06-14',
    );
    expect(passRes.status).toBe(200);
    const passBody = (await passRes.json()) as NotificationReportResponse;
    expect(passBody.counts.gone).toBe(1);
    expect(passBody.counts.cancelled).toBe(1);
    expect(passBody.latency).toEqual({
      sampleCount: 1,
      p50Ms: 59999,
      p95Ms: 59999,
      maxMs: 59999,
      slaThresholdMs: 60_000,
      within60sCount: 1,
      eligibleCount: 1,
      within60sShare: 1,
      slaMet: true,
    });

    // Add a delivery accepted at exactly 60,000 ms -> strictly NOT < 60 s -> SLA drops to 0.5 (FAIL)
    const jExact60 = await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-14T10:00:00.000Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: jExact60,
      subscriptionId: seed.subId1,
      status: 'accepted',
      sentAt: '2026-06-14T10:01:00.000Z', // exactly 60,000 ms
      statusCode: 201,
    });

    const boundaryRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-14&to=2026-06-14',
    );
    const boundaryBody = (await boundaryRes.json()) as NotificationReportResponse;
    expect(boundaryBody.latency.within60sCount).toBe(1);
    expect(boundaryBody.latency.eligibleCount).toBe(2);
    expect(boundaryBody.latency.within60sShare).toBe(0.5);
    expect(boundaryBody.latency.slaMet).toBe(false);

    // Add an overdue (> 60 s) unclaimed pending job -> also reduces SLA denominator share
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-06-14T11:50:00.000Z', // 10 min before now (12:00Z)
      status: 'pending',
    });
    const overduePendingRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-14&to=2026-06-14',
    );
    const overduePendingBody = (await overduePendingRes.json()) as NotificationReportResponse;
    expect(overduePendingBody.latency.within60sCount).toBe(1);
    expect(overduePendingBody.latency.eligibleCount).toBe(3);
    expect(overduePendingBody.latency.slaMet).toBe(false);
  });

  it('handles profile-zone civil days across a DST spring-forward boundary', async () => {
    const seed = await seedBaseReminder(alice);
    // Europe/Madrid springs forward on 2026-03-29 (day is 23h: 2026-03-28T23:00Z..2026-03-29T22:00Z).
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-03-28T23:30:00Z', // 2026-03-29 00:30+01:00
      status: 'done',
    });
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-03-29T21:30:00Z', // 2026-03-29 23:30+02:00
      status: 'done',
    });
    await insertJob({
      userId: alice.id,
      taskId: seed.taskId,
      reminderId: seed.reminderId,
      fireAt: '2026-03-29T22:05:00Z', // 2026-03-30 00:05+02:00
      status: 'done',
    });

    const res = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-03-28&to=2026-03-30',
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as NotificationReportResponse;
    expect(body.daily.map((d) => ({ date: d.date, scheduled: d.scheduled }))).toEqual([
      { date: '2026-03-28', scheduled: 0 },
      { date: '2026-03-29', scheduled: 2 },
      { date: '2026-03-30', scheduled: 1 },
    ]);
  });

  it('records body clicks idempotently via POST /notification-clicks without consuming action tokens, and reports clicked vs actioned cleanly', async () => {
    const devA = await subscribeDevice(alice, 'click-dev-a');
    const devB = await subscribeDevice(alice, 'click-dev-b');

    currentInstant = Temporal.Instant.from('2026-06-14T06:30:00Z');
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Click vs action test',
      dateKind: 'datetime',
      dueDate: '2026-06-14',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-14T07:00:04Z');
    const tick = await scheduler.tick();
    expect(tick.sentDeliveries).toBe(2);

    const tokenA = decryptPayloads(devA)[0]!.token!;
    const tokenB = decryptPayloads(devB)[0]!.token!;

    // Foreign Origin is rejected with 403.
    const foreignOriginRes = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: tokenA },
      { origin: 'https://evil.example' },
    );
    expect(foreignOriginRes.status).toBe(403);
    expect(await foreignOriginRes.json()).toEqual({ error: 'invalid_origin' });

    // Cross-user session cookie (Bob) is rejected with 401.
    const bobClickRes = await apiRequest(bob, 'POST', '/notification-clicks', { token: tokenA });
    expect(bobClickRes.status).toBe(401);
    expect(await bobClickRes.json()).toEqual({ error: 'invalid_token' });

    // Unknown field is rejected with 400.
    const extraFieldRes = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: tokenA, extra: 1 },
      { origin: null },
    );
    expect(extraFieldRes.status).toBe(400);
    expect(await extraFieldRes.json()).toEqual({ error: 'unknown_field' });

    // Cookie-free, Origin-less SW body click on Device A succeeds and does NOT consume tokens.
    currentInstant = Temporal.Instant.from('2026-06-14T07:01:00Z');
    const click1Res = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: tokenA },
      { origin: null },
    );
    expect(click1Res.status).toBe(200);
    expect((await click1Res.json()) as NotificationClickResponse).toEqual({ status: 'recorded' });

    // Repeat click on Device A is idempotent (even after 24 h token expiry!) and preserves first clicked_at.
    currentInstant = Temporal.Instant.from('2026-06-16T07:01:00Z');
    const clickReplayRes = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: tokenA },
      { origin: null },
    );
    expect(clickReplayRes.status).toBe(200);
    expect((await clickReplayRes.json()) as NotificationClickResponse).toEqual({
      status: 'already_recorded',
    });

    // Expired unclicked token (Device B at +48 h) returns 401 token_expired.
    const expiredClickRes = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: tokenB },
      { origin: null },
    );
    expect(expiredClickRes.status).toBe(401);
    expect(await expiredClickRes.json()).toEqual({ error: 'token_expired' });

    // Back within 24 h: Device B's sibling action token is STILL unused and works for 'complete'!
    currentInstant = Temporal.Instant.from('2026-06-14T07:02:00Z');
    const [delABeforeAction] = await sql<{ clicked_at: Date | null; action: string | null }[]>`
      SELECT clicked_at, action FROM notification_deliveries WHERE subscription_id = ${devA.id}
    `;
    expect(delABeforeAction?.clicked_at?.toISOString()).toBe('2026-06-14T07:01:00.000Z');
    expect(delABeforeAction?.action).toBeNull();

    const actionBRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenB, action: 'complete' },
      { origin: null },
    );
    expect(actionBRes.status).toBe(200);
    expect(await actionBRes.json()).toEqual({
      status: 'handled',
      action: 'complete',
      taskId: task.id,
    });

    // Report shows 1 scheduled job, 2 accepted deliveries (< 60 s -> 100% SLA), 1 clicked (devA), 1 actioned (devB complete).
    const reportRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-14&to=2026-06-14',
    );
    expect(reportRes.status).toBe(200);
    const report = (await reportRes.json()) as NotificationReportResponse;
    expect(report.counts).toEqual({
      scheduled: 1,
      accepted: 2,
      failed: 0,
      gone: 0,
      expired: 0,
      cancelled: 0,
      clicked: 1,
      actioned: 1,
      actionedByAction: {
        complete: 1,
        snooze_10m: 0,
        snooze_1h: 0,
        snooze_tomorrow: 0,
      },
    });
    expect(report.latency).toEqual({
      sampleCount: 2,
      p50Ms: 4000,
      p95Ms: 4000,
      maxMs: 4000,
      slaThresholdMs: 60_000,
      within60sCount: 2,
      eligibleCount: 2,
      within60sShare: 1,
      slaMet: true,
    });
  });

  it('enforces two-user isolation on GET /api/v1/notifications/report', async () => {
    const aliceSeed = await seedBaseReminder(alice, 'Alice private task');
    const bobSeed = await seedBaseReminder(bob, 'Bob private task');

    const aliceJob = await insertJob({
      userId: alice.id,
      taskId: aliceSeed.taskId,
      reminderId: aliceSeed.reminderId,
      fireAt: '2026-06-14T09:00:00Z',
      status: 'done',
    });
    await insertDelivery({
      jobId: aliceJob,
      subscriptionId: aliceSeed.subId1,
      status: 'accepted',
      sentAt: '2026-06-14T09:00:03Z',
      statusCode: 201,
      clickedAt: '2026-06-14T09:00:10Z',
      action: 'complete',
    });

    const bobJob = await insertJob({
      userId: bob.id,
      taskId: bobSeed.taskId,
      reminderId: bobSeed.reminderId,
      fireAt: '2026-06-14T09:00:00Z',
      status: 'expired',
    });
    expect(bobJob).toBeTruthy();

    const bobRes = await apiRequest(
      bob,
      'GET',
      '/notifications/report?from=2026-06-14&to=2026-06-14',
    );
    expect(bobRes.status).toBe(200);
    const bobReport = (await bobRes.json()) as NotificationReportResponse;
    expect(bobReport.range.timeZone).toBe('America/New_York');
    expect(bobReport.counts).toEqual({
      scheduled: 1,
      accepted: 0,
      failed: 0,
      gone: 0,
      expired: 1,
      cancelled: 0,
      clicked: 0,
      actioned: 0,
      actionedByAction: {
        complete: 0,
        snooze_10m: 0,
        snooze_1h: 0,
        snooze_tomorrow: 0,
      },
    });
    expect(bobReport.latency).toEqual({
      sampleCount: 0,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      slaThresholdMs: 60_000,
      within60sCount: 0,
      eligibleCount: 1,
      within60sShare: 0,
      slaMet: false,
    });
  });

  it('validates authentication, default/max date ranges, and query parameters', async () => {
    // Unauthenticated -> 401
    const unauthRes = await apiRequest(null, 'GET', '/notifications/report');
    expect(unauthRes.status).toBe(401);
    expect(await unauthRes.json()).toEqual({ error: 'unauthenticated' });

    // Default -> last 14 civil days inclusive ending today (2026-06-01..2026-06-14)
    const defaultRes = await apiRequest(alice, 'GET', '/notifications/report');
    expect(defaultRes.status).toBe(200);
    const defaultBody = (await defaultRes.json()) as NotificationReportResponse;
    expect(defaultBody.range).toEqual({
      from: '2026-06-01',
      to: '2026-06-14',
      timeZone: 'Europe/Madrid',
      days: 14,
    });
    expect(defaultBody.daily).toHaveLength(14);
    expect(defaultBody.latency.within60sShare).toBeNull();
    expect(defaultBody.latency.slaMet).toBeNull();

    // Only `from` -> [from, today]
    const fromOnlyRes = await apiRequest(alice, 'GET', '/notifications/report?from=2026-06-10');
    expect(fromOnlyRes.status).toBe(200);
    expect(((await fromOnlyRes.json()) as NotificationReportResponse).range).toEqual({
      from: '2026-06-10',
      to: '2026-06-14',
      timeZone: 'Europe/Madrid',
      days: 5,
    });

    // Only `to` -> 14 days ending at `to`
    const toOnlyRes = await apiRequest(alice, 'GET', '/notifications/report?to=2026-06-10');
    expect(toOnlyRes.status).toBe(200);
    expect(((await toOnlyRes.json()) as NotificationReportResponse).range).toEqual({
      from: '2026-05-28',
      to: '2026-06-10',
      timeZone: 'Europe/Madrid',
      days: 14,
    });

    // Exactly 90 civil days inclusive -> 200
    const max90Res = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-03-01&to=2026-05-29',
    );
    expect(max90Res.status).toBe(200);
    expect(((await max90Res.json()) as NotificationReportResponse).range.days).toBe(90);

    // 91 civil days inclusive -> 400 date_range_too_large
    const over90Res = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-03-01&to=2026-05-30',
    );
    expect(over90Res.status).toBe(400);
    expect(await over90Res.json()).toEqual({ error: 'date_range_too_large' });

    // Inverted range (from > to) -> 400 invalid_date_range
    const invertedRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-15&to=2026-06-14',
    );
    expect(invertedRes.status).toBe(400);
    expect(await invertedRes.json()).toEqual({ error: 'invalid_date_range' });

    // Invalid calendar date -> 400 invalid_date
    const badDateRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-02-30&to=2026-03-01',
    );
    expect(badDateRes.status).toBe(400);
    expect(await badDateRes.json()).toEqual({ error: 'invalid_date' });

    // Unknown query parameter -> 400 unknown_field
    const extraParamRes = await apiRequest(
      alice,
      'GET',
      '/notifications/report?from=2026-06-01&extra=1',
    );
    expect(extraParamRes.status).toBe(400);
    expect(await extraParamRes.json()).toEqual({ error: 'unknown_field' });

    // Works even when push/VAPID is unconfigured
    const appWithoutPush = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: {} as never,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.20',
        now: nowDate,
      },
      push: undefined,
      nowInstant,
    });
    const unconfiguredRes = await appWithoutPush.request('/api/v1/notifications/report', {
      headers: { Cookie: alice.cookie },
    });
    expect(unconfiguredRes.status).toBe(200);
  });
});
