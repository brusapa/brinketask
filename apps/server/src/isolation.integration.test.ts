import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  CompletedViewResponse,
  FolderDto,
  ListDto,
  Next7ViewResponse,
  PushSubscriptionDto,
  SearchResponse,
  TagDto,
  TaskDto,
  TodayViewResponse,
  TomorrowViewResponse,
} from '@brinketask/core';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { LOGIN_BINDING_COOKIE, SESSION_COOKIE } from './auth/cookies.js';
import { saveLoginState } from './auth/login-states.js';
import { OidcProvider } from './auth/oidc.js';
import { createSession } from './auth/sessions.js';
import { hashToken, randomToken } from './auth/tokens.js';
import { upsertUserOnLogin } from './auth/users.js';
import { migrationsFolder } from './config.js';
import { createDb, createSql } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { notificationDeliveries } from './db/schema.js';
import { uuidv7 } from './db/uuid.js';
import { createLogger } from './logger.js';
import { issueActionTokenInTx } from './push/action-tokens.js';
import type { PushProvider, PushSendResult, PushSubscriptionTarget } from './push/provider.js';
import { instantToDbTimestamp } from './tasks/clock.js';
import { startFakeIdp, type FakeIdp } from './test/fake-idp.js';
import {
  createLoopbackTestOutboundPolicy,
  generateFakeDeviceKeys,
  generateTestVapidConfig,
} from './test/fake-push-provider.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';
const ALICE_SECRET = 'ALICE_CONFIDENTIAL_SENTINEL_9472';

interface TestUser {
  readonly id: string;
  readonly cookie: string;
  readonly inboxId: string;
  readonly email: string;
}

interface IsolationFixture {
  readonly alice: TestUser;
  readonly bob: TestUser;
  readonly bobSecondaryCookie: string;
  readonly aliceFolder: FolderDto;
  readonly aliceList: ListDto;
  readonly aliceTag: TagDto;
  readonly aliceOpenTask: TaskDto;
  readonly aliceSubtask: TaskDto;
  readonly aliceOverdueTask: TaskDto;
  readonly aliceNext7Task: TaskDto;
  readonly aliceRecurringTask: TaskDto;
  readonly aliceCompletedTask: TaskDto;
  readonly aliceCompletionId: string;
  readonly aliceCompletedCursor: string;
  readonly aliceSearchCursor: string;
  readonly aliceDeletedTask: TaskDto;
  readonly aliceDeletedVersion: number;
  readonly aliceChecklistItemId: string;
  readonly aliceReminderId: string;
  readonly aliceFiredJobId: string;
  readonly aliceActionToken: string;
  readonly alicePendingOidcState: string;
  readonly aliceSub: PushSubscriptionDto;
  readonly aliceSubEndpoint: string;
  readonly bobList: ListDto;
  readonly bobTask: TaskDto;
  readonly bobChecklistItemId: string;
  readonly bobReminderId: string;
  readonly forbiddenLeaks: readonly string[];
}

interface IsolationCase {
  /** Exact route key `${METHOD} ${path}` as registered on Hono's `app.routes`. */
  readonly route: string;
  readonly run: (ctx: {
    readonly fixture: IsolationFixture;
    readonly request: (
      method: string,
      path: string,
      options?: { readonly cookie?: string | null; readonly body?: unknown },
    ) => Promise<{ readonly status: number; readonly text: string; readonly json: unknown }>;
    readonly pushSends: PushSubscriptionTarget[];
  }) => Promise<void>;
}

/**
 * Extracts every concrete HTTP route (`METHOD /path`) from a Hono app and verifies that the
 * remaining wildcard/middleware entries match the expected catch-all set so no route can slip
 * past the isolation audit via `app.all('/api/v1/...')`.
 */
function enumerateAppRoutes(app: {
  readonly routes: readonly { method: string; path: string }[];
}): {
  readonly concreteRoutes: string[];
  readonly wildcardRoutes: string[];
} {
  const concrete = new Set<string>();
  const wildcards = new Set<string>();
  for (const r of app.routes) {
    const key = `${r.method.toUpperCase()} ${r.path}`;
    if (r.method.toUpperCase() === 'ALL' || r.path.includes('*')) {
      wildcards.add(key);
    } else {
      concrete.add(key);
    }
  }
  return {
    concreteRoutes: [...concrete].sort(),
    wildcardRoutes: [...wildcards].sort(),
  };
}

describe('two-user isolation router enumeration helper (unit)', () => {
  it('flags any newly registered route missing from the isolation table', () => {
    const router = new Hono();
    router.get('/api/v1/existing', (c) => c.json({ ok: true }));
    router.post('/api/v1/untested-new-route', (c) => c.json({ ok: true }));

    const { concreteRoutes } = enumerateAppRoutes(router);
    const covered = new Set(['GET /api/v1/existing']);
    const missing = concreteRoutes.filter((r) => !covered.has(r));
    expect(missing).toEqual(['POST /api/v1/untested-new-route']);
  });
});

