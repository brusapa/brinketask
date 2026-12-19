import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  NotificationActionResponse,
  PushConfigResponse,
  PushNotificationPayload,
  PushPlatform,
  PushSubscriptionDto,
  PushSubscriptionsResponse,
  PushTestResponse,
  SnoozeReminderResponse,
  TaskDto,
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
import { createLogger } from '../logger.js';
import type { PushProvider } from '../push/provider.js';
import { WebPushProvider } from '../push/web-push-provider.js';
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
import { createSchedulerHealthProbe } from './health.js';
import { ReminderScheduler } from './scheduler.js';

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

describe.skipIf(!databaseUrl)('scheduler, Web Push, action tokens & snooze (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 10 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-sched-push-'));
  const vapid = generateTestVapidConfig('mailto:scheduler-test@example.com');
  const outboundPolicy = createLoopbackTestOutboundPolicy();

  let pushServer: FakePushServer;
  let webPushProvider: WebPushProvider;
  let providers: Map<PushPlatform, PushProvider>;
  let currentInstant = Temporal.Instant.from('2026-06-01T06:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

  const capturedLogs: string[] = [];
  const testLogger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        capturedLogs.push(line);
      },
    },
  );
  const silentLogger = createLogger('silent');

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
      ip: '192.0.2.20',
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

  function apiRequest(
    user: TestUser | null,
    method: string,
    path: string,
    body?: unknown,
    options?: { origin?: string | null; targetApp?: ReturnType<typeof createApp> },
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (user) headers.cookie = user.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      if (options?.origin !== null) {
        headers.origin = options?.origin ?? PUBLIC_URL;
      }
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return Promise.resolve((options?.targetApp ?? app).request(`/api/v1${path}`, init));
  }

  async function subscribeDevice(
    user: TestUser,
    deviceName: string,
    label?: string,
  ): Promise<SubscribedDevice> {
    const keys = generateFakeDeviceKeys();
    const endpoint = pushServer.endpointFor(deviceName);
    const res = await apiRequest(user, 'POST', '/push/subscriptions', {
      endpoint,
      keys: { p256dh: keys.p256dh, auth: keys.auth },
      ...(label ? { deviceLabel: label } : {}),
    });
    expect([200, 201]).toContain(res.status);
    const json = (await res.json()) as { subscription: PushSubscriptionDto };
    return { id: json.subscription.id, endpoint, keys };
  }

  function decryptCapturedPayloads(device: SubscribedDevice): PushNotificationPayload[] {
    const path = new URL(device.endpoint).pathname;
    return pushServer.requests
      .filter((r) => r.path === path)
      .map(
        (r) => JSON.parse(decryptAes128GcmPayload(r.body, device.keys)) as PushNotificationPayload,
      );
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl ?? '', migrationsFolder, silentLogger);
    pushServer = await startFakePushServer();
    webPushProvider = new WebPushProvider({
      vapid,
      outboundPolicy,
      connectTimeoutMs: 2_000,
      totalTimeoutMs: 2_000,
    });
    providers = new Map<PushPlatform, PushProvider>([['webpush', webPushProvider]]);
  });

  beforeEach(async () => {
    await sql`TRUNCATE users CASCADE`;
    currentInstant = Temporal.Instant.from('2026-06-01T06:00:00Z');
    capturedLogs.length = 0;
    pushServer.reset();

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

    alice = await seedUser('alice', 'Europe/Madrid');
    bob = await seedUser('bob', 'Europe/Madrid');
  });

  afterAll(async () => {
    await pushServer.close();
    rmSync(staticDir, { recursive: true, force: true });
    await Promise.all([appSql.end({ timeout: 5 }), sql.end({ timeout: 5 })]);
  });

  it('weekly task with 2 reminders: fires exactly 2 jobs -> 2 deliveries per subscription with stable tags and valid encrypted payloads', async () => {
    const devA = await subscribeDevice(alice, 'alice-laptop', 'Laptop');
    const devB = await subscribeDevice(alice, 'alice-phone', 'Phone');

    // Create a weekly recurring task on 2026-06-01 at 10:00 Europe/Madrid (08:00Z)
    // with 2 reminders: 60 min before (07:00Z) and at time (08:00Z).
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Weekly standup prep',
      description: 'Private internal notes that must never enter push payload',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '10:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      repeatFrom: 'due',
      reminders: [
        { kind: 'offset', offsetMinutes: 60 },
        { kind: 'offset', offsetMinutes: 0 },
      ],
    });
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as TaskDto;

    // At 06:00Z nothing is due yet.
    const tick0 = await scheduler.tick();
    expect(tick0.claimedJobs).toBe(0);
    expect(pushServer.requests).toHaveLength(0);

    // Advance to 07:00Z: reminder 1 fires -> exactly 1 job, 2 deliveries (1 per device).
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const tick1 = await scheduler.tick();
    expect(tick1.claimedJobs).toBe(1);
    expect(tick1.sentDeliveries).toBe(2);
    expect(pushServer.requests).toHaveLength(2);

    // Advance to 08:00Z: reminder 2 fires -> exactly 2 jobs total, 4 deliveries total (2 per device).
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const tick2 = await scheduler.tick();
    expect(tick2.claimedJobs).toBe(1);
    expect(tick2.sentDeliveries).toBe(2);
    expect(pushServer.requests).toHaveLength(4);

    // Another tick with nothing due sends 0 more.
    const tick3 = await scheduler.tick();
    expect(tick3.claimedJobs).toBe(0);
    expect(tick3.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(4);

    const jobs = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM reminder_jobs WHERE task_id = ${task.id} ORDER BY fire_at ASC
    `;
    expect(jobs).toHaveLength(2);
    expect(jobs.map((j) => j.status)).toEqual(['done', 'done']);

    const deliveries = await sql<
      { job_id: string; subscription_id: string; status: string; tag: string; attempts: number }[]
    >`
      SELECT job_id, subscription_id, status, tag, attempts
      FROM notification_deliveries
      ORDER BY job_id ASC, subscription_id ASC
    `;
    expect(deliveries).toHaveLength(4);
    expect(deliveries.every((d) => d.status === 'accepted' && d.attempts === 1)).toBe(true);

    // Decrypt payloads received by Device A and Device B and verify contents & stable tags.
    const payloadsA = decryptCapturedPayloads(devA);
    const payloadsB = decryptCapturedPayloads(devB);
    expect(payloadsA).toHaveLength(2);
    expect(payloadsB).toHaveLength(2);

    for (let i = 0; i < 2; i += 1) {
      const pA = payloadsA[i]!;
      const pB = payloadsB[i]!;
      expect(pA.tag).toBe(`reminder:${jobs[i]!.id}`);
      expect(pB.tag).toBe(pA.tag);
      expect(pA.title).toBe('Weekly standup prep');
      expect(pA.taskId).toBe(task.id);
      expect(pA.url).toBe(`/tasks/${task.id}`);
      expect(pA.actions.map((a) => a.action)).toEqual([
        'complete',
        'snooze_10m',
        'snooze_1h',
        'snooze_tomorrow',
      ]);
      expect(pA.compactActions).toEqual(['complete', 'snooze_10m']);
      // Each device gets its own unique sibling token.
      expect(pA.token).toBeTruthy();
      expect(pB.token).toBeTruthy();
      expect(pA.token).not.toBe(pB.token);
      // No task description or user email leaked into push payload.
      expect(JSON.stringify(pA)).not.toContain('Private internal notes');
      expect(JSON.stringify(pA)).not.toContain('alice@example.com');
    }

    // Security check: no VAPID private key, action token, p256dh, auth, or full endpoint URL in logs.
    const allLogs = capturedLogs.join('\n');
    expect(allLogs).not.toContain(vapid.privateKey);
    expect(allLogs).not.toContain(devA.endpoint);
    expect(allLogs).not.toContain(devB.endpoint);
    expect(allLogs).not.toContain(devA.keys.p256dh);
    expect(allLogs).not.toContain(devA.keys.auth);
    for (const p of [...payloadsA, ...payloadsB]) {
      expect(allLogs).not.toContain(p.token!);
    }
  });

  it('snooze +10 min from notification -> exactly 1 new pending job that fires once; concurrent snoozes -> 1 effect + 1 already_handled', async () => {
    const devA = await subscribeDevice(alice, 'snooze-a');
    const devB = await subscribeDevice(alice, 'snooze-b');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Take medicine',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await createRes.json()) as TaskDto;
    expect(task.version).toBe(1);

    // Fire the reminder at 07:00Z (09:00 Europe/Madrid).
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();
    expect(pushServer.requests).toHaveLength(2);

    const tokenA = decryptCapturedPayloads(devA)[0]!.token!;
    const tokenB = decryptCapturedPayloads(devB)[0]!.token!;

    // Two devices snooze concurrently at 07:02Z (NO cookie, NO Origin header!).
    currentInstant = Temporal.Instant.from('2026-06-01T07:02:00Z');
    const [resA, resB] = await Promise.all([
      apiRequest(
        null,
        'POST',
        '/notification-actions',
        { token: tokenA, action: 'snooze_10m' },
        { origin: null },
      ),
      apiRequest(
        null,
        'POST',
        '/notification-actions',
        { token: tokenB, action: 'snooze_10m' },
        { origin: null },
      ),
    ]);
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    const bodyA = (await resA.json()) as NotificationActionResponse;
    const bodyB = (await resB.json()) as NotificationActionResponse;
    expect([bodyA.status, bodyB.status].sort()).toEqual(['already_handled', 'handled']);

    // Exactly ONE new pending snooze job at 07:12Z, and tasks.version stays 1!
    const [taskAfter] = await sql<
      { version: number }[]
    >`SELECT version FROM tasks WHERE id = ${task.id}`;
    expect(taskAfter?.version).toBe(1);

    const snoozedJobs = await sql<
      { id: string; fire_at: Date; status: string; snoozed_from_job_id: string | null }[]
    >`
      SELECT id, fire_at, status, snoozed_from_job_id
      FROM reminder_jobs
      WHERE task_id = ${task.id} AND snoozed_from_job_id IS NOT NULL
    `;
    expect(snoozedJobs).toHaveLength(1);
    expect(snoozedJobs[0]!.status).toBe('pending');
    expect(snoozedJobs[0]!.fire_at.toISOString()).toBe('2026-06-01T07:12:00.000Z');

    // Before 07:12Z, snoozed job does not fire.
    currentInstant = Temporal.Instant.from('2026-06-01T07:11:59Z');
    await scheduler.tick();
    expect(pushServer.requests).toHaveLength(2);

    // At 07:12Z, snoozed job fires exactly once (to both devices -> +2 push requests, total 4).
    currentInstant = Temporal.Instant.from('2026-06-01T07:12:00Z');
    const tickSnooze = await scheduler.tick();
    expect(tickSnooze.claimedJobs).toBe(1);
    expect(tickSnooze.sentDeliveries).toBe(2);
    expect(pushServer.requests).toHaveLength(4);

    // Next tick sends 0 more.
    await scheduler.tick();
    expect(pushServer.requests).toHaveLength(4);
  });

  it('snooze Tomorrow across a DST spring-forward change and for an all-day reminder; app snooze rejects stale_occurrence', async () => {
    const dev = await subscribeDevice(alice, 'dst-device');

    // 1. Datetime task on 2026-03-28 02:30 Europe/Madrid (01:30Z).
    // Tomorrow is 2026-03-29 (EU DST spring-forward: 02:00 -> 03:00), so 02:30 shifts forward to 03:30+02:00 = 01:30Z!
    // Also test a 09:00 reminder: 2026-03-28 09:00+01:00 (08:00Z) -> Tomorrow 2026-03-29 09:00+02:00 = 07:00Z!
    currentInstant = Temporal.Instant.from('2026-03-28T07:00:00Z');
    const timedRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'DST morning task',
      dateKind: 'datetime',
      dueDate: '2026-03-28',
      dueTime: '09:00',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const timedTask = (await timedRes.json()) as TaskDto;

    // Fire at 08:00Z (09:00 CET).
    currentInstant = Temporal.Instant.from('2026-03-28T08:00:00Z');
    await scheduler.tick();
    const timedToken = decryptCapturedPayloads(dev)[0]!.token!;

    // Snooze Tomorrow at 08:05Z -> 2026-03-29 09:00 CEST (UTC+2) = 2026-03-29T07:00:00Z.
    currentInstant = Temporal.Instant.from('2026-03-28T08:05:00Z');
    const snoozeDstRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: timedToken, action: 'snooze_tomorrow' },
      { origin: null },
    );
    expect(snoozeDstRes.status).toBe(200);
    const snoozeDstBody = (await snoozeDstRes.json()) as NotificationActionResponse;
    expect(snoozeDstBody).toEqual({
      status: 'handled',
      action: 'snooze_tomorrow',
      taskId: timedTask.id,
      snoozedUntil: '2026-03-29T07:00:00Z',
    });

    // 2. All-day task with reminder at 08:00; snooze Tomorrow uses user's default all-day time (06:00).
    const allDayRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Renew passport',
      dateKind: 'allday',
      dueDate: '2026-03-28',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:00' }],
    });
    const allDayTask = (await allDayRes.json()) as TaskDto;
    const allDayReminderId = allDayTask.reminders[0]!.id;

    // App snooze Tomorrow on 2026-03-28T08:05Z -> 2026-03-29 06:00 CEST (UTC+2) = 2026-03-29T04:00:00Z.
    const appSnoozeRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${allDayTask.id}/reminders/${allDayReminderId}/snooze`,
      { preset: 'tomorrow' },
    );
    expect(appSnoozeRes.status).toBe(200);
    const appSnoozeBody = (await appSnoozeRes.json()) as SnoozeReminderResponse;
    expect(appSnoozeBody.status).toBe('snoozed');
    expect(appSnoozeBody.fireAt).toBe('2026-03-29T04:00:00Z');

    // Two concurrent app snoozes on a fired (done) job -> 1 snoozed, 1 already_handled, exactly 1 new pending job.
    const appConcurrentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Concurrent app snooze',
      dateKind: 'datetime',
      dueDate: '2026-03-28',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const appConcTask = (await appConcurrentRes.json()) as TaskDto;
    const appConcRemId = appConcTask.reminders[0]!.id;
    // Fire it at 08:05Z (within 1h of 08:00Z).
    await scheduler.tick();
    const [firedConcJob] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${appConcTask.id} AND snoozed_from_job_id IS NULL
    `;
    const [c1, c2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${appConcTask.id}/reminders/${appConcRemId}/snooze`, {
        preset: '1h',
        jobId: firedConcJob!.id,
      }),
      apiRequest(alice, 'POST', `/tasks/${appConcTask.id}/reminders/${appConcRemId}/snooze`, {
        preset: '1h',
        jobId: firedConcJob!.id,
      }),
    ]);
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    const b1 = (await c1.json()) as SnoozeReminderResponse;
    const b2 = (await c2.json()) as SnoozeReminderResponse;
    expect([b1.status, b2.status].sort()).toEqual(['already_handled', 'snoozed']);
    const concChildren = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE snoozed_from_job_id = ${firedConcJob!.id}
    `;
    expect(concChildren).toHaveLength(1);

    // Advance timedTask by completing it, then try to app-snooze the old fired job -> 409 stale_occurrence.
    const [oldTimedJob] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${timedTask.id} AND snoozed_from_job_id IS NULL
    `;
    const completeRes = await apiRequest(alice, 'POST', `/tasks/${timedTask.id}/complete`, {
      version: timedTask.version,
    });
    expect(completeRes.status).toBe(200);

    const staleSnoozeRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${timedTask.id}/reminders/${timedTask.reminders[0]!.id}/snooze`,
      { preset: '10m', jobId: oldTimedJob!.id },
    );
    expect(staleSnoozeRes.status).toBe(409);
    expect(await staleSnoozeRes.json()).toEqual({ error: 'stale_occurrence' });
  });

  it('complete from notification advances recurring task (0 old pending, 2 next pending), invalidates siblings, rejects stale/expired/replay/open-subtasks properly', async () => {
    const devA = await subscribeDevice(alice, 'complete-a');
    const devB = await subscribeDevice(alice, 'complete-b');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Water plants',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '10:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      repeatFrom: 'due',
      reminders: [
        { kind: 'offset', offsetMinutes: 60 },
        { kind: 'offset', offsetMinutes: 0 },
      ],
    });
    const task = (await createRes.json()) as TaskDto;

    // Fire reminder 1 at 07:00Z (reminder 2 is still pending at 08:00Z).
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();
    expect(pushServer.requests).toHaveLength(2);

    const tokenA = decryptCapturedPayloads(devA)[0]!.token!;
    const tokenB = decryptCapturedPayloads(devB)[0]!.token!;

    // Unsupported action -> 400 (does not consume tokenA).
    const badActionRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenA, action: 'delete_everything' },
      { origin: null },
    );
    expect(badActionRes.status).toBe(400);
    expect(await badActionRes.json()).toEqual({ error: 'unsupported_action' });

    // Unknown/malformed token -> 401.
    const unknownRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: 'not-a-valid-token', action: 'complete' },
      { origin: null },
    );
    expect(unknownRes.status).toBe(401);

    // Complete from Device A (cookie-free, matching Origin).
    const completeRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenA, action: 'complete' },
      { origin: PUBLIC_URL },
    );
    expect(completeRes.status).toBe(200);
    expect(await completeRes.json()).toEqual({
      status: 'handled',
      action: 'complete',
      taskId: task.id,
    });

    // Previous occurrence (2026-06-01) has 0 pending jobs; next occurrence (2026-06-08) has exactly 2 pending jobs.
    const oldPending = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs
      WHERE task_id = ${task.id} AND occurrence_date = '2026-06-01' AND status = 'pending'
    `;
    expect(oldPending).toHaveLength(0);

    const nextPending = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs
      WHERE task_id = ${task.id} AND occurrence_date = '2026-06-08' AND status = 'pending'
    `;
    expect(nextPending).toHaveLength(2);

    // Delivery action telemetry recorded independently on Device A's delivery (clicked_at stays null).
    const [actionedDelivery] = await sql<
      { action: string | null; actioned_at: Date | null; clicked_at: Date | null }[]
    >`
      SELECT action, actioned_at, clicked_at FROM notification_deliveries
      WHERE subscription_id = ${devA.id}
    `;
    expect(actionedDelivery?.action).toBe('complete');
    expect(actionedDelivery?.actioned_at).not.toBeNull();
    expect(actionedDelivery?.clicked_at).toBeNull();

    // Sibling token of Device B -> 200 already_handled with no effects.
    const siblingRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenB, action: 'snooze_10m' },
      { origin: null },
    );
    expect(siblingRes.status).toBe(200);
    expect(await siblingRes.json()).toEqual({ status: 'already_handled' });

    // Replay tokenA even AFTER 24 h expiry -> still 200 already_handled with no effects!
    currentInstant = Temporal.Instant.from('2026-06-03T07:00:00Z');
    const replayAfterExpiry = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenA, action: 'complete' },
      { origin: null },
    );
    expect(replayAfterExpiry.status).toBe(200);
    expect(await replayAfterExpiry.json()).toEqual({ status: 'already_handled' });

    // Test stale token (task edited after notification sent -> no effect, status: 'stale')
    // and expired unused token (-> 401).
    currentInstant = Temporal.Instant.from('2026-06-08T07:00:00Z');
    await scheduler.tick();
    const staleToken = decryptCapturedPayloads(devA)[1]!.token!;
    const staleSiblingToken = decryptCapturedPayloads(devB)[1]!.token!;

    // Edit task title (bumps tasks.version).
    const currentTaskRes = await apiRequest(alice, 'GET', `/tasks/${task.id}`);
    const currentTask = (await currentTaskRes.json()) as TaskDto;
    const patchRes = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: currentTask.version,
      title: 'Water indoor plants',
    });
    expect(patchRes.status).toBe(200);

    const staleRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: staleToken, action: 'complete' },
      { origin: null },
    );
    expect(staleRes.status).toBe(200);
    expect(await staleRes.json()).toEqual({ status: 'stale' });
    // Task did NOT advance to 2026-06-15.
    const [afterStale] = await sql<{ due_date: string }[]>`
      SELECT due_date::text AS due_date FROM tasks WHERE id = ${task.id}
    `;
    expect(afterStale?.due_date).toBe('2026-06-08');

    // Stale action invalidates sibling tokens and leaves delivery.action / actioned_at NULL.
    const [staleDelivery] = await sql<
      { action: string | null; actioned_at: Date | null; clicked_at: Date | null }[]
    >`
      SELECT d.action, d.actioned_at, d.clicked_at
      FROM notification_deliveries d
      JOIN reminder_jobs j ON j.id = d.job_id
      WHERE d.subscription_id = ${devA.id}
        AND j.occurrence_date = '2026-06-08'
      ORDER BY j.fire_at ASC
      LIMIT 1
    `;
    expect(staleDelivery).toEqual({ action: null, actioned_at: null, clicked_at: null });

    const staleSiblingRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: staleSiblingToken, action: 'complete' },
      { origin: null },
    );
    expect(staleSiblingRes.status).toBe(200);
    expect(await staleSiblingRes.json()).toEqual({ status: 'already_handled' });

    // Non-schedule edit does NOT prevent reminder 2 (08:00Z) from firing (liveness by status, not generation!).
    currentInstant = Temporal.Instant.from('2026-06-08T08:00:00Z');
    await scheduler.tick();
    const freshPayload = decryptCapturedPayloads(devA)[2]!;
    expect(freshPayload.title).toBe('Water indoor plants');

    // Advance clock > 24 h: unused freshPayload.token expires -> 401!
    currentInstant = Temporal.Instant.from('2026-06-09T08:00:01Z');
    const expiredUnusedRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: freshPayload.token, action: 'complete' },
      { origin: null },
    );
    expect(expiredUnusedRes.status).toBe(401);

    // Non-recurring parent with open subtasks -> needs_app without consuming effects or token.
    currentInstant = Temporal.Instant.from('2026-06-10T06:00:00Z');
    const parentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Prepare trip',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const parent = (await parentRes.json()) as TaskDto;
    await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Pack charger',
    });

    currentInstant = Temporal.Instant.from('2026-06-10T07:00:00Z');
    await scheduler.tick();
    const parentToken = decryptCapturedPayloads(devA)[3]!.token!;

    const needsAppRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: parentToken, action: 'complete' },
      { origin: null },
    );
    expect(needsAppRes.status).toBe(200);
    expect(await needsAppRes.json()).toEqual({
      status: 'needs_app',
      taskId: parent.id,
      url: `/tasks/${parent.id}`,
    });
    // Parent is still open AND token was NOT consumed (can still snooze with the same token!).
    const [parentRow] = await sql<
      { status: string }[]
    >`SELECT status FROM tasks WHERE id = ${parent.id}`;
    expect(parentRow?.status).toBe('open');
    const snoozeAfterNeedsApp = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: parentToken, action: 'snooze_10m' },
      { origin: null },
    );
    expect(snoozeAfterNeedsApp.status).toBe(200);
    expect(((await snoozeAfterNeedsApp.json()) as NotificationActionResponse).status).toBe(
      'handled',
    );
  });

  it('restart safety: mid-way crash recovers expired sending delivery without duplicating accepted delivery; >1h overdue expires; cancelled during dispatch is not sent', async () => {
    const devA = await subscribeDevice(alice, 'restart-a');
    const devB = await subscribeDevice(alice, 'restart-b');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Restart test task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await createRes.json()) as TaskDto;
    const [job] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task.id}`;

    // Simulate a crash mid-way: job is 'dispatching' with expired claim; Device A delivery is
    // already 'accepted'; Device B delivery is stuck in 'sending' with expired claim_expires_at.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${job!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag)
      VALUES ('01950000-0000-7000-8000-000000000101', ${job!.id}, ${devA.id}, 'accepted', 1, '2026-06-01T07:00:05Z', 201, ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, claim_expires_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000102', ${job!.id}, ${devB.id}, 'sending', 1, '2026-06-01T07:02:00Z', ${`reminder:${job!.id}`})
    `;

    await scheduler.stop();

    // Advance past 2-minute claim expiry and start a brand-new scheduler instance.
    currentInstant = Temporal.Instant.from('2026-06-01T07:02:01Z');
    const recoveredScheduler = new ReminderScheduler({
      db,
      logger: testLogger,
      providers,
      enabled: true,
      now: nowInstant,
    });
    await recoveredScheduler.tick();

    // Device A (accepted) received 0 sends; Device B (expired sending) received exactly 1 send!
    expect(decryptCapturedPayloads(devA)).toHaveLength(0);
    expect(decryptCapturedPayloads(devB)).toHaveLength(1);
    expect(pushServer.requests).toHaveLength(1);

    const [jobAfter] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE id = ${job!.id}`;
    expect(jobAfter?.status).toBe('done');
    const [delB] = await sql<{ status: string; attempts: number }[]>`
      SELECT status, attempts FROM notification_deliveries WHERE subscription_id = ${devB.id}
    `;
    expect(delB).toEqual({ status: 'accepted', attempts: 2 });

    // Overdue by > 1 hour at claim time -> becomes 'expired' with 0 sends.
    pushServer.reset();
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const lateTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Too late',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '11:00', // 09:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const lateTask = (await lateTaskRes.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-01T10:00:01Z'); // 1h + 1s overdue
    const expTick = await recoveredScheduler.tick();
    expect(expTick.expiredJobs).toBe(1);
    expect(pushServer.requests).toHaveLength(0);
    const [lateJob] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE task_id = ${lateTask.id}`;
    expect(lateJob?.status).toBe('expired');

    // Job cancelled during dispatch (task completed while job is 'dispatching') is NOT sent.
    pushServer.reset();
    currentInstant = Temporal.Instant.from('2026-06-02T06:00:00Z');
    const cancelTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Cancelled mid-dispatch',
      dateKind: 'datetime',
      dueDate: '2026-06-02',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const cancelTask = (await cancelTaskRes.json()) as TaskDto;
    const [cancelJob] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${cancelTask.id}`;

    // Put job into dispatching with a pending delivery, then complete the task before the send runs.
    currentInstant = Temporal.Instant.from('2026-06-02T07:00:00Z');
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-02T07:00:00Z', claim_expires_at = '2026-06-02T07:02:00Z'
      WHERE id = ${cancelJob!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000201', ${cancelJob!.id}, ${devA.id}, 'pending', 0, '2026-06-02T07:00:00Z', ${`reminder:${cancelJob!.id}`})
    `;
    const compRes = await apiRequest(alice, 'POST', `/tasks/${cancelTask.id}/complete`, {
      version: cancelTask.version,
    });
    expect(compRes.status).toBe(200);

    const [cancelledJobRow] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE id = ${cancelJob!.id}`;
    expect(cancelledJobRow?.status).toBe('cancelled');

    await recoveredScheduler.tick();
    expect(pushServer.requests).toHaveLength(0);
  });

  it('retry/backoff (503->201 = attempts 2; permanent 500 = failed after 3), 404/410 revokes without delete, and zero subscriptions marks job done', async () => {
    // 1. User without subscriptions -> job marked done.
    const noSubTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'No device yet',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const noSubTask = (await noSubTaskRes.json()) as TaskDto;
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();
    expect(pushServer.requests).toHaveLength(0);
    const [noSubJob] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE task_id = ${noSubTask.id}`;
    expect(noSubJob?.status).toBe('done');

    // 2. 503 then 201 -> one accepted delivery with attempts = 2.
    const devRetry = await subscribeDevice(alice, 'retry-dev');
    let retryCalls = 0;
    pushServer.setHandler((_req, res) => {
      retryCalls += 1;
      res.writeHead(retryCalls === 1 ? 503 : 201);
      res.end();
    });

    const retryTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Transient 503',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '10:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const retryTask = (await retryTaskRes.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    await scheduler.tick();
    expect(retryCalls).toBe(1);
    const [afterAttempt1] = await sql<{ status: string; attempts: number; status_code: number }[]>`
      SELECT d.status, d.attempts, d.status_code
      FROM notification_deliveries d JOIN reminder_jobs j ON j.id = d.job_id
      WHERE j.task_id = ${retryTask.id}
    `;
    expect(afterAttempt1).toEqual({ status: 'pending', attempts: 1, status_code: 503 });

    // Before 30 s backoff elapses, tick does not retry.
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:29Z');
    await scheduler.tick();
    expect(retryCalls).toBe(1);

    // At +30 s, attempt 2 succeeds with 201.
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:30Z');
    await scheduler.tick();
    expect(retryCalls).toBe(2);
    const [afterAttempt2] = await sql<
      { status: string; attempts: number; status_code: number; sent_at: Date | null }[]
    >`
      SELECT d.status, d.attempts, d.status_code, d.sent_at
      FROM notification_deliveries d JOIN reminder_jobs j ON j.id = d.job_id
      WHERE j.task_id = ${retryTask.id}
    `;
    expect(afterAttempt2?.status).toBe('accepted');
    expect(afterAttempt2?.attempts).toBe(2);
    expect(afterAttempt2?.status_code).toBe(201);
    expect(afterAttempt2?.sent_at).not.toBeNull();
    const [subAfterSuccess] = await sql<{ failure_count: number; last_success_at: Date | null }[]>`
      SELECT failure_count, last_success_at FROM push_subscriptions WHERE id = ${devRetry.id}
    `;
    expect(subAfterSuccess?.failure_count).toBe(0);
    expect(subAfterSuccess?.last_success_at).not.toBeNull();

    // 3. Permanent 500 -> failed after 3 attempts.
    pushServer.setHandler((_req, res) => {
      res.writeHead(500);
      res.end();
    });
    const permTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Permanent 500',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '11:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const permTask = (await permTaskRes.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-01T09:00:00Z');
    await scheduler.tick(); // attempt 1 (backoff +30 s)
    currentInstant = Temporal.Instant.from('2026-06-01T09:00:30Z');
    await scheduler.tick(); // attempt 2 (backoff +120 s)
    currentInstant = Temporal.Instant.from('2026-06-01T09:02:30Z');
    await scheduler.tick(); // attempt 3 -> failed

    const [permDelivery] = await sql<{ status: string; attempts: number; status_code: number }[]>`
      SELECT d.status, d.attempts, d.status_code
      FROM notification_deliveries d JOIN reminder_jobs j ON j.id = d.job_id
      WHERE j.task_id = ${permTask.id}
    `;
    expect(permDelivery).toEqual({ status: 'failed', attempts: 3, status_code: 500 });
    const [permJob] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE task_id = ${permTask.id}`;
    expect(permJob?.status).toBe('done');

    // 4. 404 and 410 -> delivery 'gone', subscription revoked (NEVER deleted), later jobs skip it.
    for (const goneStatus of [404, 410] as const) {
      const devGone = await subscribeDevice(bob, `gone-${goneStatus}`);
      pushServer.reset();
      pushServer.setHandler((_req, res) => {
        res.writeHead(goneStatus);
        res.end();
      });

      const goneTaskRes = await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: `Gone ${goneStatus}`,
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      });
      const goneTask = (await goneTaskRes.json()) as TaskDto;

      currentInstant = Temporal.Instant.from('2026-06-02T07:00:00Z');
      await scheduler.tick();
      expect(pushServer.requests).toHaveLength(1);

      const [subRow] = await sql<{ id: string; revoked_at: Date | null }[]>`
        SELECT id, revoked_at FROM push_subscriptions WHERE id = ${devGone.id}
      `;
      expect(subRow?.id).toBe(devGone.id);
      expect(subRow?.revoked_at).not.toBeNull();

      // Next job for bob skips the revoked subscription (0 push requests).
      const laterTaskRes = await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: `After ${goneStatus}`,
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '10:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      });
      const laterTask = (await laterTaskRes.json()) as TaskDto;
      currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
      await scheduler.tick();
      expect(pushServer.requests).toHaveLength(1); // unchanged!
      const [laterJob] = await sql<
        { status: string }[]
      >`SELECT status FROM reminder_jobs WHERE task_id = ${laterTask.id}`;
      expect(laterJob?.status).toBe('done');
      expect(goneTask.id).toBeTruthy();
    }
  });

  it('push subscription API, re-assignment across users, test notification, unconfigured 503, and cross-user isolation', async () => {
    // 1. GET /push/config when configured.
    const cfgRes = await apiRequest(alice, 'GET', '/push/config');
    expect(cfgRes.status).toBe(200);
    expect((await cfgRes.json()) as PushConfigResponse).toEqual({
      configured: true,
      publicKey: vapid.publicKey,
    });

    // 2. Idempotent subscribe + list + test + cross-user 404.
    const keys1 = generateFakeDeviceKeys();
    const sharedEndpoint = pushServer.endpointFor('shared-browser');
    const sub1 = await apiRequest(alice, 'POST', '/push/subscriptions', {
      endpoint: sharedEndpoint,
      keys: { p256dh: keys1.p256dh, auth: keys1.auth },
      deviceLabel: 'Work Firefox',
    });
    expect(sub1.status).toBe(201);
    const sub1Id = ((await sub1.json()) as { subscription: PushSubscriptionDto }).subscription.id;

    // Idempotent re-subscribe by Alice returns 200 with same id.
    const sub1Again = await apiRequest(alice, 'POST', '/push/subscriptions', {
      endpoint: sharedEndpoint,
      keys: { p256dh: keys1.p256dh, auth: keys1.auth },
      deviceLabel: 'Work Firefox Updated',
    });
    expect(sub1Again.status).toBe(200);
    expect(
      ((await sub1Again.json()) as { subscription: PushSubscriptionDto }).subscription.id,
    ).toBe(sub1Id);

    // Bob cannot see or delete Alice's subscription (404), nor snooze Alice's task (404).
    const bobList = await apiRequest(bob, 'GET', '/push/subscriptions');
    expect(((await bobList.json()) as PushSubscriptionsResponse).subscriptions).toHaveLength(0);
    expect((await apiRequest(bob, 'DELETE', `/push/subscriptions/${sub1Id}`)).status).toBe(404);

    const aliceTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Alice secret task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const aliceTask = (await aliceTaskRes.json()) as TaskDto;
    expect(
      (
        await apiRequest(
          bob,
          'POST',
          `/tasks/${aliceTask.id}/reminders/${aliceTask.reminders[0]!.id}/snooze`,
          { preset: '10m' },
        )
      ).status,
    ).toBe(404);

    // Fire Alice's task so Alice gets an action token, then verify Bob (authenticated as Bob)
    // cannot use Alice's token (401).
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();
    const aliceToken = decryptCapturedPayloads({
      id: sub1Id,
      endpoint: sharedEndpoint,
      keys: keys1,
    })[0]!.token!;
    const bobStealToken = await apiRequest(bob, 'POST', '/notification-actions', {
      token: aliceToken,
      action: 'complete',
    });
    expect(bobStealToken.status).toBe(401);

    // 3. POST /push/test delivers through the same pipeline without creating a reminder_job.
    pushServer.reset();
    const jobCountBefore = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM reminder_jobs`;
    const testPushRes = await apiRequest(alice, 'POST', '/push/test');
    expect(testPushRes.status).toBe(200);
    const testPushBody = (await testPushRes.json()) as PushTestResponse;
    expect(testPushBody.attempted).toBe(1);
    expect(testPushBody.accepted).toBe(1);
    expect(pushServer.requests).toHaveLength(1);
    const jobCountAfter = await sql<
      { count: number }[]
    >`SELECT count(*)::int AS count FROM reminder_jobs`;
    expect(jobCountAfter[0]!.count).toBe(jobCountBefore[0]!.count);

    // 4. Fresh authenticated subscribe by Bob on the same endpoint revokes Alice's row (preserving FK history)
    // and creates a fresh active row for Bob.
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:00Z');
    const keys2 = generateFakeDeviceKeys();
    const bobReassign = await apiRequest(bob, 'POST', '/push/subscriptions', {
      endpoint: sharedEndpoint,
      keys: { p256dh: keys2.p256dh, auth: keys2.auth },
      deviceLabel: 'Bob Browser',
    });
    expect(bobReassign.status).toBe(201);
    const bobSubId = ((await bobReassign.json()) as { subscription: PushSubscriptionDto })
      .subscription.id;
    expect(bobSubId).not.toBe(sub1Id);

    const aliceHistoricalRows = await sql<{ id: string; revoked_at: Date | null }[]>`
      SELECT id, revoked_at
      FROM push_subscriptions
      WHERE user_id = ${alice.id} AND endpoint = ${sharedEndpoint}
    `;
    expect(aliceHistoricalRows).toHaveLength(1);
    expect(aliceHistoricalRows[0]!.id).toBe(sub1Id);
    expect(aliceHistoricalRows[0]!.revoked_at?.toISOString()).toBe('2026-06-01T07:05:00.000Z');

    // Bob revokes his own subscription -> 200; second delete -> 404.
    expect((await apiRequest(bob, 'DELETE', `/push/subscriptions/${bobSubId}`)).status).toBe(200);
    expect((await apiRequest(bob, 'DELETE', `/push/subscriptions/${bobSubId}`)).status).toBe(404);

    // 5. Unconfigured VAPID app: /push/config reports configured:false, push endpoints return 503 push_not_configured,
    // and unconfigured scheduler claims 0 jobs.
    const unconfiguredScheduler = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers: new Map(),
      enabled: true,
      now: nowInstant,
    });
    const unconfiguredApp = createApp({
      logger: silentLogger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: createSchedulerHealthProbe({
        db,
        scheduler: unconfiguredScheduler,
        now: nowInstant,
      }),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: undefined,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.20',
        now: nowDate,
      },
      push: undefined,
      nowInstant,
    });

    const uncfg = await apiRequest(alice, 'GET', '/push/config', undefined, {
      targetApp: unconfiguredApp,
    });
    expect(uncfg.status).toBe(200);
    expect(await uncfg.json()).toEqual({ configured: false, publicKey: null });

    for (const [method, path, body] of [
      ['GET', '/push/subscriptions', undefined],
      [
        'POST',
        '/push/subscriptions',
        { endpoint: sharedEndpoint, keys: { p256dh: keys1.p256dh, auth: keys1.auth } },
      ],
      ['DELETE', `/push/subscriptions/${sub1Id}`, undefined],
      ['POST', '/push/test', undefined],
    ] as const) {
      const r = await apiRequest(alice, method, path, body, { targetApp: unconfiguredApp });
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'push_not_configured' });
    }

    const uncfgHealth = await unconfiguredApp.request('/healthz');
    expect(uncfgHealth.status).toBe(200);
    expect(await uncfgHealth.json()).toEqual({
      status: 'ok',
      checks: {
        database: { status: 'ok' },
        scheduler: { status: 'unconfigured', reason: 'push_not_configured' },
      },
    });
    expect((await unconfiguredScheduler.tick()).claimedJobs).toBe(0);
  });

  it('healthz reports ok/disabled/stalled/overdue_jobs and scheduler loop purges expired & >7d used tokens', async () => {
    // 1. Fresh tick -> /healthz 200 ok.
    await scheduler.tick();
    const okRes = await app.request('/healthz');
    expect(okRes.status).toBe(200);

    // 2. Clock advances > 60 s without a tick -> /healthz 503 scheduler_stalled (/livez stays 200).
    currentInstant = currentInstant.add({ seconds: 61 });
    expect((await app.request('/livez')).status).toBe(200);
    const stalledRes = await app.request('/healthz');
    expect(stalledRes.status).toBe(503);
    expect((await stalledRes.json()) as { checks: { scheduler: { error: string } } }).toMatchObject(
      {
        status: 'error',
        checks: { scheduler: { status: 'error', error: 'scheduler_stalled' } },
      },
    );

    // 3. Create an unclaimed pending job > 120 s overdue -> tick not yet run for it, refresh lastTickAt then check 503 overdue_jobs.
    await scheduler.tick();
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Overdue job',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '08:00', // 06:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const overdueTask = (await taskRes.json()) as TaskDto;
    // Set fire_at to > 120 s before currentInstant while lastTickAt is currentInstant.
    const staleFireAt = instantToDbTimestamp(currentInstant.subtract({ seconds: 125 }));
    await sql`UPDATE reminder_jobs SET fire_at = ${staleFireAt} WHERE task_id = ${overdueTask.id}`;

    const overdueRes = await app.request('/healthz');
    expect(overdueRes.status).toBe(503);
    expect(await overdueRes.json()).toMatchObject({
      status: 'error',
      checks: { scheduler: { status: 'error', error: 'overdue_jobs' } },
    });

    // 4. Disabled scheduler reports disabled and stays 200 even with overdue pending job.
    const disabledScheduler = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: false,
      now: nowInstant,
    });
    const disabledApp = createApp({
      logger: silentLogger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: createSchedulerHealthProbe({
        db,
        scheduler: disabledScheduler,
        now: nowInstant,
      }),
    });
    const disabledRes = await disabledApp.request('/healthz');
    expect(disabledRes.status).toBe(200);
    expect(await disabledRes.json()).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok' }, scheduler: { status: 'disabled' } },
    });

    // 5. Periodic action-token purge deletes expired unused tokens and >7d used tokens,
    // while keeping used tokens <= 7d old (even after 24h expiry) and unexpired unused tokens.
    const dev = await subscribeDevice(alice, 'purge-dev');
    const dev2 = await subscribeDevice(alice, 'purge-dev-2');
    const [job] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${overdueTask.id}`;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, tag)
      VALUES
        ('01950000-0000-7000-8000-000000000301', ${job!.id}, ${dev.id}, 'accepted', 1, 'tag-purge'),
        ('01950000-0000-7000-8000-000000000302', ${job!.id}, ${dev2.id}, 'accepted', 1, 'tag-purge')
    `;
    const nowTs = nowDate();
    const expiredUnusedAt = instantToDbTimestamp(currentInstant.subtract({ seconds: 10 }));
    const futureExpiryAt = instantToDbTimestamp(currentInstant.add({ hours: 12 }));
    const used3DaysAgo = instantToDbTimestamp(currentInstant.subtract({ hours: 3 * 24 }));
    const used8DaysAgo = instantToDbTimestamp(currentInstant.subtract({ hours: 8 * 24 }));

    await sql`
      INSERT INTO notification_action_tokens (token_hash, user_id, job_id, delivery_id, generation, allowed_actions, expires_at, used_at)
      VALUES
        ('tok-expired-unused', ${alice.id}, ${job!.id}, '01950000-0000-7000-8000-000000000301', 1, ARRAY['complete'], ${expiredUnusedAt}, NULL),
        ('tok-valid-unused', ${alice.id}, ${job!.id}, '01950000-0000-7000-8000-000000000302', 1, ARRAY['complete'], ${futureExpiryAt}, NULL),
        ('tok-used-recent', ${alice.id}, ${job!.id}, '01950000-0000-7000-8000-000000000301', 1, ARRAY['complete'], ${expiredUnusedAt}, ${used3DaysAgo}),
        ('tok-used-old', ${alice.id}, ${job!.id}, '01950000-0000-7000-8000-000000000302', 1, ARRAY['complete'], ${expiredUnusedAt}, ${used8DaysAgo})
    `;
    expect(nowTs).toBeInstanceOf(Date);

    // Advance 16 minutes so the 15-minute purge cadence fires on the next tick.
    currentInstant = currentInstant.add({ minutes: 16 });
    const purgeTick = await scheduler.tick();
    expect(purgeTick.purgedTokens).toBe(2);

    const remaining = await sql<{ token_hash: string }[]>`
      SELECT token_hash FROM notification_action_tokens ORDER BY token_hash ASC
    `;
    expect(remaining.map((r) => r.token_hash)).toEqual(['tok-used-recent', 'tok-valid-unused']);
  });

  it('fences delivery outcome updates: stale worker returning retryable after lease reclaim does not overwrite accepted delivery', async () => {
    const dev = await subscribeDevice(alice, 'fence-dev');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Fencing test task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await createRes.json()) as TaskDto;

    let releaseWorkerA!: () => void;
    const workerAGate = new Promise<void>((resolve) => {
      releaseWorkerA = resolve;
    });
    let workerAEntered!: () => void;
    const workerAStarted = new Promise<void>((resolve) => {
      workerAEntered = resolve;
    });

    let providerSendCount = 0;

    const providerA: PushProvider = {
      platform: 'webpush',
      send: async () => {
        providerSendCount += 1;
        workerAEntered();
        await workerAGate;
        return { outcome: 'retryable', statusCode: 503, error: 'http_503' };
      },
    };
    const providerB: PushProvider = {
      platform: 'webpush',
      send: (subscription, payload, options) => {
        providerSendCount += 1;
        return webPushProvider.send(subscription, payload, options);
      },
    };

    const workerA = new ReminderScheduler({
      db,
      logger: testLogger,
      providers: new Map<PushPlatform, PushProvider>([['webpush', providerA]]),
      enabled: true,
      now: nowInstant,
    });
    const workerB = new ReminderScheduler({
      db,
      logger: testLogger,
      providers: new Map<PushPlatform, PushProvider>([['webpush', providerB]]),
      enabled: true,
      now: nowInstant,
    });

    // 1. Worker A claims the job & delivery (attempts=1, status='sending') and pauses mid-send.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const tickAPromise = workerA.tick();
    await workerAStarted;
    expect(providerSendCount).toBe(1);

    // 2. Advance past the 2-minute lease; Worker B reclaims (attempts=2) and records 'accepted'.
    currentInstant = Temporal.Instant.from('2026-06-01T07:02:01Z');
    const tickB = await workerB.tick();
    expect(tickB.sentDeliveries).toBe(1);
    expect(providerSendCount).toBe(2);

    // 3. Worker A resumes with a stale retryable 503 outcome.
    releaseWorkerA();
    await tickAPromise;

    // Assert exact send count, accepted delivery preserved, subscription untouched by stale failure, job done.
    expect(providerSendCount).toBe(2);
    expect(decryptCapturedPayloads(dev)).toHaveLength(1);

    const [deliveryRow] = await sql<
      { status: string; attempts: number; status_code: number | null; next_retry_at: Date | null }[]
    >`
      SELECT d.status, d.attempts, d.status_code, d.next_retry_at
      FROM notification_deliveries d JOIN reminder_jobs j ON j.id = d.job_id
      WHERE j.task_id = ${task.id}
    `;
    expect(deliveryRow).toEqual({
      status: 'accepted',
      attempts: 2,
      status_code: 201,
      next_retry_at: null,
    });

    const [subRow] = await sql<{ failure_count: number; last_success_at: Date | null }[]>`
      SELECT failure_count, last_success_at FROM push_subscriptions WHERE id = ${dev.id}
    `;
    expect(subRow?.failure_count).toBe(0);
    expect(subRow?.last_success_at).not.toBeNull();

    const [jobRow] = await sql<
      { status: string }[]
    >`SELECT status FROM reminder_jobs WHERE task_id = ${task.id}`;
    expect(jobRow?.status).toBe('done');

    // A subsequent tick sends nothing more.
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:00Z');
    const followUp = await workerB.tick();
    expect(followUp.sentDeliveries).toBe(0);
    expect(providerSendCount).toBe(2);
  });

  it('overdue recovery (>1h) expires unfinished deliveries on dispatching jobs without sending and preserves terminal history', async () => {
    const devA = await subscribeDevice(alice, 'overdue-a');
    const devB = await subscribeDevice(alice, 'overdue-b');
    const devC = await subscribeDevice(alice, 'overdue-c');

    // Case 1: Restart with an overdue dispatching job (>1h past fire_at) that already has delivery rows
    // (one accepted, one pending, one expired sending).
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Overdue restart recovery',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;
    const [job] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task.id}`;

    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${job!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag)
      VALUES ('01950000-0000-7000-8000-000000000401', ${job!.id}, ${devA.id}, 'accepted', 1, '2026-06-01T07:00:05Z', 201, ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000402', ${job!.id}, ${devB.id}, 'pending', 0, '2026-06-01T07:00:00Z', ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, claim_expires_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000403', ${job!.id}, ${devC.id}, 'sending', 1, '2026-06-01T07:02:00Z', ${`reminder:${job!.id}`})
    `;

    capturedLogs.length = 0;
    currentInstant = Temporal.Instant.from('2026-06-01T08:05:00Z'); // 1h 5m past fire_at
    const tick1 = await scheduler.tick();
    // Mixed delivery set with an already-accepted device finalizes the job as 'done' (DATA-MODEL rule),
    // while expiring the remaining unfinished deliveries without sending.
    expect(tick1.expiredJobs).toBe(0);
    expect(tick1.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);

    const [jobAfter1] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job!.id}
    `;
    expect(jobAfter1).toEqual({ status: 'done', claim_expires_at: null });

    const deliveriesAfter1 = await sql<
      {
        subscription_id: string;
        status: string;
        error: string | null;
        next_retry_at: Date | null;
        claim_expires_at: Date | null;
      }[]
    >`
      SELECT subscription_id, status, error, next_retry_at, claim_expires_at
      FROM notification_deliveries
      WHERE job_id = ${job!.id}
      ORDER BY id ASC
    `;
    expect(deliveriesAfter1).toEqual([
      {
        subscription_id: devA.id,
        status: 'accepted',
        error: null,
        next_retry_at: null,
        claim_expires_at: null,
      },
      {
        subscription_id: devB.id,
        status: 'failed',
        error: 'expired',
        next_retry_at: null,
        claim_expires_at: null,
      },
      {
        subscription_id: devC.id,
        status: 'failed',
        error: 'expired',
        next_retry_at: null,
        claim_expires_at: null,
      },
    ]);

    const logsText = capturedLogs.join('\n');
    expect(logsText).toContain(job!.id);
    expect(logsText).toContain('expired');
    expect(logsText).not.toContain(vapid.privateKey);
    expect(logsText).not.toContain(devB.endpoint);

    // Case 1b: Overdue dispatching recovery with ZERO accepted deliveries (gone + pending) -> job finishes as 'expired'.
    const taskRes1b = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Overdue restart recovery without accepted',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task1b = (await taskRes1b.json()) as TaskDto;
    const [job1b] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task1b.id}`;
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${job1b!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, status_code, error, tag)
      VALUES ('01950000-0000-7000-8000-000000000411', ${job1b!.id}, ${devA.id}, 'gone', 1, 410, 'gone', ${`reminder:${job1b!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000412', ${job1b!.id}, ${devB.id}, 'pending', 1, '2026-06-01T07:01:00Z', ${`reminder:${job1b!.id}`})
    `;

    const tick1b = await scheduler.tick();
    expect(tick1b.expiredJobs).toBe(1);
    expect(tick1b.sentDeliveries).toBe(0);
    const [job1bAfter] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job1b!.id}
    `;
    expect(job1bAfter).toEqual({ status: 'expired', claim_expires_at: null });

    // Case 2: Retrying delivery whose job lease has NOT expired yet, but fire_at is > 1h in the past at send time.
    const taskRes2 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Overdue retry cutoff',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task2 = (await taskRes2.json()) as TaskDto;
    const [job2] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task2.id}`;

    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:59:00Z', claim_expires_at = '2026-06-01T08:10:00Z'
      WHERE id = ${job2!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000404', ${job2!.id}, ${devB.id}, 'pending', 1, '2026-06-01T08:01:00Z', ${`reminder:${job2!.id}`})
    `;

    currentInstant = Temporal.Instant.from('2026-06-01T08:01:00Z'); // 1h 1m past fire_at, job lease still active
    const tick2 = await scheduler.tick();
    expect(tick2.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);

    const [del2] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries WHERE job_id = ${job2!.id}
    `;
    expect(del2).toEqual({ status: 'failed', error: 'expired' });
    const [job2After] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job2!.id}
    `;
    expect(job2After).toEqual({ status: 'expired', claim_expires_at: null });

    // Case 2b: Mixed send-time expiry (devA already accepted, devB retry expires > 1h late) -> job finishes as 'done'.
    const taskRes2b = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Mixed send-time expiry with accepted sibling',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task2b = (await taskRes2b.json()) as TaskDto;
    const [job2b] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task2b.id}`;
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:59:00Z', claim_expires_at = '2026-06-01T08:10:00Z'
      WHERE id = ${job2b!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag)
      VALUES ('01950000-0000-7000-8000-000000000405', ${job2b!.id}, ${devA.id}, 'accepted', 1, '2026-06-01T07:00:04Z', 201, ${`reminder:${job2b!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000406', ${job2b!.id}, ${devB.id}, 'pending', 1, '2026-06-01T08:01:00Z', ${`reminder:${job2b!.id}`})
    `;
    const tick2b = await scheduler.tick();
    expect(tick2b.sentDeliveries).toBe(0);
    const [job2bAfter] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job2b!.id}
    `;
    expect(job2bAfter).toEqual({ status: 'done', claim_expires_at: null });
    const del2bRows = await sql<
      { subscription_id: string; status: string; error: string | null }[]
    >`
      SELECT subscription_id, status, error FROM notification_deliveries
      WHERE job_id = ${job2b!.id}
      ORDER BY id ASC
    `;
    expect(del2bRows).toEqual([
      { subscription_id: devA.id, status: 'accepted', error: null },
      { subscription_id: devB.id, status: 'failed', error: 'expired' },
    ]);
  });

  it('cancelling reminder jobs closes their non-terminal deliveries as failed/job_cancelled in the same transaction', async () => {
    const devA = await subscribeDevice(alice, 'cancel-del-a');
    const devB = await subscribeDevice(alice, 'cancel-del-b');
    const devC = await subscribeDevice(alice, 'cancel-del-c');

    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Cancel deliveries task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;
    const [job] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task.id}`;

    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${job!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag)
      VALUES ('01950000-0000-7000-8000-000000000501', ${job!.id}, ${devA.id}, 'accepted', 1, '2026-06-01T07:00:05Z', 201, ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000502', ${job!.id}, ${devB.id}, 'pending', 1, '2026-06-01T07:00:30Z', ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, claim_expires_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000503', ${job!.id}, ${devC.id}, 'sending', 1, '2026-06-01T07:02:00Z', ${`reminder:${job!.id}`})
    `;

    // Complete task: cancels the dispatching job and closes pending/sending deliveries in the SAME tx
    // (no scheduler tick needed).
    const compRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
      version: task.version,
    });
    expect(compRes.status).toBe(200);

    const [jobAfter] = await sql<
      { status: string; claim_expires_at: Date | null }[]
    >`SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job!.id}`;
    expect(jobAfter).toEqual({ status: 'cancelled', claim_expires_at: null });

    const deliveriesAfter = await sql<
      {
        subscription_id: string;
        status: string;
        error: string | null;
        next_retry_at: Date | null;
        claim_expires_at: Date | null;
      }[]
    >`
      SELECT subscription_id, status, error, next_retry_at, claim_expires_at
      FROM notification_deliveries
      WHERE job_id = ${job!.id}
      ORDER BY id ASC
    `;
    expect(deliveriesAfter).toEqual([
      {
        subscription_id: devA.id,
        status: 'accepted',
        error: null,
        next_retry_at: null,
        claim_expires_at: null,
      },
      {
        subscription_id: devB.id,
        status: 'failed',
        error: 'job_cancelled',
        next_retry_at: null,
        claim_expires_at: null,
      },
      {
        subscription_id: devC.id,
        status: 'failed',
        error: 'job_cancelled',
        next_retry_at: null,
        claim_expires_at: null,
      },
    ]);
  });

  it('snoozed notification durably marks source job handled: delayed sibling retry does not send or mint tokens, and earlier/unused tokens return already_handled', async () => {
    const devA = await subscribeDevice(alice, 'snooze-handled-a');
    const devB = await subscribeDevice(alice, 'snooze-handled-b');

    const devBPath = new URL(devB.endpoint).pathname;
    let devBRequests = 0;
    pushServer.setHandler((req, res) => {
      if (req.path === devBPath) {
        devBRequests += 1;
        res.writeHead(devBRequests === 1 ? 503 : 201);
        res.end();
        return;
      }
      res.writeHead(201);
      res.end();
    });

    // 1. Create task and fire at 07:00Z: devA accepted, devB gets 503 -> pending retry at 07:00:30Z.
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Snooze closes sibling retries',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();
    expect(devBRequests).toBe(1);
    const tokenA = decryptCapturedPayloads(devA)[0]!.token!;
    const tokenB1 = decryptCapturedPayloads(devB)[0]!.token!;

    const [sourceJob] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task.id}`;

    // 2. Device A snoozes at 07:00:05Z.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    const snoozeRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenA, action: 'snooze_10m' },
      { origin: null },
    );
    expect(snoozeRes.status).toBe(200);
    expect(((await snoozeRes.json()) as NotificationActionResponse).status).toBe('handled');

    // 3. Advance clock past devB's retry backoff: scheduler MUST NOT send to devB or mint a new token.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:35Z');
    const retryTick = await scheduler.tick();
    expect(retryTick.sentDeliveries).toBe(0);
    expect(devBRequests).toBe(1);

    const [devBDelivery] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries
      WHERE job_id = ${sourceJob!.id} AND subscription_id = ${devB.id}
    `;
    expect(devBDelivery).toEqual({ status: 'failed', error: 'job_handled' });

    const tokensForSource = await sql<{ used_at: Date | null }[]>`
      SELECT used_at FROM notification_action_tokens WHERE job_id = ${sourceJob!.id}
    `;
    expect(tokensForSource).toHaveLength(2);
    expect(tokensForSource.every((t) => t.used_at !== null)).toBe(true);

    // 4. Attempting to complete with devB's earlier token has zero task effects (already_handled).
    const completeWithOldB = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenB1, action: 'complete' },
      { origin: null },
    );
    expect(completeWithOldB.status).toBe(200);
    expect(await completeWithOldB.json()).toEqual({ status: 'already_handled' });

    const [taskAfter] = await sql<{ status: string; version: number }[]>`
      SELECT status, version FROM tasks WHERE id = ${task.id}
    `;
    expect(taskAfter).toEqual({ status: 'open', version: 1 });

    // 5. App snooze also marks source job handled; a later pending retry is closed without sending,
    // and token consume re-checks the handled state even for an unused token row.
    pushServer.reset();
    devBRequests = 0;
    pushServer.setHandler((req, res) => {
      if (req.path === devBPath) {
        devBRequests += 1;
        res.writeHead(devBRequests === 1 ? 503 : 201);
        res.end();
        return;
      }
      res.writeHead(201);
      res.end();
    });
    const taskRes2 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'App snooze closes delayed retry',
      dateKind: 'datetime',
      dueDate: '2026-06-02',
      dueTime: '10:00', // 08:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task2 = (await taskRes2.json()) as TaskDto;

    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    await scheduler.tick();
    expect(devBRequests).toBe(1);
    const [sourceJob2] = await sql<
      { id: string }[]
    >`SELECT id FROM reminder_jobs WHERE task_id = ${task2.id}`;

    currentInstant = Temporal.Instant.from('2026-06-02T08:00:05Z');
    const appSnoozeRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${task2.id}/reminders/${task2.reminders[0]!.id}/snooze`,
      { preset: '10m', jobId: sourceJob2!.id },
    );
    expect(appSnoozeRes.status).toBe(200);

    // Simulate a delivery that was in-flight during snooze and transitioned back to pending retry.
    await sql`
      UPDATE reminder_jobs SET status = 'dispatching', claim_expires_at = '2026-06-02T08:02:00Z'
      WHERE id = ${sourceJob2!.id}
    `;
    await sql`
      UPDATE notification_deliveries
      SET status = 'pending', error = 'http_503', next_retry_at = '2026-06-02T08:00:30Z'
      WHERE job_id = ${sourceJob2!.id} AND subscription_id = ${devB.id}
    `;

    currentInstant = Temporal.Instant.from('2026-06-02T08:00:35Z');
    await scheduler.tick();
    expect(devBRequests).toBe(1);

    const [devBDel2] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries
      WHERE job_id = ${sourceJob2!.id} AND subscription_id = ${devB.id}
    `;
    expect(devBDel2).toEqual({ status: 'failed', error: 'job_handled' });

    // Re-open one token's used_at to verify token consume independently re-checks source job handled state.
    const tokenA2 = decryptCapturedPayloads(devA)[0]!.token!;
    await sql`
      UPDATE notification_action_tokens
      SET used_at = NULL
      WHERE job_id = ${sourceJob2!.id}
    `;
    const consumeHandledRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenA2, action: 'complete' },
      { origin: null },
    );
    expect(consumeHandledRes.status).toBe(200);
    expect(await consumeHandledRes.json()).toEqual({ status: 'already_handled' });

    const [task2After] = await sql<{ status: string; version: number }[]>`
      SELECT status, version FROM tasks WHERE id = ${task2.id}
    `;
    expect(task2After).toEqual({ status: 'open', version: 1 });
  });

  it('app snooze is idempotent both with and without jobId (including when first snooze cancels a due pending source)', async () => {
    await subscribeDevice(alice, 'app-snooze-idem-dev');

    // Case 1: Fired (done) source job — concurrent & repeat app snoozes WITHOUT jobId.
    const taskRes1 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Idempotent app snooze without jobId',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task1 = (await taskRes1.json()) as TaskDto;
    const rem1Id = task1.reminders[0]!.id;

    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();

    currentInstant = Temporal.Instant.from('2026-06-01T07:02:00Z');
    const [r1, r2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${task1.id}/reminders/${rem1Id}/snooze`, {
        preset: '10m',
      }),
      apiRequest(alice, 'POST', `/tasks/${task1.id}/reminders/${rem1Id}/snooze`, {
        preset: '10m',
      }),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = (await r1.json()) as SnoozeReminderResponse;
    const b2 = (await r2.json()) as SnoozeReminderResponse;
    expect([b1.status, b2.status].sort()).toEqual(['already_handled', 'snoozed']);

    // A third sequential call without jobId before the snooze child fires also returns
    // already_handled pointing at the unfired pending child.
    const r3 = await apiRequest(alice, 'POST', `/tasks/${task1.id}/reminders/${rem1Id}/snooze`, {
      preset: '10m',
    });
    expect(r3.status).toBe(200);
    expect(((await r3.json()) as SnoozeReminderResponse).status).toBe('already_handled');

    const children1 = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task1.id} AND snoozed_from_job_id IS NOT NULL
    `;
    expect(children1).toHaveLength(1);

    // Case 2: Due pending source job (fire_at <= now, scheduler hasn't ticked yet).
    // First snooze creates child and cancels source; subsequent calls both without AND with jobId
    // must recognize the existing child and return already_handled.
    const taskRes2 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Idempotent app snooze on due pending source',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task2 = (await taskRes2.json()) as TaskDto;
    const rem2Id = task2.reminders[0]!.id;
    const [sourceJob2] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task2.id} AND snoozed_from_job_id IS NULL
    `;

    const p1 = await apiRequest(alice, 'POST', `/tasks/${task2.id}/reminders/${rem2Id}/snooze`, {
      preset: '10m',
    });
    expect(p1.status).toBe(200);
    const pb1 = (await p1.json()) as SnoozeReminderResponse;
    expect(pb1.status).toBe('snoozed');

    const p2WithoutId = await apiRequest(
      alice,
      'POST',
      `/tasks/${task2.id}/reminders/${rem2Id}/snooze`,
      { preset: '10m' },
    );
    expect(p2WithoutId.status).toBe(200);
    expect((await p2WithoutId.json()) as SnoozeReminderResponse).toEqual({
      status: 'already_handled',
      jobId: pb1.jobId,
      fireAt: pb1.fireAt,
    });

    const p3WithId = await apiRequest(
      alice,
      'POST',
      `/tasks/${task2.id}/reminders/${rem2Id}/snooze`,
      { preset: '10m', jobId: sourceJob2!.id },
    );
    expect(p3WithId.status).toBe(200);
    expect((await p3WithId.json()) as SnoozeReminderResponse).toEqual({
      status: 'already_handled',
      jobId: pb1.jobId,
      fireAt: pb1.fireAt,
    });

    const children2 = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task2.id} AND snoozed_from_job_id IS NOT NULL
    `;
    expect(children2).toHaveLength(1);
  });

  it('app snooze rejects not-yet-fired pending jobs with 409 not_fired (with and without jobId) without moving them earlier', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z'); // 09:00 Europe/Madrid
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Evening reminder',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '18:00', // 16:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;
    const remId = task.reminders[0]!.id;
    const [futureJob] = await sql<{ id: string; fire_at: Date; status: string }[]>`
      SELECT id, fire_at, status FROM reminder_jobs WHERE task_id = ${task.id}
    `;
    expect(futureJob?.status).toBe('pending');
    expect(futureJob?.fire_at.toISOString()).toBe('2026-06-01T16:00:00.000Z');

    // Without jobId at 07:00Z (9 h before fire_at) -> 409 not_fired.
    const resWithoutId = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${remId}/snooze`,
      { preset: '10m' },
    );
    expect(resWithoutId.status).toBe(409);
    expect(await resWithoutId.json()).toEqual({ error: 'not_fired' });

    // With explicit jobId at 07:00Z -> 409 not_fired.
    const resWithId = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${remId}/snooze`,
      { preset: '10m', jobId: futureJob!.id },
    );
    expect(resWithId.status).toBe(409);
    expect(await resWithId.json()).toEqual({ error: 'not_fired' });

    // Original future job is untouched and 0 snooze children were created.
    const jobsAfterReject = await sql<{ id: string; status: string; fire_at: Date }[]>`
      SELECT id, status, fire_at FROM reminder_jobs WHERE task_id = ${task.id}
    `;
    expect(jobsAfterReject).toHaveLength(1);
    expect(jobsAfterReject[0]!.id).toBe(futureJob!.id);
    expect(jobsAfterReject[0]!.status).toBe('pending');
    expect(jobsAfterReject[0]!.fire_at.toISOString()).toBe('2026-06-01T16:00:00.000Z');

    // Once clock reaches fire_at (16:00Z), app snooze is accepted.
    currentInstant = Temporal.Instant.from('2026-06-01T16:00:00Z');
    const resAtFire = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${remId}/snooze`,
      { preset: '10m' },
    );
    expect(resAtFire.status).toBe(200);
    const bodyAtFire = (await resAtFire.json()) as SnoozeReminderResponse;
    expect(bodyAtFire.status).toBe('snoozed');
    expect(bodyAtFire.fireAt).toBe('2026-06-01T16:10:00Z');
  });

  it('app snooze without jobId snoozes a completed firing even when a newer future pending generation exists for the same occurrence', async () => {
    await subscribeDevice(alice, 'multi-gen-snooze-dev');

    // Create task due 09:00 Europe/Madrid (07:00Z) with reminder 60m before -> fires at 06:00Z (gen 1).
    currentInstant = Temporal.Instant.from('2026-06-01T05:30:00Z');
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Rescheduled reminder generation',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 60 }],
    });
    expect(taskRes.status).toBe(201);
    const task = (await taskRes.json()) as TaskDto;
    const rem = task.reminders[0]!;

    // Fire gen 1 at 06:00Z -> status = done.
    currentInstant = Temporal.Instant.from('2026-06-01T06:00:00Z');
    const tick1 = await scheduler.tick();
    expect(tick1.claimedJobs).toBe(1);
    const [gen1Job] = await sql<{ id: string; status: string; generation: number }[]>`
      SELECT id, status, generation FROM reminder_jobs WHERE task_id = ${task.id}
    `;
    expect(gen1Job).toMatchObject({ status: 'done', generation: 1 });

    // At 06:10Z, edit the reminder offset from -60m to 0m (same task, same reminder, same occurrence):
    // creates gen 2 pending job at 07:00Z while gen 1 stays done.
    currentInstant = Temporal.Instant.from('2026-06-01T06:10:00Z');
    const patchRemRes = await apiRequest(alice, 'PATCH', `/tasks/${task.id}/reminders/${rem.id}`, {
      version: rem.version,
      kind: 'offset',
      offsetMinutes: 0,
    });
    expect(patchRemRes.status).toBe(200);

    const jobsBeforeSnooze = await sql<
      { id: string; generation: number; status: string; fire_at: Date }[]
    >`
      SELECT id, generation, status, fire_at
      FROM reminder_jobs
      WHERE task_id = ${task.id}
      ORDER BY generation ASC
    `;
    expect(jobsBeforeSnooze).toHaveLength(2);
    expect(jobsBeforeSnooze[0]!.status).toBe('done');
    expect(jobsBeforeSnooze[1]!.status).toBe('pending');
    expect(jobsBeforeSnooze[1]!.fire_at.toISOString()).toBe('2026-06-01T07:00:00.000Z');

    // At 06:15Z (gen 1 done, gen 2 future pending): app snooze WITHOUT jobId MUST snooze gen 1.
    currentInstant = Temporal.Instant.from('2026-06-01T06:15:00Z');
    const snooze1Res = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${rem.id}/snooze`,
      { preset: '10m' },
    );
    expect(snooze1Res.status).toBe(200);
    const snooze1Body = (await snooze1Res.json()) as SnoozeReminderResponse;
    expect(snooze1Body).toMatchObject({
      status: 'snoozed',
      snoozedFromJobId: gen1Job!.id,
      fireAt: '2026-06-01T06:25:00Z',
    });

    // Immediate repeat without jobId returns 200 already_handled pointing at the unfired child.
    const repeatRes = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${rem.id}/snooze`,
      { preset: '10m' },
    );
    expect(repeatRes.status).toBe(200);
    expect(await repeatRes.json()).toEqual({
      status: 'already_handled',
      jobId: snooze1Body.jobId,
      fireAt: '2026-06-01T06:25:00Z',
    });

    // Gen 2 future pending job was NOT cancelled or moved earlier.
    const [gen2After] = await sql<{ status: string; fire_at: Date }[]>`
      SELECT status, fire_at FROM reminder_jobs WHERE id = ${jobsBeforeSnooze[1]!.id}
    `;
    expect(gen2After?.status).toBe('pending');
    expect(gen2After?.fire_at.toISOString()).toBe('2026-06-01T07:00:00.000Z');
  });

  it('app snooze without jobId follows the snooze chain: root fires -> C1 -> C1 fires -> exactly one C2 -> immediate repeat already_handled', async () => {
    await subscribeDevice(alice, 'chain-snooze-dev');

    currentInstant = Temporal.Instant.from('2026-06-01T06:30:00Z');
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Multi-step app snooze chain',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;
    const remId = task.reminders[0]!.id;
    const [rootJob] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task.id} AND snoozed_from_job_id IS NULL
    `;

    // 1. Root fires at 07:00Z.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    await scheduler.tick();

    // 2. Snooze without jobId at 07:00:05Z -> creates child C1 at 07:10:05Z.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    const s1Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/reminders/${remId}/snooze`, {
      preset: '10m',
    });
    expect(s1Res.status).toBe(200);
    const s1 = (await s1Res.json()) as SnoozeReminderResponse;
    expect(s1).toMatchObject({
      status: 'snoozed',
      snoozedFromJobId: rootJob!.id,
      fireAt: '2026-06-01T07:10:05Z',
    });

    // Immediate repeat before C1 fires -> already_handled pointing at C1.
    const s1Repeat = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${remId}/snooze`,
      { preset: '10m' },
    );
    expect(s1Repeat.status).toBe(200);
    expect(await s1Repeat.json()).toEqual({
      status: 'already_handled',
      jobId: s1.jobId,
      fireAt: '2026-06-01T07:10:05Z',
    });

    // 3. C1 fires at 07:10:05Z.
    currentInstant = Temporal.Instant.from('2026-06-01T07:10:05Z');
    const tickC1 = await scheduler.tick();
    expect(tickC1.claimedJobs).toBe(1);
    expect(tickC1.sentDeliveries).toBe(1);

    // 4. Concurrent double-click snooze without jobId at 07:11:00Z -> creates EXACTLY ONE C2
    //    (snoozed_from_job_id = C1) and the concurrent sibling gets already_handled.
    currentInstant = Temporal.Instant.from('2026-06-01T07:11:00Z');
    const [s2aRes, s2bRes] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${task.id}/reminders/${remId}/snooze`, { preset: '10m' }),
      apiRequest(alice, 'POST', `/tasks/${task.id}/reminders/${remId}/snooze`, { preset: '10m' }),
    ]);
    expect(s2aRes.status).toBe(200);
    expect(s2bRes.status).toBe(200);
    const s2a = (await s2aRes.json()) as SnoozeReminderResponse;
    const s2b = (await s2bRes.json()) as SnoozeReminderResponse;
    expect([s2a.status, s2b.status].sort()).toEqual(['already_handled', 'snoozed']);
    const c2Winner = s2a.status === 'snoozed' ? s2a : s2b;
    expect(c2Winner).toMatchObject({
      status: 'snoozed',
      snoozedFromJobId: s1.jobId,
      fireAt: '2026-06-01T07:21:00Z',
    });

    // 5. Immediate sequential repeat without jobId -> already_handled pointing at C2.
    const s2Repeat = await apiRequest(
      alice,
      'POST',
      `/tasks/${task.id}/reminders/${remId}/snooze`,
      { preset: '10m' },
    );
    expect(s2Repeat.status).toBe(200);
    expect(await s2Repeat.json()).toEqual({
      status: 'already_handled',
      jobId: c2Winner.jobId,
      fireAt: '2026-06-01T07:21:00Z',
    });

    const allJobs = await sql<{ id: string; snoozed_from_job_id: string | null; status: string }[]>`
      SELECT id, snoozed_from_job_id, status
      FROM reminder_jobs
      WHERE task_id = ${task.id}
      ORDER BY fire_at ASC
    `;
    expect(allJobs).toEqual([
      { id: rootJob!.id, snoozed_from_job_id: null, status: 'done' },
      { id: s1.jobId, snoozed_from_job_id: rootJob!.id, status: 'done' },
      { id: c2Winner.jobId, snoozed_from_job_id: s1.jobId, status: 'pending' },
    ]);
  });

  it('healthz heartbeat stays ok during a long legitimate tick making per-delivery progress, and reports scheduler_stalled on a real hang', async () => {
    await subscribeDevice(alice, 'hb-1');
    await subscribeDevice(alice, 'hb-2');
    await subscribeDevice(alice, 'hb-3');
    await subscribeDevice(alice, 'hb-4');

    await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Heartbeat test task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });

    let callIndex = 0;
    let enteredFourth!: () => void;
    const fourthStarted = new Promise<void>((resolve) => {
      enteredFourth = resolve;
    });
    let releaseFourth!: () => void;
    const fourthGate = new Promise<void>((resolve) => {
      releaseFourth = resolve;
    });

    const slowHealthyProvider: PushProvider = {
      platform: 'webpush',
      send: async () => {
        callIndex += 1;
        if (callIndex < 4) {
          // Each delivery legitimately takes 25 s (3 * 25 s = 75 s > 60 s total tick duration).
          currentInstant = currentInstant.add({ seconds: 25 });
          return { outcome: 'accepted', statusCode: 201 };
        }
        enteredFourth();
        await fourthGate;
        return { outcome: 'accepted', statusCode: 201 };
      },
    };

    const hbScheduler = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers: new Map<PushPlatform, PushProvider>([['webpush', slowHealthyProvider]]),
      enabled: true,
      now: nowInstant,
    });
    const hbApp = createApp({
      logger: silentLogger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: createSchedulerHealthProbe({ db, scheduler: hbScheduler, now: nowInstant }),
    });

    // Establish initial healthy tick at 06:00Z, then jump to 07:00Z when the 4 deliveries are due.
    await hbScheduler.tick();
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    // Refresh heartbeat right before the long tick starts (simulate normal 15s polling).
    const longTickPromise = hbScheduler.tick();
    await fourthStarted;

    try {
      // 75 seconds have elapsed since the tick began (> 60 s), but delivery #3 just completed
      // making steady progress -> /healthz MUST remain 200 ok (not scheduler_stalled).
      const midTickHealth = await hbApp.request('/healthz');
      expect(midTickHealth.status).toBe(200);
      expect(await midTickHealth.json()).toMatchObject({
        status: 'ok',
        checks: { scheduler: { status: 'ok' } },
      });

      // Now simulate a genuine hang inside delivery #4: 61 seconds pass with no progress.
      currentInstant = currentInstant.add({ seconds: 61 });
      const hungHealth = await hbApp.request('/healthz');
      expect(hungHealth.status).toBe(503);
      expect(await hungHealth.json()).toMatchObject({
        status: 'error',
        checks: { scheduler: { status: 'error', error: 'scheduler_stalled' } },
      });
    } finally {
      releaseFourth();
    }

    // Delivery #4 unblocked -> tick finishes cleanly and /healthz returns to 200 ok.
    const summary = await longTickPromise;
    expect(summary.sentDeliveries).toBe(4);
    const recoveredHealth = await hbApp.request('/healthz');
    expect(recoveredHealth.status).toBe(200);
  });

  it('scheduler prepare and outcome follow global job->delivery lock order with no deadlock under concurrent cancel and snooze', async () => {
    const devA = await subscribeDevice(alice, 'lock-order-dev');

    async function waitForBlockedByPid(blockerPid: number): Promise<void> {
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const [row] = await sql<{ waiting: number }[]>`
          WITH RECURSIVE blocked(pid) AS (
            SELECT a.pid
            FROM pg_stat_activity a
            WHERE a.datname = current_database()
              AND ${blockerPid}::int = ANY(pg_blocking_pids(a.pid))
            UNION
            SELECT a.pid
            FROM pg_stat_activity a
            JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
            WHERE a.datname = current_database()
          )
          SELECT count(*)::int AS waiting
          FROM blocked b
          JOIN pg_stat_activity a ON a.pid = b.pid
          WHERE a.state = 'active'
            AND a.wait_event_type = 'Lock'
            AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = b.pid AND NOT l.granted)
        `;
        if ((row?.waiting ?? 0) >= 1) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error(
        `Concurrent transaction never blocked on scheduler backend PID ${blockerPid}`,
      );
    }

    async function seedDispatchingDelivery(title: string, deliveryUuid: string) {
      const taskRes = await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title,
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '09:00', // 07:00Z
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      });
      const task = (await taskRes.json()) as TaskDto;
      const [job] = await sql<{ id: string }[]>`
        SELECT id FROM reminder_jobs WHERE task_id = ${task.id}
      `;
      await sql`
        UPDATE reminder_jobs
        SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
        WHERE id = ${job!.id}
      `;
      await sql`
        INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
        VALUES (${deliveryUuid}, ${job!.id}, ${devA.id}, 'pending', 0, '2026-06-01T07:00:00Z', ${`reminder:${job!.id}`})
      `;
      return { task, jobId: job!.id, reminderId: task.reminders[0]!.id, deliveryId: deliveryUuid };
    }

    // --- Case 1a: Prepare paused before 2nd lock vs concurrent complete (cancel) ---
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    const c1a = await seedDispatchingDelivery(
      'Lock order prepare + complete',
      '01950000-0000-7000-8000-000000000601',
    );
    let enteredPrepareCancel!: (pid: number) => void;
    const prepareCancelEntered = new Promise<number>((r) => {
      enteredPrepareCancel = r;
    });
    let releasePrepareCancel!: () => void;
    const prepareCancelGate = new Promise<void>((r) => {
      releasePrepareCancel = r;
    });
    const sched1a = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        beforePrepareSecondLock: async ({ backendPid }) => {
          enteredPrepareCancel(backendPid);
          await prepareCancelGate;
        },
      },
    });
    const tick1aPromise = sched1a.tick();
    const pid1a = await prepareCancelEntered;
    const complete1aPromise = apiRequest(alice, 'POST', `/tasks/${c1a.task.id}/complete`, {
      version: c1a.task.version,
    });
    try {
      await waitForBlockedByPid(pid1a);
    } finally {
      releasePrepareCancel();
    }
    const [tick1a, complete1aRes] = await Promise.all([tick1aPromise, complete1aPromise]);
    expect(complete1aRes.status).toBe(200);
    expect(tick1a.sentDeliveries).toBe(1);
    const [task1a] = await sql<{ status: string }[]>`
      SELECT status FROM tasks WHERE id = ${c1a.task.id}
    `;
    expect(task1a).toEqual({ status: 'completed' });
    const [job1a] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${c1a.jobId}
    `;
    expect(job1a).toEqual({ status: 'cancelled', claim_expires_at: null });
    const [del1a] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries WHERE id = ${c1a.deliveryId}
    `;
    expect(del1a).toEqual({ status: 'failed', error: 'job_cancelled' });

    // --- Case 1b: Prepare paused before 2nd lock vs concurrent snooze ---
    const c1b = await seedDispatchingDelivery(
      'Lock order prepare + snooze',
      '01950000-0000-7000-8000-000000000602',
    );
    let enteredPrepareSnooze!: (pid: number) => void;
    const prepareSnoozeEntered = new Promise<number>((r) => {
      enteredPrepareSnooze = r;
    });
    let releasePrepareSnooze!: () => void;
    const prepareSnoozeGate = new Promise<void>((r) => {
      releasePrepareSnooze = r;
    });
    const sched1b = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        beforePrepareSecondLock: async ({ backendPid }) => {
          enteredPrepareSnooze(backendPid);
          await prepareSnoozeGate;
        },
      },
    });
    const tick1bPromise = sched1b.tick();
    const pid1b = await prepareSnoozeEntered;
    const snooze1bPromise = apiRequest(
      alice,
      'POST',
      `/tasks/${c1b.task.id}/reminders/${c1b.reminderId}/snooze`,
      { preset: '10m' },
    );
    try {
      await waitForBlockedByPid(pid1b);
    } finally {
      releasePrepareSnooze();
    }
    const [tick1b, snooze1bRes] = await Promise.all([tick1bPromise, snooze1bPromise]);
    expect(snooze1bRes.status).toBe(200);
    const snooze1bBody = (await snooze1bRes.json()) as SnoozeReminderResponse;
    expect(snooze1bBody.status).toBe('snoozed');
    expect(snooze1bBody.fireAt).toBe('2026-06-01T07:10:05Z');
    expect(tick1b.sentDeliveries).toBe(1);
    const [job1b] = await sql<{ status: string; handled_at: Date | null }[]>`
      SELECT status, handled_at FROM reminder_jobs WHERE id = ${c1b.jobId}
    `;
    expect(job1b?.status).toBe('done');
    expect(job1b?.handled_at?.toISOString()).toBe('2026-06-01T07:00:05.000Z');
    const [del1b] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries WHERE id = ${c1b.deliveryId}
    `;
    expect(del1b).toEqual({ status: 'failed', error: 'job_handled' });
    const children1b = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM reminder_jobs WHERE snoozed_from_job_id = ${c1b.jobId}
    `;
    expect(children1b).toEqual([{ id: snooze1bBody.jobId, status: 'pending' }]);
    const tokens1b = await sql<{ used_at: Date | null }[]>`
      SELECT used_at FROM notification_action_tokens WHERE job_id = ${c1b.jobId}
    `;
    expect(tokens1b.every((t) => t.used_at !== null)).toBe(true);

    // --- Case 2a: Outcome paused before 2nd lock vs concurrent complete (cancel) ---
    const c2a = await seedDispatchingDelivery(
      'Lock order outcome + complete',
      '01950000-0000-7000-8000-000000000603',
    );
    let enteredOutcomeCancel!: (pid: number) => void;
    const outcomeCancelEntered = new Promise<number>((r) => {
      enteredOutcomeCancel = r;
    });
    let releaseOutcomeCancel!: () => void;
    const outcomeCancelGate = new Promise<void>((r) => {
      releaseOutcomeCancel = r;
    });
    const sched2a = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        beforeOutcomeSecondLock: async ({ backendPid }) => {
          enteredOutcomeCancel(backendPid);
          await outcomeCancelGate;
        },
      },
    });
    const tick2aPromise = sched2a.tick();
    const pid2a = await outcomeCancelEntered;
    const complete2aPromise = apiRequest(alice, 'POST', `/tasks/${c2a.task.id}/complete`, {
      version: c2a.task.version,
    });
    try {
      await waitForBlockedByPid(pid2a);
    } finally {
      releaseOutcomeCancel();
    }
    const [tick2a, complete2aRes] = await Promise.all([tick2aPromise, complete2aPromise]);
    expect(complete2aRes.status).toBe(200);
    expect(tick2a.sentDeliveries).toBe(1);
    const [task2a] = await sql<{ status: string }[]>`
      SELECT status FROM tasks WHERE id = ${c2a.task.id}
    `;
    expect(task2a).toEqual({ status: 'completed' });
    const [job2a] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${c2a.jobId}
    `;
    expect(job2a).toEqual({ status: 'done', claim_expires_at: null });
    const [del2a] = await sql<{ status: string; attempts: number }[]>`
      SELECT status, attempts FROM notification_deliveries WHERE id = ${c2a.deliveryId}
    `;
    expect(del2a).toEqual({ status: 'accepted', attempts: 1 });

    // --- Case 2b: Outcome paused before 2nd lock vs concurrent snooze ---
    const c2b = await seedDispatchingDelivery(
      'Lock order outcome + snooze',
      '01950000-0000-7000-8000-000000000604',
    );
    let enteredOutcomeSnooze!: (pid: number) => void;
    const outcomeSnoozeEntered = new Promise<number>((r) => {
      enteredOutcomeSnooze = r;
    });
    let releaseOutcomeSnooze!: () => void;
    const outcomeSnoozeGate = new Promise<void>((r) => {
      releaseOutcomeSnooze = r;
    });
    const sched2b = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        beforeOutcomeSecondLock: async ({ backendPid }) => {
          enteredOutcomeSnooze(backendPid);
          await outcomeSnoozeGate;
        },
      },
    });
    const tick2bPromise = sched2b.tick();
    const pid2b = await outcomeSnoozeEntered;
    const snooze2bPromise = apiRequest(
      alice,
      'POST',
      `/tasks/${c2b.task.id}/reminders/${c2b.reminderId}/snooze`,
      { preset: '10m' },
    );
    try {
      await waitForBlockedByPid(pid2b);
    } finally {
      releaseOutcomeSnooze();
    }
    const [tick2b, snooze2bRes] = await Promise.all([tick2bPromise, snooze2bPromise]);
    expect(snooze2bRes.status).toBe(200);
    const snooze2bBody = (await snooze2bRes.json()) as SnoozeReminderResponse;
    expect(snooze2bBody.status).toBe('snoozed');
    expect(snooze2bBody.fireAt).toBe('2026-06-01T07:10:05Z');
    expect(tick2b.sentDeliveries).toBe(1);
    const [job2b] = await sql<{ status: string; handled_at: Date | null }[]>`
      SELECT status, handled_at FROM reminder_jobs WHERE id = ${c2b.jobId}
    `;
    expect(job2b?.status).toBe('done');
    expect(job2b?.handled_at?.toISOString()).toBe('2026-06-01T07:00:05.000Z');
    const [del2b] = await sql<{ status: string; attempts: number }[]>`
      SELECT status, attempts FROM notification_deliveries WHERE id = ${c2b.deliveryId}
    `;
    expect(del2b).toEqual({ status: 'accepted', attempts: 1 });
    const children2b = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM reminder_jobs WHERE snoozed_from_job_id = ${c2b.jobId}
    `;
    expect(children2b).toEqual([{ id: snooze2bBody.jobId, status: 'pending' }]);

    // --- Case 3: Prepare skips immediately (FOR SHARE SKIP LOCKED) when job is already locked ---
    const c3 = await seedDispatchingDelivery(
      'Lock order prepare skip locked job',
      '01950000-0000-7000-8000-000000000605',
    );
    let jobLocked!: () => void;
    const jobLockedPromise = new Promise<void>((r) => {
      jobLocked = r;
    });
    let releaseJobLock!: () => void;
    const jobLockGate = new Promise<void>((r) => {
      releaseJobLock = r;
    });
    const holderTx = sql.begin(async (tx) => {
      await tx`SELECT id FROM reminder_jobs WHERE id = ${c3.jobId} FOR UPDATE`;
      jobLocked();
      await jobLockGate;
    });
    await jobLockedPromise;
    try {
      const skipTick = await scheduler.tick();
      expect(skipTick.sentDeliveries).toBe(0);
      const [del3] = await sql<{ status: string; attempts: number }[]>`
        SELECT status, attempts FROM notification_deliveries WHERE id = ${c3.deliveryId}
      `;
      expect(del3).toEqual({ status: 'pending', attempts: 0 });
    } finally {
      releaseJobLock();
    }
    await holderTx;
  });

  it('claim path logs info with jobId and closedDeliveries and increments handledJobs for already-handled jobs', async () => {
    const devA = await subscribeDevice(alice, 'handled-log-a');
    const devB = await subscribeDevice(alice, 'handled-log-b');
    const devC = await subscribeDevice(alice, 'handled-log-c');

    currentInstant = Temporal.Instant.from('2026-06-01T06:30:00Z');
    const taskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Sensitive secret title must not appear in claim logs',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await taskRes.json()) as TaskDto;
    const [job] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task.id}
    `;

    // Put the job in dispatching with handled_at already set and an expired claim lease,
    // with 1 accepted terminal delivery (preserved) and 2 unfinished deliveries (closed).
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching',
          claimed_at = '2026-06-01T07:00:00Z',
          claim_expires_at = '2026-06-01T07:02:00Z',
          handled_at = '2026-06-01T07:00:05Z'
      WHERE id = ${job!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, sent_at, status_code, tag)
      VALUES ('01950000-0000-7000-8000-000000000701', ${job!.id}, ${devA.id}, 'accepted', 1, '2026-06-01T07:00:01Z', 201, ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000702', ${job!.id}, ${devB.id}, 'pending', 1, '2026-06-01T07:00:30Z', ${`reminder:${job!.id}`})
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, claim_expires_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000703', ${job!.id}, ${devC.id}, 'sending', 1, '2026-06-01T07:02:00Z', ${`reminder:${job!.id}`})
    `;

    capturedLogs.length = 0;
    currentInstant = Temporal.Instant.from('2026-06-01T07:03:00Z');
    const summary = await scheduler.tick();

    expect(summary.handledJobs).toBe(1);
    expect(summary.claimedJobs).toBe(0);
    expect(summary.expiredJobs).toBe(0);
    expect(summary.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);

    const parsedLogs = capturedLogs.map(
      (line) =>
        JSON.parse(line) as {
          level?: number;
          jobId?: string;
          taskId?: string;
          closedDeliveries?: number;
          msg?: string;
        },
    );
    const handledLog = parsedLogs.find(
      (entry) =>
        entry.level === 30 && entry.jobId === job!.id && entry.closedDeliveries !== undefined,
    );
    expect(handledLog).toMatchObject({
      level: 30,
      jobId: job!.id,
      taskId: task.id,
      closedDeliveries: 2,
    });
    const rawHandledLog = JSON.stringify(handledLog);
    expect(rawHandledLog).not.toContain('Sensitive secret title');
    expect(rawHandledLog).not.toContain(devA.endpoint);
    expect(rawHandledLog).not.toContain(devB.endpoint);

    const [jobAfter] = await sql<{ status: string; claim_expires_at: Date | null }[]>`
      SELECT status, claim_expires_at FROM reminder_jobs WHERE id = ${job!.id}
    `;
    expect(jobAfter).toEqual({ status: 'done', claim_expires_at: null });

    const deliveriesAfter = await sql<
      { subscription_id: string; status: string; error: string | null }[]
    >`
      SELECT subscription_id, status, error
      FROM notification_deliveries
      WHERE job_id = ${job!.id}
      ORDER BY id ASC
    `;
    expect(deliveriesAfter).toEqual([
      { subscription_id: devA.id, status: 'accepted', error: null },
      { subscription_id: devB.id, status: 'failed', error: 'job_handled' },
      { subscription_id: devC.id, status: 'failed', error: 'job_handled' },
    ]);
  });

  it('keeps earlier-attempt tokens valid after an ambiguous send + failed retry and invalidates all siblings on use while tracking first_attempt_at', async () => {
    const devA = await subscribeDevice(alice, 'retry-tok-a');
    const devB = await subscribeDevice(alice, 'retry-tok-b');

    // Case 1: Ambiguous attempt 1 (provider received payload 1 but returned 503) followed by
    // permanent failure on retry attempt 2 (400). Attempt 1's payload token must still work for
    // both click and action, and using it invalidates attempt 2's token and devB's sibling token.
    const taskRes1 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Ambiguous send then failed retry task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task1 = (await taskRes1.json()) as TaskDto;

    const devAPath = new URL(devA.endpoint).pathname;
    let devAAttempts = 0;
    pushServer.setHandler((req, res) => {
      if (req.path === devAPath) {
        devAAttempts += 1;
        // Attempt 1: ambiguous retryable 503; Attempt 2: permanent 400 failure.
        res.writeHead(devAAttempts === 1 ? 503 : 400);
        res.end();
        return;
      }
      res.writeHead(201);
      res.end();
    });

    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    await scheduler.tick();
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:40Z'); // after 30s backoff
    await scheduler.tick();

    const devAPayloads = decryptCapturedPayloads(devA);
    const devBPayloads = decryptCapturedPayloads(devB);
    expect(devAPayloads).toHaveLength(2);
    expect(devBPayloads).toHaveLength(1);
    const attempt1Token = devAPayloads[0]!.token!;
    const attempt2Token = devAPayloads[1]!.token!;
    const devBToken = devBPayloads[0]!.token!;
    expect(attempt1Token).not.toBe(attempt2Token);

    const [job1] = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM reminder_jobs WHERE task_id = ${task1.id}
    `;
    expect(job1?.status).toBe('done');

    const [delA1] = await sql<
      {
        status: string;
        attempts: number;
        first_attempt_at: Date | null;
        sent_at: Date | null;
      }[]
    >`
      SELECT status, attempts, first_attempt_at, sent_at
      FROM notification_deliveries
      WHERE job_id = ${job1!.id} AND subscription_id = ${devA.id}
    `;
    expect(delA1?.status).toBe('failed');
    expect(delA1?.attempts).toBe(2);
    expect(delA1?.first_attempt_at?.toISOString()).toBe('2026-06-01T07:00:05.000Z');
    expect(delA1?.sent_at).toBeNull();

    // Tokens are stored hash-only (raw bearer tokens never stored in DB) and both attempt tokens remain unused.
    const storedTokens = await sql<{ token_hash: string; used_at: Date | null }[]>`
      SELECT token_hash, used_at
      FROM notification_action_tokens
      WHERE job_id = ${job1!.id}
    `;
    expect(storedTokens).toHaveLength(3);
    expect(storedTokens.every((t) => t.used_at === null)).toBe(true);
    expect(
      storedTokens.every(
        (t) =>
          t.token_hash !== attempt1Token &&
          t.token_hash !== attempt2Token &&
          t.token_hash !== devBToken,
      ),
    ).toBe(true);

    // Attempt 1's payload token still records a body click even after the failed retry.
    const click1Res = await apiRequest(
      null,
      'POST',
      '/notification-clicks',
      { token: attempt1Token },
      { origin: null },
    );
    expect(click1Res.status).toBe(200);
    expect(await click1Res.json()).toEqual({ status: 'recorded' });

    // Attempt 1's payload token also completes the task and invalidates attempt 2's token + devB's sibling token.
    const action1Res = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: attempt1Token, action: 'complete' },
      { origin: null },
    );
    expect(action1Res.status).toBe(200);
    expect(await action1Res.json()).toEqual({
      status: 'handled',
      action: 'complete',
      taskId: task1.id,
    });

    const retrySiblingRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: attempt2Token, action: 'snooze_10m' },
      { origin: null },
    );
    expect(retrySiblingRes.status).toBe(200);
    expect(await retrySiblingRes.json()).toEqual({ status: 'already_handled' });

    const devBSiblingRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: devBToken, action: 'snooze_10m' },
      { origin: null },
    );
    expect(devBSiblingRes.status).toBe(200);
    expect(await devBSiblingRes.json()).toEqual({ status: 'already_handled' });

    // Case 2: Retry that eventually succeeds on attempt 3 preserves first_attempt_at at attempt 1
    // while sent_at records attempt 3 acceptance.
    const taskRes2 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Retry then accept task',
      dateKind: 'datetime',
      dueDate: '2026-06-02',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task2 = (await taskRes2.json()) as TaskDto;

    let devAAttempts2 = 0;
    pushServer.setHandler((req, res) => {
      if (req.path === devAPath) {
        devAAttempts2 += 1;
        res.writeHead(devAAttempts2 < 3 ? 503 : 201);
        res.end();
        return;
      }
      res.writeHead(201);
      res.end();
    });

    currentInstant = Temporal.Instant.from('2026-06-02T07:00:05Z');
    await scheduler.tick();
    currentInstant = Temporal.Instant.from('2026-06-02T07:00:40Z'); // after 30s backoff
    await scheduler.tick();
    currentInstant = Temporal.Instant.from('2026-06-02T07:03:00Z'); // after 120s backoff
    await scheduler.tick();

    const [job2] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task2.id}
    `;
    const [delA2] = await sql<
      {
        attempts: number;
        first_attempt_at: Date | null;
        sent_at: Date | null;
      }[]
    >`
      SELECT attempts, first_attempt_at, sent_at
      FROM notification_deliveries
      WHERE job_id = ${job2!.id} AND subscription_id = ${devA.id}
    `;
    expect(delA2?.attempts).toBe(3);
    expect(delA2?.first_attempt_at?.toISOString()).toBe('2026-06-02T07:00:05.000Z');
    expect(delA2?.sent_at?.toISOString()).toBe('2026-06-02T07:03:00.000Z');
  });

  it('aborts send with zero provider calls when job is cancelled between candidate selection and processOneDelivery', async () => {
    const devA = await subscribeDevice(alice, 'cancel-between-a');

    // Case A: API complete cancels job and closes deliveries after findClaimableDeliveryIds already selected the row.
    const taskResA = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Cancel between selection and prepare (API)',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const taskA = (await taskResA.json()) as TaskDto;
    const [jobA] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${taskA.id}
    `;
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${jobA!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000701', ${jobA!.id}, ${devA.id}, 'pending', 0, '2026-06-01T07:00:00Z', ${`reminder:${jobA!.id}`})
    `;

    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    let hookRanA = false;
    const schedA = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        afterCandidatesSelected: async ({ deliveryIds }) => {
          expect(deliveryIds).toEqual(['01950000-0000-7000-8000-000000000701']);
          hookRanA = true;
          const res = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/complete`, {
            version: taskA.version,
          });
          expect(res.status).toBe(200);
        },
      },
    });
    const tickA = await schedA.tick();
    expect(hookRanA).toBe(true);
    expect(tickA.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);
    const [delA] = await sql<{ status: string; error: string | null; attempts: number }[]>`
      SELECT status, error, attempts FROM notification_deliveries
      WHERE id = '01950000-0000-7000-8000-000000000701'
    `;
    expect(delA).toEqual({ status: 'failed', error: 'job_cancelled', attempts: 0 });

    // Case B: Direct job status flip to 'cancelled' while delivery is still 'pending' exercises
    // processOneDelivery's own `job.status !== 'dispatching'` pre-send liveness guard.
    const taskResB = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Cancel between selection and prepare (pre-send guard)',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const taskB = (await taskResB.json()) as TaskDto;
    const [jobB] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${taskB.id}
    `;
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${jobB!.id}
    `;
    await sql`
      INSERT INTO notification_deliveries (id, job_id, subscription_id, status, attempts, next_retry_at, tag)
      VALUES ('01950000-0000-7000-8000-000000000702', ${jobB!.id}, ${devA.id}, 'pending', 0, '2026-06-01T07:00:00Z', ${`reminder:${jobB!.id}`})
    `;

    let hookRanB = false;
    const schedB = new ReminderScheduler({
      db,
      logger: silentLogger,
      providers,
      enabled: true,
      now: nowInstant,
      testHooks: {
        afterCandidatesSelected: async ({ deliveryIds }) => {
          expect(deliveryIds).toEqual(['01950000-0000-7000-8000-000000000702']);
          hookRanB = true;
          await sql`UPDATE reminder_jobs SET status = 'cancelled', claim_expires_at = NULL WHERE id = ${jobB!.id}`;
        },
      },
    });
    const tickB = await schedB.tick();
    expect(hookRanB).toBe(true);
    expect(tickB.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);
    const [delB] = await sql<{ status: string; error: string | null; attempts: number }[]>`
      SELECT status, error, attempts FROM notification_deliveries
      WHERE id = '01950000-0000-7000-8000-000000000702'
    `;
    expect(delB).toEqual({ status: 'failed', error: 'job_cancelled', attempts: 0 });
  });

  it('rejects a stale non-sibling token from a second reminder after a recurring task advances', async () => {
    const devA = await subscribeDevice(alice, 'non-sibling-dev');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Weekly dual reminder task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '10:00', // 08:00Z
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      repeatFrom: 'due',
      reminders: [
        { kind: 'offset', offsetMinutes: 60 }, // fires 07:00Z
        { kind: 'offset', offsetMinutes: 0 }, // fires 08:00Z
      ],
    });
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as TaskDto;

    // Fire BOTH reminders for occurrence 2026-06-01 so two independent (non-sibling) jobs have unused tokens.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:05Z');
    await scheduler.tick();
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:05Z');
    await scheduler.tick();

    const payloads = decryptCapturedPayloads(devA);
    expect(payloads).toHaveLength(2);
    const tokenR1 = payloads[0]!.token!;
    const tokenR2 = payloads[1]!.token!;
    expect(payloads[0]!.tag).not.toBe(payloads[1]!.tag);

    // Complete via reminder 1's token -> advances recurring task to 2026-06-08 and bumps tasks.version.
    const completeRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenR1, action: 'complete' },
      { origin: null },
    );
    expect(completeRes.status).toBe(200);
    expect(await completeRes.json()).toEqual({
      status: 'handled',
      action: 'complete',
      taskId: task.id,
    });

    // Reminder 2's non-sibling token is still unused and unexpired, but its generation is now stale.
    const staleNonSiblingRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenR2, action: 'complete' },
      { origin: null },
    );
    expect(staleNonSiblingRes.status).toBe(200);
    expect(await staleNonSiblingRes.json()).toEqual({ status: 'stale' });

    // Task stayed at 2026-06-08 (did NOT double-advance to 2026-06-15) and has exactly 1 completion row.
    const [taskAfter] = await sql<{ due_date: string; version: number }[]>`
      SELECT due_date::text AS due_date, version FROM tasks WHERE id = ${task.id}
    `;
    expect(taskAfter?.due_date).toBe('2026-06-08');
    const completions = await sql<{ id: string }[]>`
      SELECT id FROM task_completions WHERE task_id = ${task.id}
    `;
    expect(completions).toHaveLength(1);

    // Replaying the consumed stale token returns already_handled.
    const replayStaleRes = await apiRequest(
      null,
      'POST',
      '/notification-actions',
      { token: tokenR2, action: 'snooze_10m' },
      { origin: null },
    );
    expect(replayStaleRes.status).toBe(200);
    expect(await replayStaleRes.json()).toEqual({ status: 'already_handled' });
  });

  it('reclaims a dispatching job strictly when claim_expires_at <= now (job lease reclaim)', async () => {
    const devA = await subscribeDevice(alice, 'job-lease-dev');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Job lease reclaim task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00', // 07:00Z
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await createRes.json()) as TaskDto;
    const [job] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task.id}
    `;

    // Simulate a worker crash mid-claim: job is 'dispatching' with 0 delivery rows and lease expiring at 07:02:00Z.
    await sql`
      UPDATE reminder_jobs
      SET status = 'dispatching', claimed_at = '2026-06-01T07:00:00Z', claim_expires_at = '2026-06-01T07:02:00Z'
      WHERE id = ${job!.id}
    `;

    // Before lease expiry (07:01:59Z): MUST NOT reclaim, MUST NOT create deliveries or send.
    currentInstant = Temporal.Instant.from('2026-06-01T07:01:59Z');
    const beforeExpiryTick = await scheduler.tick();
    expect(beforeExpiryTick.claimedJobs).toBe(0);
    expect(beforeExpiryTick.sentDeliveries).toBe(0);
    expect(pushServer.requests).toHaveLength(0);
    const deliveriesBefore = await sql<{ id: string }[]>`
      SELECT id FROM notification_deliveries WHERE job_id = ${job!.id}
    `;
    expect(deliveriesBefore).toHaveLength(0);

    // At lease expiry (07:02:00Z): MUST reclaim, create delivery, send once, and finalize job as 'done'.
    currentInstant = Temporal.Instant.from('2026-06-01T07:02:00Z');
    const atExpiryTick = await scheduler.tick();
    expect(atExpiryTick.claimedJobs).toBe(1);
    expect(atExpiryTick.sentDeliveries).toBe(1);
    expect(pushServer.requests).toHaveLength(1);

    const [jobAfter] = await sql<
      { status: string; claimed_at: Date | null; claim_expires_at: Date | null }[]
    >`
      SELECT status, claimed_at, claim_expires_at FROM reminder_jobs WHERE id = ${job!.id}
    `;
    expect(jobAfter?.status).toBe('done');
    expect(jobAfter?.claimed_at?.toISOString()).toBe('2026-06-01T07:02:00.000Z');
    expect(jobAfter?.claim_expires_at).toBeNull();
    const deliveriesAfter = await sql<{ subscription_id: string; status: string }[]>`
      SELECT subscription_id, status FROM notification_deliveries WHERE job_id = ${job!.id}
    `;
    expect(deliveriesAfter).toEqual([{ subscription_id: devA.id, status: 'accepted' }]);
  });
});
