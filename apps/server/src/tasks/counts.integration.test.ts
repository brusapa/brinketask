import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import {
  countsResponseSchema,
  listsResponseSchema,
  next7ViewResponseSchema,
  tagsResponseSchema,
  tagTasksResponseSchema,
  tasksResponseSchema,
  todayViewResponseSchema,
  tomorrowViewResponseSchema,
  type CountsResponse,
  type ListDto,
  type TagDto,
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
import { createLogger } from '../logger.js';
import { instantToDbTimestamp } from './clock.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  id: string;
  cookie: string;
  inboxId: string;
}

describe.skipIf(!databaseUrl)('GET /api/v1/counts sidebar counts (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-counts-api-'));

  // Fixed clock: 2026-06-01 12:00:00+02:00 (Europe/Madrid) = 2026-06-01T10:00:00Z
  let currentInstant = Temporal.Instant.from('2026-06-01T10:00:00Z');
  const nowInstant = () => currentInstant;
  const nowDate = () => instantToDbTimestamp(currentInstant);

  let app: ReturnType<typeof createApp>;
  let alice: TestUser;
  let bob: TestUser;

  function buildApp(customLogger = logger) {
    return createApp({
      logger: customLogger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc: undefined,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.21',
        now: nowDate,
      },
      nowInstant,
    });
  }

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
      ip: '192.0.2.21',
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
    targetApp = app,
  ): Promise<Response> {
    const headers: Record<string, string> = {};
    if (user) headers.cookie = user.cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      headers.origin = PUBLIC_URL;
    }
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    return Promise.resolve(targetApp.request(`/api/v1${path}`, init));
  }

  async function createListApi(user: TestUser, name: string, color?: string): Promise<ListDto> {
    const res = await apiRequest(user, 'POST', '/lists', {
      name,
      ...(color ? { color } : {}),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as ListDto;
  }

  async function createTagApi(user: TestUser, name: string, color?: string): Promise<TagDto> {
    const res = await apiRequest(user, 'POST', '/tags', {
      name,
      ...(color ? { color } : {}),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as TagDto;
  }

  async function createTaskApi(user: TestUser, body: Record<string, unknown>): Promise<TaskDto> {
    const res = await apiRequest(user, 'POST', '/tasks', body);
    expect(res.status).toBe(201);
    return (await res.json()) as TaskDto;
  }

  /**
   * Asserts exact 1-to-1 parity between `GET /api/v1/counts` and every corresponding existing
   * view/list/tag endpoint for `user` at the current fixed instant.
   */
  async function assertFullParity(user: TestUser, targetApp = app): Promise<CountsResponse> {
    const countsRes = await apiRequest(user, 'GET', '/counts', undefined, targetApp);
    expect(countsRes.status).toBe(200);
    expect(countsRes.headers.get('cache-control')).toBe('no-store');
    const counts = countsResponseSchema.parse(await countsRes.json());

    const [todayRes, tomorrowRes, next7Res, listsRes, tagsRes] = await Promise.all([
      apiRequest(user, 'GET', '/views/today', undefined, targetApp),
      apiRequest(user, 'GET', '/views/tomorrow', undefined, targetApp),
      apiRequest(user, 'GET', '/views/next7', undefined, targetApp),
      apiRequest(user, 'GET', '/lists', undefined, targetApp),
      apiRequest(user, 'GET', '/tags', undefined, targetApp),
    ]);
    expect(todayRes.status).toBe(200);
    expect(tomorrowRes.status).toBe(200);
    expect(next7Res.status).toBe(200);
    expect(listsRes.status).toBe(200);
    expect(tagsRes.status).toBe(200);

    const todayView = todayViewResponseSchema.parse(await todayRes.json());
    const tomorrowView = tomorrowViewResponseSchema.parse(await tomorrowRes.json());
    const next7View = next7ViewResponseSchema.parse(await next7Res.json());
    const { lists: visibleLists } = listsResponseSchema.parse(await listsRes.json());
    const { tags: visibleTags } = tagsResponseSchema.parse(await tagsRes.json());

    expect(counts.smart.today).toBe(todayView.overdue.length + todayView.today.length);
    expect(counts.smart.tomorrow).toBe(tomorrowView.tasks.length);
    expect(counts.smart.next7).toBe(next7View.days.reduce((sum, day) => sum + day.tasks.length, 0));

    const visibleListIds = visibleLists.map((l) => l.id).sort();
    expect(Object.keys(counts.lists).sort()).toEqual(visibleListIds);
    for (const list of visibleLists) {
      const res = await apiRequest(user, 'GET', `/lists/${list.id}/tasks`, undefined, targetApp);
      expect(res.status).toBe(200);
      const { tasks: listTasks } = tasksResponseSchema.parse(await res.json());
      expect(counts.lists[list.id]).toBe(listTasks.length);
    }
    expect(counts.smart.inbox).toBe(counts.lists[user.inboxId]);

    const visibleTagIds = visibleTags.map((t) => t.id).sort();
    expect(Object.keys(counts.tags).sort()).toEqual(visibleTagIds);
    for (const tag of visibleTags) {
      const res = await apiRequest(user, 'GET', `/tags/${tag.id}/tasks`, undefined, targetApp);
      expect(res.status).toBe(200);
      const { tasks: tagTasks } = tagTasksResponseSchema.parse(await res.json());
      expect(counts.tags[tag.id]).toBe(tagTasks.length);
    }

    return counts;
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl ?? '', migrationsFolder, logger);
  });

  afterAll(async () => {
    await sql.end({ timeout: 5 });
    await appSql.end({ timeout: 5 });
    rmSync(staticDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T10:00:00Z');
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members, tags, task_tags, tasks, checklist_items, task_completions, reminders, reminder_jobs, push_subscriptions, notification_deliveries, notification_action_tokens CASCADE`;
    app = buildApp();
    alice = await seedUser('alice', 'Europe/Madrid');
    bob = await seedUser('bob', 'Europe/Madrid');
  });

  it('returns 401 unauthenticated without a session', async () => {
    const res = await apiRequest(null, 'GET', '/counts');
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: 'unauthenticated' });
  });

  it('returns zero smart counts, zero Inbox list count, and empty tags for a fresh account', async () => {
    const counts = await assertFullParity(alice);
    expect(counts).toEqual({
      smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
      lists: { [alice.inboxId]: 0 },
      tags: {},
    });
  });

  it('matches every view, list, and tag endpoint across overdue/today/tomorrow/next7/undated, subtasks, deletions, and multi-user isolation', async () => {
    const workList = await createListApi(alice, 'Work', '#2563eb');
    const personalList = await createListApi(alice, 'Personal', '#16a34a');
    const emptyList = await createListApi(alice, 'Empty');
    const deletedList = await createListApi(alice, 'ToDelete');

    const urgentTag = await createTagApi(alice, 'urgent', '#ef4444');
    const homeTag = await createTagApi(alice, 'home', '#22c55e');
    const subTag = await createTagApi(alice, 'sub-tag', '#a855f7');
    const unusedTag = await createTagApi(alice, 'unused');
    const deletedTag = await createTagApi(alice, 'to-delete');

    // --- Inbox tasks ---
    const inboxParent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Inbox undated parent',
      tagIds: [urgentTag.id],
    });
    // Subtask under open Inbox parent: counts in tomorrow, next7, and subTag — NOT in Inbox/list.
    await createTaskApi(alice, {
      parentId: inboxParent.id,
      title: 'Inbox subtask due tomorrow',
      dateKind: 'allday',
      dueDate: '2026-06-02',
      tagIds: [subTag.id],
    });
    // Overdue all-day task in Inbox (2026-05-30): counts in today & inbox & urgentTag — NOT in next7.
    await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Inbox overdue allday',
      dateKind: 'allday',
      dueDate: '2026-05-30',
      tagIds: [urgentTag.id],
    });
    // Timed task earlier today (09:00 Madrid < 12:00 Madrid): overdue AND civilDay=today -> counts in BOTH today & next7!
    await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Inbox earlier today',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00:00',
    });
    // Completed task in Inbox: excluded from all open counts.
    const inboxCompleted = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Inbox completed',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [urgentTag.id],
    });
    expect(
      (
        await apiRequest(alice, 'POST', `/tasks/${inboxCompleted.id}/complete`, {
          version: inboxCompleted.version,
        })
      ).status,
    ).toBe(200);
    // Soft-deleted task in Inbox: excluded from all open counts.
    const inboxDeleted = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Inbox deleted',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [urgentTag.id],
    });
    expect((await apiRequest(alice, 'DELETE', `/tasks/${inboxDeleted.id}`)).status).toBe(200);

    // --- Work tasks ---
    // Today all-day
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work today',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [urgentTag.id],
    });
    // Tomorrow timed
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work tomorrow timed',
      dateKind: 'datetime',
      dueDate: '2026-06-02',
      dueTime: '15:00:00',
    });
    // Next 7 Days mid-week (day + 3)
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work next7 mid',
      dateKind: 'allday',
      dueDate: '2026-06-04',
      tagIds: [homeTag.id],
    });
    // Next 7 Days upper boundary (day + 6, inclusive)
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work next7 boundary',
      dateKind: 'allday',
      dueDate: '2026-06-07',
    });
    // Outside Next 7 Days (day + 7): counts in Work list only
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work beyond next7',
      dateKind: 'allday',
      dueDate: '2026-06-08',
    });
    // Recurring task due today: counts once for its current open occurrence
    await createTaskApi(alice, {
      listId: workList.id,
      title: 'Work daily recurring',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });
    // Completed non-recurring parent (completeSubtasks: false) with an open dated+tagged subtask:
    // parent is excluded, but the open subtask still counts in today, next7, and subTag (not Work list).
    const completedParent = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Completed parent with open child',
      dateKind: 'allday',
      dueDate: '2026-06-01',
    });
    await createTaskApi(alice, {
      parentId: completedParent.id,
      title: 'Open subtask of completed parent',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [subTag.id],
    });
    expect(
      (
        await apiRequest(alice, 'POST', `/tasks/${completedParent.id}/complete`, {
          version: completedParent.version,
          completeSubtasks: false,
        })
      ).status,
    ).toBe(200);

    // --- Personal tasks ---
    await createTaskApi(alice, {
      listId: personalList.id,
      title: 'Personal undated',
      tagIds: [homeTag.id],
    });
    // Deleted parent whose subtask is cascade-deleted
    const deletedParent = await createTaskApi(alice, {
      listId: personalList.id,
      title: 'Deleted parent',
      dateKind: 'allday',
      dueDate: '2026-06-01',
    });
    await createTaskApi(alice, {
      parentId: deletedParent.id,
      title: 'Cascade-deleted subtask',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [subTag.id],
    });
    expect((await apiRequest(alice, 'DELETE', `/tasks/${deletedParent.id}`)).status).toBe(200);

    // Orphaned open subtask whose parent is soft-deleted directly in DB (defensive parity check with hydrateViewTasks)
    const orphanParent = await createTaskApi(alice, {
      listId: personalList.id,
      title: 'Orphaned parent',
    });
    await createTaskApi(alice, {
      parentId: orphanParent.id,
      title: 'Orphaned subtask',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [subTag.id],
    });
    await sql`UPDATE tasks SET deleted_at = ${nowDate()} WHERE id = ${orphanParent.id}`;

    // --- Deleted list & deleted tag ---
    await createTaskApi(alice, {
      listId: deletedList.id,
      title: 'Task in deleted list',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [urgentTag.id, deletedTag.id],
    });
    expect((await apiRequest(alice, 'DELETE', `/lists/${deletedList.id}`)).status).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/tags/${deletedTag.id}`)).status).toBe(200);

    // --- Another user's data (Bob) must never leak into Alice's counts ---
    const bobList = await createListApi(bob, 'BobWork');
    const bobTag = await createTagApi(bob, 'bob-urgent');
    await createTaskApi(bob, {
      listId: bob.inboxId,
      title: 'Bob inbox today',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      tagIds: [bobTag.id],
    });
    await createTaskApi(bob, {
      listId: bobList.id,
      title: 'Bob work tomorrow',
      dateKind: 'allday',
      dueDate: '2026-06-02',
      tagIds: [bobTag.id],
    });

    // Verify full parity + exact expected totals for Alice
    const aliceCounts = await assertFullParity(alice);
    expect(aliceCounts).toEqual({
      smart: {
        // overdue (inbox overdue allday + inbox earlier today) + today (work today + work daily recurring + open subtask of completed parent) = 5
        today: 5,
        // inbox subtask tomorrow + work tomorrow timed = 2
        tomorrow: 2,
        // today civilDay (inbox earlier today + work today + work daily recurring + open subtask) = 4
        // + tomorrow (2) + next7 mid (1) + next7 boundary (1) = 8
        next7: 8,
        // inbox undated parent + inbox overdue allday + inbox earlier today = 3 (subtask excluded)
        inbox: 3,
      },
      lists: {
        [alice.inboxId]: 3,
        // work today + work tomorrow timed + work next7 mid + work next7 boundary + work beyond next7 + work daily recurring = 6
        [workList.id]: 6,
        [personalList.id]: 1,
        [emptyList.id]: 0,
      },
      tags: {
        // inbox undated parent + inbox overdue allday + work today = 3
        [urgentTag.id]: 3,
        // work next7 mid + personal undated = 2
        [homeTag.id]: 2,
        // inbox subtask tomorrow + open subtask of completed parent = 2
        [subTag.id]: 2,
        [unusedTag.id]: 0,
      },
    });
    expect(aliceCounts.lists).not.toHaveProperty(deletedList.id);
    expect(aliceCounts.lists).not.toHaveProperty(bobList.id);
    expect(aliceCounts.lists).not.toHaveProperty(bob.inboxId);
    expect(aliceCounts.tags).not.toHaveProperty(deletedTag.id);
    expect(aliceCounts.tags).not.toHaveProperty(bobTag.id);

    // Verify full parity for Bob too
    const bobCounts = await assertFullParity(bob);
    expect(bobCounts).toEqual({
      smart: { today: 1, tomorrow: 1, next7: 2, inbox: 1 },
      lists: { [bob.inboxId]: 1, [bobList.id]: 1 },
      tags: { [bobTag.id]: 2 },
    });
  });

  it('maintains parity across DST transitions and local-day boundaries', async () => {
    // America/New_York springs forward on 2026-03-08 (02:00 EST -> 03:00 EDT).
    // Instant 2026-03-08T04:30:00Z is 2026-03-07 23:30:00-05:00 in New York (Saturday night).
    currentInstant = Temporal.Instant.from('2026-03-08T04:30:00Z');
    const nyUser = await seedUser('ny-user', 'America/New_York');

    // 1. Floating late-night task on Mar 7 (23:45 EST -> upcoming today in NY).
    await createTaskApi(nyUser, {
      listId: nyUser.inboxId,
      title: 'NY floating 23:45 Mar 7',
      dateKind: 'datetime',
      dueDate: '2026-03-07',
      dueTime: '23:45:00',
    });
    // 2. Floating task in the DST gap (2026-03-08 02:30 -> resolves to 03:30-04:00 = 07:30Z -> tomorrow at 23:30 Mar 7).
    await createTaskApi(nyUser, {
      listId: nyUser.inboxId,
      title: 'NY floating DST gap 02:30 Mar 8',
      dateKind: 'datetime',
      dueDate: '2026-03-08',
      dueTime: '02:30:00',
    });
    // 3. Pinned Asia/Tokyo task with dueDate 2026-03-08 13:45 JST (= 2026-03-08T04:45:00Z = 2026-03-07 23:45 EST -> today in NY!).
    await createTaskApi(nyUser, {
      listId: nyUser.inboxId,
      title: 'Pinned Tokyo crossing midnight back to Mar 7 NY',
      dateKind: 'datetime',
      dueDate: '2026-03-08',
      dueTime: '13:45:00',
      timeZone: 'Asia/Tokyo',
    });
    // 4. Extreme -1/-2 day pinned shift: Pacific/Kiritimati (+14) 2026-03-09 00:30 (= 2026-03-08T10:30:00Z = 2026-03-08 06:30 EDT -> tomorrow in NY).
    await createTaskApi(nyUser, {
      listId: nyUser.inboxId,
      title: 'Pinned Kiritimati Mar 9 -> Mar 8 NY',
      dateKind: 'datetime',
      dueDate: '2026-03-09',
      dueTime: '00:30:00',
      timeZone: 'Pacific/Kiritimati',
    });
    // 5. Pinned America/Los_Angeles (-07 after DST) 2026-03-13 22:00 PDT (= 2026-03-14T05:00:00Z = 2026-03-14 01:00 EDT -> Mar 14 = Mar 7 + 7, outside next7!).
    await createTaskApi(nyUser, {
      listId: nyUser.inboxId,
      title: 'Pinned LA crossing into day+7 NY',
      dateKind: 'datetime',
      dueDate: '2026-03-13',
      dueTime: '22:00:00',
      timeZone: 'America/Los_Angeles',
    });

    // At 2026-03-07 23:30 EST: today=2 (#1,#3), tomorrow=2 (#2,#4), next7=4 (#1,#2,#3,#4), inbox=5.
    expect(await assertFullParity(nyUser)).toEqual({
      smart: { today: 2, tomorrow: 2, next7: 4, inbox: 5 },
      lists: { [nyUser.inboxId]: 5 },
      tags: {},
    });

    // Advance across midnight + DST jump to 2026-03-08T07:20:00Z (03:20 EDT on Mar 8, 10 min BEFORE DST-shifted #2 at 03:30 EDT):
    // #1 and #3 are overdue on Mar 7 (today only, NOT next7); #2 and #4 are upcoming today on Mar 8; #5 is on Mar 14 = today + 6 (NOW inside next7!).
    currentInstant = Temporal.Instant.from('2026-03-08T07:20:00Z');
    expect(await assertFullParity(nyUser)).toEqual({
      smart: { today: 4, tomorrow: 0, next7: 3, inbox: 5 },
      lists: { [nyUser.inboxId]: 5 },
      tags: {},
    });

    // Advance 20 min past #2's shifted 03:30 EDT instant (2026-03-08T07:40:00Z = 03:40 EDT):
    // #2 moves from today->overdue while keeping civilDay=Mar 8 -> still counted in BOTH today and next7.
    currentInstant = Temporal.Instant.from('2026-03-08T07:40:00Z');
    expect(await assertFullParity(nyUser)).toEqual({
      smart: { today: 4, tomorrow: 0, next7: 3, inbox: 5 },
      lists: { [nyUser.inboxId]: 5 },
      tags: {},
    });

    // Cross-midnight DST fall-back in America/Havana on 2026-11-01 (01:00-04:00 -> 00:00-05:00):
    // At 2026-11-01T04:30:00Z (= 00:30-04:00), a pinned UTC task at 05:30Z (= 00:30-05:00) is still upcoming today.
    currentInstant = Temporal.Instant.from('2026-11-01T04:30:00Z');
    const havanaUser = await seedUser('havana-user', 'America/Havana');
    await createTaskApi(havanaUser, {
      listId: havanaUser.inboxId,
      title: 'Havana fallback task',
      dateKind: 'datetime',
      dueDate: '2026-11-01',
      dueTime: '05:30:00',
      timeZone: 'UTC',
    });
    expect(await assertFullParity(havanaUser)).toEqual({
      smart: { today: 1, tomorrow: 0, next7: 1, inbox: 1 },
      lists: { [havanaUser.inboxId]: 1 },
      tags: {},
    });
  });

  it('falls back to UTC on invalid stored task and profile time zones with full view parity', async () => {
    const logLines: Record<string, unknown>[] = [];
    const stream = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        for (const line of text.split('\n')) {
          if (line.trim() !== '') {
            logLines.push(JSON.parse(line) as Record<string, unknown>);
          }
        }
        callback();
      },
    });
    const capturingApp = buildApp(pino({ level: 'warn' }, stream));

    // Task 1: pinned with stored due_at, then time_zone corrupted in DB.
    const badZoneWithDueAt = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Corrupt task zone with due_at',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '14:00:00',
      timeZone: 'UTC',
    });
    // Task 2: pinned for tomorrow, then time_zone corrupted in DB.
    const badZoneTomorrow = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Corrupt task zone tomorrow',
      dateKind: 'datetime',
      dueDate: '2026-06-02',
      dueTime: '11:00:00',
      timeZone: 'UTC',
    });
    await sql`UPDATE tasks SET time_zone = 'Invalid/Zone' WHERE id = ${badZoneWithDueAt.id}`;
    await sql`UPDATE tasks SET time_zone = 'Mars/Olympus' WHERE id = ${badZoneTomorrow.id}`;

    const counts = await assertFullParity(alice, capturingApp);
    expect(counts).toEqual({
      smart: { today: 1, tomorrow: 1, next7: 2, inbox: 2 },
      lists: { [alice.inboxId]: 2 },
      tags: {},
    });
    expect(
      logLines.some(
        (entry) =>
          entry.taskId === badZoneWithDueAt.id &&
          entry.errorCode === 'invalid_time_zone' &&
          entry.fallback === 'UTC',
      ),
    ).toBe(true);
    expect(
      logLines.some(
        (entry) =>
          entry.taskId === badZoneTomorrow.id &&
          entry.errorCode === 'invalid_time_zone' &&
          entry.fallback === 'UTC',
      ),
    ).toBe(true);

    // Corrupt profile time zone too -> falls back to UTC consistently across counts and views.
    await sql`UPDATE users SET time_zone = 'Mars/Olympus' WHERE id = ${alice.id}`;
    const countsWithBadProfile = await assertFullParity(alice, capturingApp);
    expect(countsWithBadProfile).toEqual({
      smart: { today: 1, tomorrow: 1, next7: 2, inbox: 2 },
      lists: { [alice.inboxId]: 2 },
      tags: {},
    });
    expect(
      logLines.some(
        (entry) =>
          entry.userId === alice.id &&
          entry.errorCode === 'invalid_time_zone' &&
          entry.fallback === 'UTC',
      ),
    ).toBe(true);
  });
});