describe.skipIf(!databaseUrl)('two-user isolation audit across every registered route', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-isolation-'));
  const vapid = generateTestVapidConfig('mailto:isolation-test@example.com');
  const outboundPolicy = createLoopbackTestOutboundPolicy();

  let currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

  const recordedPushSends: PushSubscriptionTarget[] = [];
  const fakePushProvider: PushProvider = {
    platform: 'webpush',
    send(subscription): Promise<PushSendResult> {
      recordedPushSends.push(subscription);
      return Promise.resolve({ outcome: 'accepted', statusCode: 201 });
    },
  };

  let app: ReturnType<typeof createApp>;
  let idp: FakeIdp;

  async function seedUser(subject: string, timeZone: string): Promise<TestUser> {
    const email = `${subject}@example.com`;
    const { userId } = await db.transaction((tx) =>
      upsertUserOnLogin(
        tx,
        {
          issuer: 'https://idp.example',
          subject,
          email,
          displayName: subject === 'alice-iso' ? `Alice ${ALICE_SECRET}` : 'Bob User',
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
      email,
    };
  }

  async function rawRequest(
    method: string,
    path: string,
    options: { readonly cookie?: string | null; readonly body?: unknown } = {},
  ): Promise<{ readonly status: number; readonly text: string; readonly json: unknown }> {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.Cookie = options.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      headers.Origin = PUBLIC_URL;
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await app.fetch(
      new Request(`${PUBLIC_URL}${path}`, {
        method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      }),
    );
    const text = await res.text();
    let json: unknown;
    try {
      json = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, text, json };
  }

  function assertNoAliceLeak(text: string, forbiddenLeaks: readonly string[], context: string) {
    for (const secret of forbiddenLeaks) {
      expect(text, `leaked Alice data (${context})`).not.toContain(secret);
    }
  }

  async function seedFixture(): Promise<IsolationFixture> {
    const alice = await seedUser('alice-iso', 'Europe/Madrid');
    const bob = await seedUser('bob-iso', 'America/New_York');
    const bobSecondSession = await createSession(db, {
      userId: bob.id,
      now: nowDate(),
      userAgent: 'vitest-secondary',
      ip: '192.0.2.31',
    });
    const bobSecondaryCookie = `${SESSION_COOKIE}=${bobSecondSession.token}`;

    const asAlice = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await rawRequest(method, `/api/v1${path}`, { cookie: alice.cookie, body });
      expect(res.status, `seed Alice ${method} ${path} failed: ${res.text}`).toBeGreaterThanOrEqual(
        200,
      );
      expect(res.status, `seed Alice ${method} ${path} failed: ${res.text}`).toBeLessThan(300);
      return res.json as T;
    };

    const asBob = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
      const res = await rawRequest(method, `/api/v1${path}`, { cookie: bob.cookie, body });
      expect(res.status, `seed Bob ${method} ${path} failed: ${res.text}`).toBeGreaterThanOrEqual(
        200,
      );
      expect(res.status, `seed Bob ${method} ${path} failed: ${res.text}`).toBeLessThan(300);
      return res.json as T;
    };

    // --- Alice's complete dataset ---
    const aliceFolder = await asAlice<FolderDto>('POST', '/folders', {
      name: `Alice Folder ${ALICE_SECRET}`,
    });
    const aliceList = await asAlice<ListDto>('POST', '/lists', {
      name: `Alice List ${ALICE_SECRET}`,
      folderId: aliceFolder.id,
      color: '#2563eb',
    });
    const aliceTag = await asAlice<TagDto>('POST', '/tags', {
      name: 'shared-tag-name',
      color: '#dc2626',
    });

    // Open task due today with checklist, reminder, tag, and subtask due tomorrow.
    const aliceOpenTask = await asAlice<TaskDto>('POST', '/tasks', {
      listId: aliceList.id,
      title: `Alice Open Task ${ALICE_SECRET}`,
      description: `Confidential note ${ALICE_SECRET}`,
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '15:00',
      tagIds: [aliceTag.id],
      checklist: [{ text: `Alice checklist ${ALICE_SECRET}` }],
      reminders: [{ kind: 'offset', offsetMinutes: 15 }],
    });
    const aliceChecklistItemId = aliceOpenTask.checklist[0]!.id;
    const aliceReminderId = aliceOpenTask.reminders[0]!.id;

    const aliceSubtask = await asAlice<TaskDto>('POST', '/tasks', {
      parentId: aliceOpenTask.id,
      title: `Alice Subtask Tomorrow ${ALICE_SECRET}`,
      dateKind: 'allday',
      dueDate: '2026-06-11',
    });

    // Overdue task (floating datetime, pending job) and Next7 task.
    const aliceOverdueTask = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Overdue ${ALICE_SECRET}`,
      dateKind: 'datetime',
      dueDate: '2026-06-09',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const aliceNext7Task = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Next7 ${ALICE_SECRET}`,
      dateKind: 'allday',
      dueDate: '2026-06-13',
    });

    // Recurring task (for /skip probe).
    const aliceRecurringTask = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Recurring ${ALICE_SECRET}`,
      dateKind: 'allday',
      dueDate: '2026-06-10',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });

    // Completed tasks (2 completions so Alice has a real pagination cursor on /views/completed).
    const aliceCompletedTask = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Completed ${ALICE_SECRET}`,
    });
    const comp1 = await asAlice<{ completion: { id: string } }>(
      'POST',
      `/tasks/${aliceCompletedTask.id}/complete`,
      { version: aliceCompletedTask.version },
    );
    const aliceCompletedTask2 = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Completed 2 ${ALICE_SECRET}`,
    });
    await asAlice('POST', `/tasks/${aliceCompletedTask2.id}/complete`, {
      version: aliceCompletedTask2.version,
    });

    const aliceCompletedPage = await asAlice<CompletedViewResponse>(
      'GET',
      '/views/completed?limit=1',
    );
    expect(aliceCompletedPage.nextCursor).not.toBeNull();

    const aliceSearchPage = await asAlice<SearchResponse>(
      'GET',
      `/search?q=${encodeURIComponent(ALICE_SECRET)}&limit=1`,
    );
    expect(aliceSearchPage.nextCursor).not.toBeNull();

    // Soft-deleted task within undo window (for /restore probe).
    const aliceDeletedTask = await asAlice<TaskDto>('POST', '/tasks', {
      listId: alice.inboxId,
      title: `Alice Deleted ${ALICE_SECRET}`,
    });
    const delRes = await asAlice<{ version: number }>('DELETE', `/tasks/${aliceDeletedTask.id}`);

    // Active push subscription for Alice + fired reminder job + delivery + single-use action token.
    const aliceKeys = generateFakeDeviceKeys();
    const aliceSubEndpoint = `https://127.0.0.1:1/push/alice-${uuidv7()}`;
    const subRes = await asAlice<{ subscription: PushSubscriptionDto }>(
      'POST',
      '/push/subscriptions',
      {
        endpoint: aliceSubEndpoint,
        keys: { p256dh: aliceKeys.p256dh, auth: aliceKeys.auth },
        deviceLabel: `Alice Phone ${ALICE_SECRET}`,
      },
    );
    const [firedJob] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${aliceOpenTask.id} LIMIT 1
    `;
    const aliceFiredJobId = firedJob!.id;
    await sql`UPDATE reminder_jobs SET status = 'done' WHERE id = ${aliceFiredJobId}`;
    const deliveryId = uuidv7();
    await db.insert(notificationDeliveries).values({
      id: deliveryId,
      jobId: aliceFiredJobId,
      subscriptionId: subRes.subscription.id,
      status: 'accepted',
      attempts: 1,
      sentAt: nowDate(),
      statusCode: 201,
      tag: `reminder:${aliceFiredJobId}`,
    });
    const aliceActionToken = await db.transaction((tx) =>
      issueActionTokenInTx(tx, {
        userId: alice.id,
        jobId: aliceFiredJobId,
        deliveryId,
        taskVersion: aliceOpenTask.version,
        now: nowInstant(),
      }),
    );

    const alicePendingOidcState = `alice-oidc-state-${uuidv7()}`;
    await saveLoginState(
      db,
      {
        state: alicePendingOidcState,
        browserBindingHash: hashToken(randomToken()),
        nonce: 'alice-nonce',
        pkceVerifier: `alice-verifier-${ALICE_SECRET}`,
        redirectTo: '/',
      },
      nowDate(),
    );

    // --- Bob's baseline entities (for cross-reference probes, dated far away from smart lists) ---
    const bobList = await asBob<ListDto>('POST', '/lists', { name: 'Bob Own List' });
    const bobTask = await asBob<TaskDto>('POST', '/tasks', {
      listId: bobList.id,
      title: 'Bob Own Task',
      dateKind: 'datetime',
      dueDate: '2027-01-15',
      dueTime: '12:00',
      checklist: [{ text: 'Bob own item' }],
      reminders: [{ kind: 'offset', offsetMinutes: 10 }],
    });

    const forbiddenLeaks = [
      ALICE_SECRET,
      alice.id,
      alice.email,
      alice.inboxId,
      aliceFolder.id,
      aliceList.id,
      aliceTag.id,
      aliceOpenTask.id,
      aliceSubtask.id,
      aliceOverdueTask.id,
      aliceNext7Task.id,
      aliceRecurringTask.id,
      aliceCompletedTask.id,
      comp1.completion.id,
      aliceDeletedTask.id,
      aliceChecklistItemId,
      aliceReminderId,
      aliceFiredJobId,
      subRes.subscription.id,
    ];

    return {
      alice,
      bob,
      bobSecondaryCookie,
      aliceFolder,
      aliceList,
      aliceTag,
      aliceOpenTask,
      aliceSubtask,
      aliceOverdueTask,
      aliceNext7Task,
      aliceRecurringTask,
      aliceCompletedTask,
      aliceCompletionId: comp1.completion.id,
      aliceCompletedCursor: aliceCompletedPage.nextCursor!,
      aliceSearchCursor: aliceSearchPage.nextCursor!,
      aliceDeletedTask,
      aliceDeletedVersion: delRes.version,
      aliceChecklistItemId,
      aliceReminderId,
      aliceFiredJobId,
      aliceActionToken,
      alicePendingOidcState,
      aliceSub: subRes.subscription,
      aliceSubEndpoint,
      bobList,
      bobTask,
      bobChecklistItemId: bobTask.checklist[0]!.id,
      bobReminderId: bobTask.reminders[0]!.id,
      forbiddenLeaks,
    };
  }

  /**
   * Exhaustive table covering EVERY concrete route registered in `createApp`.
   * Adding a new route anywhere in the app without adding a case here fails the test.
   */
  const ROUTE_ISOLATION_TABLE: readonly IsolationCase[] = [
    // --- Health & Auth ---
    {
      route: 'GET /livez',
      run: async ({ request }) => {
        const res = await request('GET', '/livez');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ status: 'ok' });
      },
    },
    {
      route: 'GET /healthz',
      run: async ({ request }) => {
        const res = await request('GET', '/healthz');
        expect(res.status).toBe(200);
        expect(res.json).toMatchObject({ status: 'ok' });
      },
    },
    {
      route: 'GET /auth/login',
      run: async ({ request }) => {
        const res = await request('GET', '/auth/login');
        expect(res.status).toBe(302);
      },
    },
    {
      route: 'GET /auth/callback',
      run: async ({ fixture, request }) => {
        // Bob attempting to consume Alice's pending OIDC login state with Bob's own browser
        // binding cookie must get 400 and leave Alice's login state unconsumed.
        const bobBinding = randomToken();
        const res = await request(
          'GET',
          `/auth/callback?state=${encodeURIComponent(fixture.alicePendingOidcState)}&code=forged`,
          { cookie: `${fixture.bob.cookie}; ${LOGIN_BINDING_COOKIE}=${bobBinding}` },
        );
        expect(res.status).toBe(400);
        const [stillPending] = await sql<{ state: string }[]>`
          SELECT state FROM oidc_login_states WHERE state = ${fixture.alicePendingOidcState}
        `;
        expect(stillPending?.state).toBe(fixture.alicePendingOidcState);
      },
    },
    {
      route: 'POST /auth/logout',
      run: async ({ fixture, request }) => {
        const res = await request('POST', '/auth/logout', { cookie: fixture.bobSecondaryCookie });
        expect(res.status).toBe(204);
        // Alice's session must remain active after Bob logs out.
        const aliceMe = await rawRequest('GET', '/api/v1/me', { cookie: fixture.alice.cookie });
        expect(aliceMe.status).toBe(200);
        expect((aliceMe.json as { id: string }).id).toBe(fixture.alice.id);
      },
    },

    // --- Meta & Profile ---
    {
      route: 'GET /api/v1/meta',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/meta');
        expect(res.status).toBe(200);
        expect(res.json).toMatchObject({ name: 'BrinkeTask' });
      },
    },
    {
      route: 'GET /api/v1/me',
      run: async ({ fixture, request }) => {
        const res = await request('GET', '/api/v1/me');
        expect(res.status).toBe(200);
        expect((res.json as { id: string; email: string }).id).toBe(fixture.bob.id);
        expect((res.json as { id: string; email: string }).email).toBe(fixture.bob.email);
      },
    },
    {
      route: 'PATCH /api/v1/me',
      run: async ({ fixture, request }) => {
        const [aliceJobBefore] = await sql<{ fire_at: Date }[]>`
          SELECT fire_at FROM reminder_jobs
          WHERE task_id = ${fixture.aliceOverdueTask.id} AND status = 'pending'
          LIMIT 1
        `;
        const res = await request('PATCH', '/api/v1/me', { body: { timeZone: 'Asia/Tokyo' } });
        expect(res.status).toBe(200);
        expect((res.json as { timeZone: string }).timeZone).toBe('Asia/Tokyo');

        const [aliceUser] = await sql<{ time_zone: string }[]>`
          SELECT time_zone FROM users WHERE id = ${fixture.alice.id}
        `;
        expect(aliceUser?.time_zone).toBe('Europe/Madrid');
        const [aliceJobAfter] = await sql<{ fire_at: Date }[]>`
          SELECT fire_at FROM reminder_jobs
          WHERE task_id = ${fixture.aliceOverdueTask.id} AND status = 'pending'
          LIMIT 1
        `;
        expect(aliceJobAfter?.fire_at.getTime()).toBe(aliceJobBefore?.fire_at.getTime());
      },
    },

    // --- Folders ---
    {
      route: 'GET /api/v1/folders',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/folders');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ folders: [] });
      },
    },
    {
      route: 'POST /api/v1/folders',
      run: async ({ fixture, request }) => {
        const res = await request('POST', '/api/v1/folders', {
          body: { id: fixture.aliceFolder.id, name: 'Collision probe' },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'PATCH /api/v1/folders/:id',
      run: async ({ fixture, request }) => {
        const res = await request('PATCH', `/api/v1/folders/${fixture.aliceFolder.id}`, {
          body: { version: fixture.aliceFolder.version, name: 'Hijacked' },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/folders/:id',
      run: async ({ fixture, request }) => {
        const res = await request('DELETE', `/api/v1/folders/${fixture.aliceFolder.id}?version=99`);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },

    // --- Lists ---
    {
      route: 'GET /api/v1/lists',
      run: async ({ fixture, request }) => {
        const res = await request('GET', '/api/v1/lists');
        expect(res.status).toBe(200);
        const ids = (res.json as { lists: ListDto[] }).lists.map((l) => l.id);
        expect(ids.sort()).toEqual([fixture.bob.inboxId, fixture.bobList.id].sort());
      },
    },
    {
      route: 'POST /api/v1/lists',
      run: async ({ fixture, request }) => {
        const idProbe = await request('POST', '/api/v1/lists', {
          body: { id: fixture.aliceList.id, name: 'ID probe' },
        });
        expect(idProbe.status).toBe(404);
        expect(idProbe.json).toEqual({ error: 'not_found' });

        const folderProbe = await request('POST', '/api/v1/lists', {
          body: { name: 'Folder probe', folderId: fixture.aliceFolder.id },
        });
        expect(folderProbe.status).toBe(404);
        expect(folderProbe.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'PATCH /api/v1/lists/:id',
      run: async ({ fixture, request }) => {
        const foreignList = await request('PATCH', `/api/v1/lists/${fixture.aliceList.id}`, {
          body: { version: fixture.aliceList.version, name: 'Hijacked' },
        });
        expect(foreignList.status).toBe(404);
        expect(foreignList.json).toEqual({ error: 'not_found' });

        // Foreign Inbox must return 404 (never 400 inbox_immutable).
        const foreignInbox = await request('PATCH', `/api/v1/lists/${fixture.alice.inboxId}`, {
          body: { version: 1, name: 'Hijacked inbox' },
        });
        expect(foreignInbox.status).toBe(404);
        expect(foreignInbox.json).toEqual({ error: 'not_found' });

        // Moving Bob's own list into Alice's folder must return 404.
        const crossFolder = await request('PATCH', `/api/v1/lists/${fixture.bobList.id}`, {
          body: { version: fixture.bobList.version, folderId: fixture.aliceFolder.id },
        });
        expect(crossFolder.status).toBe(404);
        expect(crossFolder.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/lists/:id',
      run: async ({ fixture, request }) => {
        const foreignList = await request('DELETE', `/api/v1/lists/${fixture.aliceList.id}`);
        expect(foreignList.status).toBe(404);
        expect(foreignList.json).toEqual({ error: 'not_found' });

        // Foreign Inbox must return 404 (never 400 inbox_immutable).
        const foreignInbox = await request('DELETE', `/api/v1/lists/${fixture.alice.inboxId}`);
        expect(foreignInbox.status).toBe(404);
        expect(foreignInbox.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'GET /api/v1/lists/:id/tasks',
      run: async ({ fixture, request }) => {
        for (const listId of [fixture.aliceList.id, fixture.alice.inboxId]) {
          const res = await request('GET', `/api/v1/lists/${listId}/tasks`);
          expect(res.status).toBe(404);
          expect(res.json).toEqual({ error: 'not_found' });
        }
      },
    },

    // --- Tags ---
    {
      route: 'GET /api/v1/tags',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/tags');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ tags: [] });
      },
    },
    {
      route: 'POST /api/v1/tags',
      run: async ({ fixture, request }) => {
        const idProbe = await request('POST', '/api/v1/tags', {
          body: { id: fixture.aliceTag.id, name: 'id-probe' },
        });
        expect(idProbe.status).toBe(404);
        expect(idProbe.json).toEqual({ error: 'not_found' });

        // Creating a tag with the exact same name as Alice's must succeed (never 409 tag_name_conflict).
        const sameName = await request('POST', '/api/v1/tags', {
          body: { name: fixture.aliceTag.name },
        });
        expect(sameName.status).toBe(201);
        const createdTag = sameName.json as TagDto;
        expect(createdTag.id).not.toBe(fixture.aliceTag.id);
        // Clean up Bob's temporary tag so later assertions see clean state.
        expect((await request('DELETE', `/api/v1/tags/${createdTag.id}`)).status).toBe(200);
      },
    },
    {
      route: 'PATCH /api/v1/tags/:id',
      run: async ({ fixture, request }) => {
        const res = await request('PATCH', `/api/v1/tags/${fixture.aliceTag.id}`, {
          body: { version: fixture.aliceTag.version, name: 'hijacked' },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/tags/:id',
      run: async ({ fixture, request }) => {
        const res = await request('DELETE', `/api/v1/tags/${fixture.aliceTag.id}`);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'GET /api/v1/tags/:id/tasks',
      run: async ({ fixture, request }) => {
        const res = await request('GET', `/api/v1/tags/${fixture.aliceTag.id}/tasks`);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },

    // --- Smart list views & Search ---
    {
      route: 'GET /api/v1/views/today',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/views/today');
        expect(res.status).toBe(200);
        expect(res.json as TodayViewResponse).toEqual({ overdue: [], today: [] });
      },
    },
    {
      route: 'GET /api/v1/views/tomorrow',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/views/tomorrow');
        expect(res.status).toBe(200);
        expect(res.json as TomorrowViewResponse).toEqual({ tasks: [] });
      },
    },
    {
      route: 'GET /api/v1/views/next7',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/views/next7');
        expect(res.status).toBe(200);
        const body = res.json as Next7ViewResponse;
        expect(body.days).toHaveLength(7);
        expect(body.days.every((d) => d.tasks.length === 0)).toBe(true);
      },
    },
    {
      route: 'GET /api/v1/views/completed',
      run: async ({ fixture, request }) => {
        const plain = await request('GET', '/api/v1/views/completed');
        expect(plain.status).toBe(200);
        expect(plain.json as CompletedViewResponse).toEqual({ items: [], nextCursor: null });

        const withAliceCursor = await request(
          'GET',
          `/api/v1/views/completed?cursor=${encodeURIComponent(fixture.aliceCompletedCursor)}`,
        );
        expect(withAliceCursor.status).toBe(200);
        expect(withAliceCursor.json as CompletedViewResponse).toEqual({
          items: [],
          nextCursor: null,
        });
      },
    },
    {
      route: 'GET /api/v1/search',
      run: async ({ fixture, request }) => {
        const byMarker = await request(
          'GET',
          `/api/v1/search?q=${encodeURIComponent(ALICE_SECRET)}`,
        );
        expect(byMarker.status).toBe(200);
        expect(byMarker.json as SearchResponse).toEqual({ items: [], nextCursor: null });

        const byChecklist = await request(
          'GET',
          `/api/v1/search?q=${encodeURIComponent(`Alice checklist ${ALICE_SECRET}`)}`,
        );
        expect(byChecklist.status).toBe(200);
        expect(byChecklist.json as SearchResponse).toEqual({ items: [], nextCursor: null });

        const withAliceCursor = await request(
          'GET',
          `/api/v1/search?q=${encodeURIComponent(ALICE_SECRET)}&cursor=${encodeURIComponent(fixture.aliceSearchCursor)}`,
        );
        expect(withAliceCursor.status).toBe(200);
        expect(withAliceCursor.json as SearchResponse).toEqual({ items: [], nextCursor: null });
      },
    },

    // --- Tasks, completion, skip, undo, restore ---
    {
      route: 'POST /api/v1/tasks',
      run: async ({ fixture, request }) => {
        const probes: unknown[] = [
          { listId: fixture.aliceList.id, title: 'Foreign list' },
          { parentId: fixture.aliceOpenTask.id, title: 'Foreign parent' },
          { listId: fixture.bob.inboxId, title: 'Foreign tag', tagIds: [fixture.aliceTag.id] },
          { id: fixture.aliceOpenTask.id, listId: fixture.bob.inboxId, title: 'Foreign task id' },
          {
            listId: fixture.bob.inboxId,
            title: 'Foreign inline checklist id',
            checklist: [{ id: fixture.aliceChecklistItemId, text: 'probe' }],
          },
          {
            listId: fixture.bob.inboxId,
            title: 'Foreign inline reminder id',
            dateKind: 'datetime',
            dueDate: '2027-02-01',
            dueTime: '09:00',
            reminders: [{ id: fixture.aliceReminderId, kind: 'offset', offsetMinutes: 5 }],
          },
        ];
        for (const body of probes) {
          const res = await request('POST', '/api/v1/tasks', { body });
          expect(res.status).toBe(404);
          expect(res.json).toEqual({ error: 'not_found' });
        }
      },
    },
    {
      route: 'GET /api/v1/tasks/:id',
      run: async ({ fixture, request }) => {
        for (const id of [
          fixture.aliceOpenTask.id,
          fixture.aliceSubtask.id,
          fixture.aliceDeletedTask.id,
        ]) {
          const res = await request('GET', `/api/v1/tasks/${id}`);
          expect(res.status).toBe(404);
          expect(res.json).toEqual({ error: 'not_found' });
        }
      },
    },
    {
      route: 'PATCH /api/v1/tasks/:id',
      run: async ({ fixture, request }) => {
        const foreignTask = await request('PATCH', `/api/v1/tasks/${fixture.aliceOpenTask.id}`, {
          body: { version: fixture.aliceOpenTask.version, title: 'Hijacked' },
        });
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const moveToForeignList = await request('PATCH', `/api/v1/tasks/${fixture.bobTask.id}`, {
          body: { version: fixture.bobTask.version, listId: fixture.aliceList.id },
        });
        expect(moveToForeignList.status).toBe(404);
        expect(moveToForeignList.json).toEqual({ error: 'not_found' });

        const attachForeignTag = await request('PATCH', `/api/v1/tasks/${fixture.bobTask.id}`, {
          body: { version: fixture.bobTask.version, tagIds: [fixture.aliceTag.id] },
        });
        expect(attachForeignTag.status).toBe(404);
        expect(attachForeignTag.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/tasks/:id',
      run: async ({ fixture, request }) => {
        const res = await request('DELETE', `/api/v1/tasks/${fixture.aliceOpenTask.id}?version=99`);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/complete',
      run: async ({ fixture, request }) => {
        const res = await request('POST', `/api/v1/tasks/${fixture.aliceOpenTask.id}/complete`, {
          body: { version: fixture.aliceOpenTask.version },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/skip',
      run: async ({ fixture, request }) => {
        const res = await request('POST', `/api/v1/tasks/${fixture.aliceRecurringTask.id}/skip`, {
          body: { version: fixture.aliceRecurringTask.version },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/undo',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceCompletedTask.id}/undo`,
          { body: { completionId: fixture.aliceCompletionId } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const crossCompletion = await request('POST', `/api/v1/tasks/${fixture.bobTask.id}/undo`, {
          body: { completionId: fixture.aliceCompletionId },
        });
        expect(crossCompletion.status).toBe(404);
        expect(crossCompletion.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/restore',
      run: async ({ fixture, request }) => {
        const res = await request('POST', `/api/v1/tasks/${fixture.aliceDeletedTask.id}/restore`, {
          body: { version: fixture.aliceDeletedVersion },
        });
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },

    // --- Checklist items ---
    {
      route: 'POST /api/v1/tasks/:id/checklist',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/checklist`,
          { body: { text: 'Injected' } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const foreignItemId = await request(
          'POST',
          `/api/v1/tasks/${fixture.bobTask.id}/checklist`,
          { body: { id: fixture.aliceChecklistItemId, text: 'ID probe' } },
        );
        expect(foreignItemId.status).toBe(404);
        expect(foreignItemId.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/checklist/reorder',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/checklist/reorder`,
          { body: { itemIds: [fixture.aliceChecklistItemId] } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        // Passing Alice's item ID on Bob's own task must fail identically to an unknown UUID.
        const crossItem = await request(
          'POST',
          `/api/v1/tasks/${fixture.bobTask.id}/checklist/reorder`,
          { body: { itemIds: [fixture.aliceChecklistItemId] } },
        );
        expect(crossItem.status).toBe(400);
        expect(crossItem.json).toEqual({ error: 'invalid_item_ids' });
      },
    },
    {
      route: 'PATCH /api/v1/tasks/:id/checklist/:itemId',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'PATCH',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/checklist/${fixture.aliceChecklistItemId}`,
          { body: { version: 1, checked: true } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const crossItem = await request(
          'PATCH',
          `/api/v1/tasks/${fixture.bobTask.id}/checklist/${fixture.aliceChecklistItemId}`,
          { body: { version: 1, checked: true } },
        );
        expect(crossItem.status).toBe(404);
        expect(crossItem.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/tasks/:id/checklist/:itemId',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'DELETE',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/checklist/${fixture.aliceChecklistItemId}`,
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const crossItem = await request(
          'DELETE',
          `/api/v1/tasks/${fixture.bobTask.id}/checklist/${fixture.aliceChecklistItemId}`,
        );
        expect(crossItem.status).toBe(404);
        expect(crossItem.json).toEqual({ error: 'not_found' });
      },
    },

    // --- Reminders & Snooze ---
    {
      route: 'POST /api/v1/tasks/:id/reminders',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/reminders`,
          { body: { kind: 'offset', offsetMinutes: 5 } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const foreignRemId = await request(
          'POST',
          `/api/v1/tasks/${fixture.bobTask.id}/reminders`,
          { body: { id: fixture.aliceReminderId, kind: 'offset', offsetMinutes: 5 } },
        );
        expect(foreignRemId.status).toBe(404);
        expect(foreignRemId.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'PATCH /api/v1/tasks/:id/reminders/:reminderId',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'PATCH',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/reminders/${fixture.aliceReminderId}`,
          { body: { version: 1, kind: 'offset', offsetMinutes: 30 } },
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const crossRem = await request(
          'PATCH',
          `/api/v1/tasks/${fixture.bobTask.id}/reminders/${fixture.aliceReminderId}`,
          { body: { version: 1, kind: 'offset', offsetMinutes: 30 } },
        );
        expect(crossRem.status).toBe(404);
        expect(crossRem.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'DELETE /api/v1/tasks/:id/reminders/:reminderId',
      run: async ({ fixture, request }) => {
        const foreignTask = await request(
          'DELETE',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/reminders/${fixture.aliceReminderId}`,
        );
        expect(foreignTask.status).toBe(404);
        expect(foreignTask.json).toEqual({ error: 'not_found' });

        const crossRem = await request(
          'DELETE',
          `/api/v1/tasks/${fixture.bobTask.id}/reminders/${fixture.aliceReminderId}`,
        );
        expect(crossRem.status).toBe(404);
        expect(crossRem.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/tasks/:id/reminders/:reminderId/snooze',
      run: async ({ fixture, request }) => {
        const foreignNoJob = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/reminders/${fixture.aliceReminderId}/snooze`,
          { body: { preset: '10m' } },
        );
        expect(foreignNoJob.status).toBe(404);
        expect(foreignNoJob.json).toEqual({ error: 'not_found' });

        const foreignWithJob = await request(
          'POST',
          `/api/v1/tasks/${fixture.aliceOpenTask.id}/reminders/${fixture.aliceReminderId}/snooze`,
          { body: { preset: '10m', jobId: fixture.aliceFiredJobId } },
        );
        expect(foreignWithJob.status).toBe(404);
        expect(foreignWithJob.json).toEqual({ error: 'not_found' });

        const crossJob = await request(
          'POST',
          `/api/v1/tasks/${fixture.bobTask.id}/reminders/${fixture.bobReminderId}/snooze`,
          { body: { preset: '10m', jobId: fixture.aliceFiredJobId } },
        );
        expect(crossJob.status).toBe(404);
        expect(crossJob.json).toEqual({ error: 'not_found' });
      },
    },

    // --- Web Push & Notification Actions ---
    {
      route: 'GET /api/v1/push/config',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/push/config');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ configured: true, publicKey: vapid.publicKey });
      },
    },
    {
      route: 'GET /api/v1/push/subscriptions',
      run: async ({ request }) => {
        const res = await request('GET', '/api/v1/push/subscriptions');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({ subscriptions: [] });
      },
    },
    {
      route: 'POST /api/v1/push/subscriptions',
      run: async ({ fixture, request }) => {
        // Bob registering a shared browser endpoint previously held by an extra Alice subscription
        // must receive a brand-new subscription row with zero metadata from Alice's prior row.
        const sharedEndpoint = `https://127.0.0.1:1/push/shared-${uuidv7()}`;
        const aliceExtraKeys = generateFakeDeviceKeys();
        const aliceExtraRes = await rawRequest('POST', '/api/v1/push/subscriptions', {
          cookie: fixture.alice.cookie,
          body: {
            endpoint: sharedEndpoint,
            keys: { p256dh: aliceExtraKeys.p256dh, auth: aliceExtraKeys.auth },
            deviceLabel: `Alice Shared Device ${ALICE_SECRET}`,
          },
        });
        expect(aliceExtraRes.status).toBe(201);
        const aliceExtraId = (aliceExtraRes.json as { subscription: PushSubscriptionDto })
          .subscription.id;

        const bobKeys = generateFakeDeviceKeys();
        const bobRes = await request('POST', '/api/v1/push/subscriptions', {
          body: {
            endpoint: sharedEndpoint,
            keys: { p256dh: bobKeys.p256dh, auth: bobKeys.auth },
            deviceLabel: 'Bob Browser',
          },
        });
        expect(bobRes.status).toBe(201);
        const bobSub = (bobRes.json as { subscription: PushSubscriptionDto }).subscription;
        expect(bobSub.id).not.toBe(aliceExtraId);
        expect(bobSub.deviceLabel).toBe('Bob Browser');
        expect(bobRes.text).not.toContain(aliceExtraId);

        // Revoke Bob's subscription so POST /push/test runs with 0 active Bob subscriptions.
        expect((await request('DELETE', `/api/v1/push/subscriptions/${bobSub.id}`)).status).toBe(
          200,
        );
      },
    },
    {
      route: 'DELETE /api/v1/push/subscriptions/:id',
      run: async ({ fixture, request }) => {
        const res = await request('DELETE', `/api/v1/push/subscriptions/${fixture.aliceSub.id}`);
        expect(res.status).toBe(404);
        expect(res.json).toEqual({ error: 'not_found' });
      },
    },
    {
      route: 'POST /api/v1/push/test',
      run: async ({ fixture, request, pushSends }) => {
        pushSends.length = 0;
        const res = await request('POST', '/api/v1/push/test');
        expect(res.status).toBe(200);
        expect(res.json).toEqual({
          attempted: 0,
          accepted: 0,
          failed: 0,
          gone: 0,
          results: [],
        });
        expect(pushSends.filter((s) => s.endpoint === fixture.aliceSubEndpoint)).toHaveLength(0);
      },
    },
    {
      route: 'POST /api/v1/notification-actions',
      run: async ({ fixture, request }) => {
        // Bob authenticated with Bob's session cookie cannot act on Alice's action token.
        const res = await request('POST', '/api/v1/notification-actions', {
          body: { token: fixture.aliceActionToken, action: 'complete' },
        });
        expect(res.status).toBe(401);
        expect(res.json).toEqual({ error: 'invalid_token' });
      },
    },
  ];

  beforeAll(async () => {
    await runMigrations(databaseUrl!, migrationsFolder, logger);
    idp = await startFakeIdp();
    const oidc = new OidcProvider(
      {
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        redirectUri: `${PUBLIC_URL}/auth/callback`,
        allowedGroup: 'brinketask',
      },
      logger,
    );
    app = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.30',
        now: nowDate,
      },
      push: {
        vapidPublicKey: vapid.publicKey,
        provider: fakePushProvider,
        outboundPolicy,
      },
      nowInstant,
    });
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    recordedPushSends.length = 0;
    await sql`TRUNCATE users, oidc_login_states CASCADE`;
  });

  afterAll(async () => {
    await idp.close();
    await appSql.end();
    await sql.end();
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('enumerates every registered router endpoint and confirms complete table coverage', () => {
    const { concreteRoutes, wildcardRoutes } = enumerateAppRoutes(app);

    // Confirm no unexpected ALL/wildcard route bypasses the isolation table.
    expect(wildcardRoutes).toEqual(['ALL /*', 'ALL /api/*', 'ALL /api/v1/*', 'ALL /auth/*']);

    const tableRoutes = ROUTE_ISOLATION_TABLE.map((c) => c.route).sort();
    expect(new Set(tableRoutes).size).toBe(tableRoutes.length);
    expect(concreteRoutes).toEqual(tableRoutes);
  });

  it('prevents user B from reading, listing, mutating, searching, snoozing, acting on, or inferring user A data on every route', async () => {
    const fixture = await seedFixture();

    const snapshotAliceState = async () => {
      const [counts] = await sql<
        {
          folders: string;
          lists: string;
          tags: string;
          open_tasks: string;
          deleted_tasks: string;
          completed_tasks: string;
          checklist_items: string;
          reminders: string;
          unused_tokens: string;
          active_primary_sub: string;
          sessions: string;
          open_task_version: number;
          recurring_due_date: string;
        }[]
      >`
        SELECT
          (SELECT count(*)::text FROM folders WHERE owner_id = ${fixture.alice.id} AND deleted_at IS NULL) AS folders,
          (SELECT count(*)::text FROM lists WHERE owner_id = ${fixture.alice.id} AND deleted_at IS NULL) AS lists,
          (SELECT count(*)::text FROM tags WHERE owner_id = ${fixture.alice.id} AND deleted_at IS NULL) AS tags,
          (SELECT count(*)::text FROM tasks t JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ${fixture.alice.id} AND t.deleted_at IS NULL AND t.status = 'open') AS open_tasks,
          (SELECT count(*)::text FROM tasks t JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ${fixture.alice.id} AND t.deleted_at IS NOT NULL) AS deleted_tasks,
          (SELECT count(*)::text FROM tasks t JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ${fixture.alice.id} AND t.deleted_at IS NULL AND t.status = 'completed') AS completed_tasks,
          (SELECT count(*)::text FROM checklist_items ci JOIN tasks t ON t.id = ci.task_id JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ${fixture.alice.id} AND ci.deleted_at IS NULL) AS checklist_items,
          (SELECT count(*)::text FROM reminders r JOIN tasks t ON t.id = r.task_id JOIN lists l ON l.id = t.list_id WHERE l.owner_id = ${fixture.alice.id} AND r.deleted_at IS NULL) AS reminders,
          (SELECT count(*)::text FROM notification_action_tokens WHERE user_id = ${fixture.alice.id} AND used_at IS NULL) AS unused_tokens,
          (SELECT count(*)::text FROM push_subscriptions WHERE id = ${fixture.aliceSub.id} AND revoked_at IS NULL) AS active_primary_sub,
          (SELECT count(*)::text FROM sessions WHERE user_id = ${fixture.alice.id}) AS sessions,
          (SELECT version FROM tasks WHERE id = ${fixture.aliceOpenTask.id}) AS open_task_version,
          (SELECT due_date::text FROM tasks WHERE id = ${fixture.aliceRecurringTask.id}) AS recurring_due_date
      `;
      return counts!;
    };

    const beforeState = await snapshotAliceState();

    for (const testCase of ROUTE_ISOLATION_TABLE) {
      await testCase.run({
        fixture,
        pushSends: recordedPushSends,
        request: async (method, path, options) => {
          const cookie = options?.cookie === undefined ? fixture.bob.cookie : options.cookie;
          const res = await rawRequest(method, path, { cookie, body: options?.body });
          // Never 403-with-details on cross-user probes (403 is only for CSRF/group admission).
          expect(res.status, `unexpected 403 on ${testCase.route} (${method} ${path})`).not.toBe(
            403,
          );
          assertNoAliceLeak(
            res.text,
            fixture.forbiddenLeaks,
            `${testCase.route} -> ${method} ${path}`,
          );
          return res;
        },
      });
    }

    const afterState = await snapshotAliceState();
    expect(afterState).toEqual(beforeState);
  });
});
