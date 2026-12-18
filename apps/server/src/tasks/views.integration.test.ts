import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import {
  completedViewResponseSchema,
  next7ViewResponseSchema,
  tagTasksResponseSchema,
  tasksResponseSchema,
  todayViewResponseSchema,
  tomorrowViewResponseSchema,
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
import { uuidv7 } from '../db/uuid.js';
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

describe.skipIf(!databaseUrl)(
  'smart lists, tag view, completed view & sorting (integration)',
  () => {
    const appSql = createSql(databaseUrl ?? '', { max: 8 });
    const db = createDb(appSql);
    const sql = createSql(databaseUrl ?? '', { max: 4 });
    const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-views-api-'));

    // Fixed clock: 2026-06-01 12:00:00+02:00 (Europe/Madrid) = 2026-06-01T10:00:00Z
    let currentInstant = Temporal.Instant.from('2026-06-01T10:00:00Z');
    const nowInstant = () => currentInstant;
    const nowDate = () => instantToDbTimestamp(currentInstant);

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
      return Promise.resolve(app.request(`/api/v1${path}`, init));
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
      app = createApp({
        logger,
        staticDir,
        checkDatabase: () => Promise.resolve(),
        publicUrl: PUBLIC_URL,
        auth: {
          db,
          oidc: undefined,
          defaultTimeZone: 'Europe/Madrid',
          clientIp: () => '192.0.2.20',
          now: nowDate,
        },
        nowInstant,
      });
      alice = await seedUser('alice', 'Europe/Madrid');
      bob = await seedUser('bob', 'Europe/Madrid');
    });

    it('classifies Today (overdue + today), Tomorrow, and Next 7 Days across buckets, timed vs all-day, recurring current occurrence only, and subtasks with parent refs', async () => {
      const workList = await createListApi(alice, 'Work', '#2563eb');
      const tagUrgent = await createTagApi(alice, 'urgent', '#ef4444');

      // Overdue: all-day yesterday
      const overdueAllDay = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Overdue all-day',
        dateKind: 'allday',
        dueDate: '2026-05-31',
      });
      // Overdue: timed earlier today (09:00 Madrid = 07:00Z < 10:00Z)
      const overdueTimedEarlierToday = await createTaskApi(alice, {
        listId: workList.id,
        title: 'Overdue timed earlier today',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '09:00',
      });
      // Today: exact now instant (12:00 Madrid = 10:00Z, NOT overdue)
      const todayExactNow = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Today exact now',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '12:00',
      });
      // Today: all-day today
      const todayAllDay = await createTaskApi(alice, {
        listId: workList.id,
        title: 'Today all-day',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [tagUrgent.id],
      });
      // Tomorrow: all-day Jun 2
      const tomorrowAllDay = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Tomorrow all-day',
        dateKind: 'allday',
        dueDate: '2026-06-02',
      });
      // Day +6 (Jun 7, last day of next7)
      const day6Task = await createTaskApi(alice, {
        listId: workList.id,
        title: 'Day +6 task',
        dateKind: 'allday',
        dueDate: '2026-06-07',
      });
      // Day +7 (Jun 8, OUTSIDE next7)
      await createTaskApi(alice, {
        listId: workList.id,
        title: 'Day +7 outside window',
        dateKind: 'allday',
        dueDate: '2026-06-08',
      });
      // Undated task (never in today/tomorrow/next7)
      const undatedParent = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Undated parent project',
      });
      // Subtask WITH its own date (today) under undated parent -> appears on its own with parent ref
      const datedSubtaskToday = await createTaskApi(alice, {
        parentId: undatedParent.id,
        title: 'Dated subtask today',
        dateKind: 'allday',
        dueDate: '2026-06-01',
      });
      // Subtask WITHOUT a date under todayAllDay -> must NOT appear on its own
      await createTaskApi(alice, {
        parentId: todayAllDay.id,
        title: 'Undated subtask under today parent',
      });
      // Subtask with tomorrow date under todayAllDay -> appears in tomorrow & next7[1] with parent ref
      const datedSubtaskTomorrow = await createTaskApi(alice, {
        parentId: todayAllDay.id,
        title: 'Dated subtask tomorrow',
        dateKind: 'allday',
        dueDate: '2026-06-02',
      });

      // Completed task due today -> must NEVER appear in today/tomorrow/next7
      const completedToday = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Already completed today',
        dateKind: 'allday',
        dueDate: '2026-06-01',
      });
      const compRes = await apiRequest(alice, 'POST', `/tasks/${completedToday.id}/complete`, {
        version: completedToday.version,
      });
      expect(compRes.status).toBe(200);

      // Recurring daily task starting today: appears ONLY on today (current open occurrence), NOT on tomorrow..day+6
      const dailyTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Daily standup',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '15:00',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
      });

      // --- GET /views/today ---
      const todayRes = await apiRequest(alice, 'GET', '/views/today');
      expect(todayRes.status).toBe(200);
      const todayBody = todayViewResponseSchema.parse(await todayRes.json());
      expect(todayBody.overdue.map((t) => t.id).sort()).toEqual(
        [overdueAllDay.id, overdueTimedEarlierToday.id].sort(),
      );
      expect(todayBody.today.map((t) => t.id).sort()).toEqual(
        [todayExactNow.id, todayAllDay.id, datedSubtaskToday.id, dailyTask.id].sort(),
      );
      const subRowToday = todayBody.today.find((t) => t.id === datedSubtaskToday.id);
      expect(subRowToday?.parent).toEqual({
        id: undatedParent.id,
        title: 'Undated parent project',
      });
      expect(subRowToday?.subtasks).toEqual([]);
      const topRowToday = todayBody.today.find((t) => t.id === todayAllDay.id);
      expect(topRowToday?.parent).toBeNull();
      expect(topRowToday?.tagIds).toEqual([tagUrgent.id]);
      expect(topRowToday?.subtasks).toHaveLength(2);

      // --- GET /views/tomorrow ---
      const tomorrowRes = await apiRequest(alice, 'GET', '/views/tomorrow');
      expect(tomorrowRes.status).toBe(200);
      const tomorrowBody = tomorrowViewResponseSchema.parse(await tomorrowRes.json());
      expect(tomorrowBody.tasks.map((t) => t.id).sort()).toEqual(
        [tomorrowAllDay.id, datedSubtaskTomorrow.id].sort(),
      );
      const subRowTomorrow = tomorrowBody.tasks.find((t) => t.id === datedSubtaskTomorrow.id);
      expect(subRowTomorrow?.parent).toEqual({ id: todayAllDay.id, title: 'Today all-day' });

      // --- GET /views/next7 ---
      const next7Res = await apiRequest(alice, 'GET', '/views/next7');
      expect(next7Res.status).toBe(200);
      const next7Body = next7ViewResponseSchema.parse(await next7Res.json());
      expect(next7Body.days).toHaveLength(7);
      expect(next7Body.days.map((d) => d.date)).toEqual([
        '2026-06-01',
        '2026-06-02',
        '2026-06-03',
        '2026-06-04',
        '2026-06-05',
        '2026-06-06',
        '2026-06-07',
      ]);
      // Jun 1 includes today's tasks AND the overdue timed task earlier today (civilDay = 2026-06-01), NOT yesterday's overdue all-day
      expect(next7Body.days[0]!.tasks.map((t) => t.id).sort()).toEqual(
        [
          overdueTimedEarlierToday.id,
          todayExactNow.id,
          todayAllDay.id,
          datedSubtaskToday.id,
          dailyTask.id,
        ].sort(),
      );
      expect(next7Body.days[1]!.tasks.map((t) => t.id).sort()).toEqual(
        [tomorrowAllDay.id, datedSubtaskTomorrow.id].sort(),
      );
      // Empty intermediate days included with empty arrays
      expect(next7Body.days[2]!.tasks).toEqual([]);
      expect(next7Body.days[3]!.tasks).toEqual([]);
      expect(next7Body.days[4]!.tasks).toEqual([]);
      expect(next7Body.days[5]!.tasks).toEqual([]);
      expect(next7Body.days[6]!.tasks.map((t) => t.id)).toEqual([day6Task.id]);
    });

    it('handles pinned tasks crossing zone boundaries in both directions (including +/-2 day extremes) and profile zone changes for floating tasks', async () => {
      // Clock: 2026-06-01T22:30:00Z -> Europe/Madrid is 2026-06-02 00:30+02:00; America/New_York is 2026-06-01 18:30-04:00
      currentInstant = Temporal.Instant.from('2026-06-01T22:30:00Z');

      // Pinned NY 22:00 on Jun 1 = 2026-06-02T02:00:00Z = Jun 2 04:00+02:00 in Madrid (today in Madrid)
      const pinnedNy = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Pinned NY evening',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '22:00',
        timeZone: 'America/New_York',
      });
      // Pinned Tokyo 01:00 on Jun 3 = 2026-06-02T16:00:00Z = Jun 2 18:00+02:00 in Madrid (today in Madrid, due_date is Jun 3!)
      const pinnedTokyo = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Pinned Tokyo early morning',
        dateKind: 'datetime',
        dueDate: '2026-06-03',
        dueTime: '01:00',
        timeZone: 'Asia/Tokyo',
      });
      // Floating 20:00 on Jun 1:
      // - In Europe/Madrid (now = Jun 2 00:30): overdue (civilDay Jun 1)
      // - After switching to America/New_York (now = Jun 1 18:30): today (civilDay Jun 1)
      const floatingTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Floating dinner',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '20:00',
      });

      // Evaluate in Europe/Madrid (today = 2026-06-02)
      const madridToday = todayViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/today')).json(),
      );
      expect(madridToday.overdue.map((t) => t.id)).toEqual([floatingTask.id]);
      expect(madridToday.today.map((t) => t.id).sort()).toEqual(
        [pinnedNy.id, pinnedTokyo.id].sort(),
      );

      // Switch Alice's profile zone to America/New_York (today = 2026-06-01, 18:30 local)
      const patchMeRes = await apiRequest(alice, 'PATCH', '/me', {
        version: 1,
        timeZone: 'America/New_York',
      });
      expect(patchMeRes.status).toBe(200);

      const nyToday = todayViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/today')).json(),
      );
      expect(nyToday.overdue).toEqual([]);
      // Both floating (Jun 1 20:00 NY) and pinnedNy (Jun 1 22:00 NY) are today; pinnedTokyo (Jun 2 12:00 NY) moved to tomorrow!
      expect(nyToday.today.map((t) => t.id).sort()).toEqual([floatingTask.id, pinnedNy.id].sort());

      const nyTomorrow = tomorrowViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/tomorrow')).json(),
      );
      expect(nyTomorrow.tasks.map((t) => t.id)).toEqual([pinnedTokyo.id]);

      // Extreme +/-2 day SQL pre-filter check: Pacific/Kiritimati (+14) vs Pacific/Pago_Pago (-11)
      // At 2026-06-01T12:00:00Z: Kiritimati is 2026-06-02 02:00+14:00 (today = Jun 2), Pago_Pago is 2026-06-01 01:00-11:00 (today = Jun 1)
      currentInstant = Temporal.Instant.from('2026-06-01T12:00:00Z');
      const kiritimatiUser = await seedUser('kiritimati', 'Pacific/Kiritimati');
      // Pinned Pago_Pago 23:30 on Jun 1 = 2026-06-02T10:30:00Z = Jun 3 00:30+14:00 in Kiritimati (tomorrow, due_date = Jun 1 is 2 days earlier!)
      const extremePlus2 = await createTaskApi(kiritimatiUser, {
        listId: kiritimatiUser.inboxId,
        title: 'Pago Pago late night -> +2 days in Kiritimati',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '23:30',
        timeZone: 'Pacific/Pago_Pago',
      });
      const kiritimatiTomorrow = tomorrowViewResponseSchema.parse(
        await (await apiRequest(kiritimatiUser, 'GET', '/views/tomorrow')).json(),
      );
      expect(kiritimatiTomorrow.tasks.map((t) => t.id)).toEqual([extremePlus2.id]);

      const pagoUser = await seedUser('pago', 'Pacific/Pago_Pago');
      // Pinned Kiritimati 00:30 on Jun 3 = 2026-06-02T10:30:00Z = Jun 1 23:30-11:00 in Pago_Pago (today, due_date = Jun 3 is 2 days ahead!)
      const extremeMinus2 = await createTaskApi(pagoUser, {
        listId: pagoUser.inboxId,
        title: 'Kiritimati early morning -> -2 days in Pago Pago',
        dateKind: 'datetime',
        dueDate: '2026-06-03',
        dueTime: '00:30',
        timeZone: 'Pacific/Kiritimati',
      });
      const pagoToday = todayViewResponseSchema.parse(
        await (await apiRequest(pagoUser, 'GET', '/views/today')).json(),
      );
      expect(pagoToday.today.map((t) => t.id)).toEqual([extremeMinus2.id]);
    });

    it('serves Completed view with recurring + one-off + cascade-completed subtasks in desc order, excludes skips/reverted, handles cursor pagination, concurrent inserts, and microsecond precision', async () => {
      const workList = await createListApi(alice, 'Work', '#10b981');
      const tagDone = await createTagApi(alice, 'done-tag');

      // Create a daily recurring task (COUNT=3), a one-off task, and a parent+subtask (completeSubtasks: true)
      let recurring = await createTaskApi(alice, {
        listId: workList.id,
        title: 'Daily journal',
        priority: 3,
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY;COUNT=4',
        repeatFrom: 'due',
        tagIds: [tagDone.id],
      });
      const oneOff1 = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'One-off #1',
        dateKind: 'allday',
        dueDate: '2026-06-01',
      });
      const oneOff2 = await createTaskApi(alice, {
        listId: workList.id,
        title: 'One-off #2',
        priority: 5,
      });
      const parentWithSub = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Parent with subtask',
      });
      const cascadeSub = await createTaskApi(alice, {
        parentId: parentWithSub.id,
        title: 'Cascade completed subtask',
      });
      const undoneTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Completed then undone',
      });

      // T1: complete oneOff1
      currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
      const c1 = (await (
        await apiRequest(alice, 'POST', `/tasks/${oneOff1.id}/complete`, {
          version: oneOff1.version,
        })
      ).json()) as { completion: { id: string } };

      // T2: complete recurring occurrence 1 (2026-06-01)
      currentInstant = Temporal.Instant.from('2026-06-01T09:00:00Z');
      const r1 = (await (
        await apiRequest(alice, 'POST', `/tasks/${recurring.id}/complete`, {
          version: recurring.version,
        })
      ).json()) as { task: TaskDto; completion: { id: string } };
      recurring = r1.task;

      // T3: SKIP recurring occurrence 2 (must NOT appear in Completed)
      currentInstant = Temporal.Instant.from('2026-06-02T09:00:00Z');
      const skipRes = await apiRequest(alice, 'POST', `/tasks/${recurring.id}/skip`, {
        version: recurring.version,
      });
      expect(skipRes.status).toBe(200);
      recurring = ((await skipRes.json()) as { task: TaskDto }).task;

      // T4: complete undoneTask then UNDO it (must NOT appear in Completed)
      currentInstant = Temporal.Instant.from('2026-06-02T10:00:00Z');
      const uComp = (await (
        await apiRequest(alice, 'POST', `/tasks/${undoneTask.id}/complete`, {
          version: undoneTask.version,
        })
      ).json()) as { completion: { id: string } };
      currentInstant = Temporal.Instant.from('2026-06-02T10:00:05Z');
      const undoRes = await apiRequest(alice, 'POST', `/tasks/${undoneTask.id}/undo`, {
        completionId: uComp.completion.id,
      });
      expect(undoRes.status).toBe(200);

      // T5: complete recurring occurrence 3 (2026-06-03)
      currentInstant = Temporal.Instant.from('2026-06-03T09:00:00Z');
      const r3 = (await (
        await apiRequest(alice, 'POST', `/tasks/${recurring.id}/complete`, {
          version: recurring.version,
        })
      ).json()) as { task: TaskDto; completion: { id: string } };
      recurring = r3.task;

      // T6: complete parentWithSub with completeSubtasks: true (produces parent completion + cascadeSub fallback entry at same timestamp)
      currentInstant = Temporal.Instant.from('2026-06-04T09:00:00Z');
      const pComp = (await (
        await apiRequest(alice, 'POST', `/tasks/${parentWithSub.id}/complete`, {
          version: parentWithSub.version,
          completeSubtasks: true,
        })
      ).json()) as { completion: { id: string } };

      // T7: complete recurring occurrence 4 (final occurrence -> seriesEnded: true, must appear ONCE not twice!)
      currentInstant = Temporal.Instant.from('2026-06-05T09:00:00Z');
      const r4 = (await (
        await apiRequest(alice, 'POST', `/tasks/${recurring.id}/complete`, {
          version: recurring.version,
        })
      ).json()) as { task: TaskDto; completion: { id: string }; seriesEnded: boolean };
      expect(r4.seriesEnded).toBe(true);

      // Expected 6 entries in exact descending order:
      // 0: r4 (2026-06-05T09:00:00Z, completion)
      // 1: pComp (2026-06-04T09:00:00Z, completion, source_rank=1)
      // 2: cascadeSub (2026-06-04T09:00:00Z, task fallback, source_rank=0)
      // 3: r3 (2026-06-03T09:00:00Z, completion)
      // 4: r1 (2026-06-01T09:00:00Z, completion)
      // 5: c1 (2026-06-01T08:00:00Z, completion)

      // Page 1 (limit=2)
      const p1Res = await apiRequest(alice, 'GET', '/views/completed?limit=2');
      expect(p1Res.status).toBe(200);
      const p1 = completedViewResponseSchema.parse(await p1Res.json());
      expect(p1.items).toHaveLength(2);
      expect(p1.nextCursor).not.toBeNull();
      expect(p1.items[0]).toMatchObject({
        id: r4.completion.id,
        completionId: r4.completion.id,
        taskId: recurring.id,
        listId: workList.id,
        listName: 'Work',
        listColor: '#10b981',
        title: 'Daily journal',
        priority: 3,
        isRecurring: true,
        occurrenceDate: '2026-06-04',
        completedAt: '2026-06-05T09:00:00Z',
        tagIds: [tagDone.id],
      });
      expect(p1.items[1]).toMatchObject({
        id: pComp.completion.id,
        completionId: pComp.completion.id,
        taskId: parentWithSub.id,
        title: 'Parent with subtask',
        isRecurring: false,
        completedAt: '2026-06-04T09:00:00Z',
      });

      // CONCURRENT INSERT between page 1 and page 2: complete oneOff2 at T8 (newer than page 1!)
      currentInstant = Temporal.Instant.from('2026-06-06T12:00:00Z');
      const cNew = (await (
        await apiRequest(alice, 'POST', `/tasks/${oneOff2.id}/complete`, {
          version: oneOff2.version,
        })
      ).json()) as { completion: { id: string } };

      // Page 2 with p1.nextCursor (limit=2): must NOT duplicate pComp and must NOT skip cascadeSub!
      const p2Res = await apiRequest(
        alice,
        'GET',
        `/views/completed?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`,
      );
      expect(p2Res.status).toBe(200);
      const p2 = completedViewResponseSchema.parse(await p2Res.json());
      expect(p2.items).toHaveLength(2);
      expect(p2.nextCursor).not.toBeNull();
      expect(p2.items[0]).toMatchObject({
        id: cascadeSub.id,
        completionId: null,
        taskId: cascadeSub.id,
        parentId: parentWithSub.id,
        parent: { id: parentWithSub.id, title: 'Parent with subtask' },
        title: 'Cascade completed subtask',
        completedAt: '2026-06-04T09:00:00Z',
      });
      expect(p2.items[1]).toMatchObject({
        id: r3.completion.id,
        taskId: recurring.id,
        occurrenceDate: '2026-06-03',
        completedAt: '2026-06-03T09:00:00Z',
      });

      // Page 3 with p2.nextCursor (limit=2): last 2 items, nextCursor = null
      const p3Res = await apiRequest(
        alice,
        'GET',
        `/views/completed?limit=2&cursor=${encodeURIComponent(p2.nextCursor!)}`,
      );
      expect(p3Res.status).toBe(200);
      const p3 = completedViewResponseSchema.parse(await p3Res.json());
      expect(p3.items.map((i) => i.id)).toEqual([r1.completion.id, c1.completion.id]);
      expect(p3.nextCursor).toBeNull();

      // Fresh full fetch now includes the newly inserted oneOff2 at index 0 (7 total)
      const fullRes = await apiRequest(alice, 'GET', '/views/completed?cursor=&limit=');
      expect(fullRes.status).toBe(200);
      const full = completedViewResponseSchema.parse(await fullRes.json());
      expect(full.items.map((i) => i.id)).toEqual([
        cNew.completion.id,
        r4.completion.id,
        pComp.completion.id,
        cascadeSub.id,
        r3.completion.id,
        r1.completion.id,
        c1.completion.id,
      ]);
      expect(full.nextCursor).toBeNull();

      // Microsecond timestamp precision check: two completions within the same millisecond
      const microTask1 = await createTaskApi(alice, { listId: alice.inboxId, title: 'Micro 1' });
      const microTask2 = await createTaskApi(alice, { listId: alice.inboxId, title: 'Micro 2' });
      const mc1Id = uuidv7();
      const mc2Id = uuidv7();
      await sql`
      INSERT INTO task_completions (id, task_id, completed_at, completed_by, kind, snapshot)
      VALUES
        (${mc1Id}, ${microTask1.id}, '2026-06-10T07:00:00.123456Z'::timestamptz, ${alice.id}, 'completed', '{}'::jsonb),
        (${mc2Id}, ${microTask2.id}, '2026-06-10T07:00:00.123100Z'::timestamptz, ${alice.id}, 'completed', '{}'::jsonb)
    `;
      const mPage1 = completedViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/completed?limit=1')).json(),
      );
      expect(mPage1.items.map((i) => i.id)).toEqual([mc1Id]);
      expect(mPage1.items[0]!.completedAt).toBe('2026-06-10T07:00:00.123456Z');
      const mPage2 = completedViewResponseSchema.parse(
        await (
          await apiRequest(
            alice,
            'GET',
            `/views/completed?limit=1&cursor=${encodeURIComponent(mPage1.nextCursor!)}`,
          )
        ).json(),
      );
      expect(mPage2.items.map((i) => i.id)).toEqual([mc2Id]);
      expect(mPage2.items[0]!.completedAt).toBe('2026-06-10T07:00:00.1231Z');
    });

    it('supports tag view and deterministic manual/date/priority sort modes across all list endpoints', async () => {
      const tagFocus = await createTagApi(alice, 'focus', '#3b82f6');
      const tagDeleted = await createTagApi(alice, 'obsolete');

      // Construct tasks with varied sortKeys (including COLLATE "C" uppercase vs lowercase), dates, pinned zones, and priorities
      const tUndatedHigh = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Undated high',
        priority: 5,
        sortKey: 'a2',
        tagIds: [tagFocus.id],
      });
      const tPinnedNextDay = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Pinned NY 22:00 Jun 1 (= Jun 2 04:00 Madrid)',
        priority: 1,
        sortKey: 'Z9', // 'Z' < 'a' in COLLATE "C"
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '22:00',
        timeZone: 'America/New_York',
        tagIds: [tagFocus.id],
      });
      const tJun1Timed = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Jun 1 15:00 Madrid',
        priority: 3,
        sortKey: 'a1',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '15:00',
        tagIds: [tagFocus.id],
      });
      const tJun1AllDay = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Jun 1 all-day',
        priority: 3,
        sortKey: 'a0',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [tagFocus.id],
      });
      // Tagged subtask (open) -> appears in tag view with parent ref, NOT as top-level in /lists/:id/tasks
      const taggedSubtask = await createTaskApi(alice, {
        parentId: tUndatedHigh.id,
        title: 'Tagged subtask',
        priority: 5,
        sortKey: 'a3',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [tagFocus.id],
      });
      // Tagged completed task -> excluded from tag view
      const taggedCompleted = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Tagged completed',
        tagIds: [tagFocus.id],
      });
      await apiRequest(alice, 'POST', `/tasks/${taggedCompleted.id}/complete`, {
        version: taggedCompleted.version,
      });

      // --- GET /lists/:id/tasks?sort=manual|date|priority ---
      const listManual = tasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks`)).json(),
      );
      expect(listManual.tasks.map((t) => t.id)).toEqual([
        tPinnedNextDay.id, // Z9
        tJun1AllDay.id, // a0
        tJun1Timed.id, // a1
        tUndatedHigh.id, // a2
      ]);

      const listDate = tasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks?sort=date`)).json(),
      );
      expect(listDate.tasks.map((t) => t.id)).toEqual([
        tJun1AllDay.id, // Jun 1 all-day
        tJun1Timed.id, // Jun 1 15:00
        tPinnedNextDay.id, // Jun 2 04:00 (converted to Madrid!)
        tUndatedHigh.id, // undated last
      ]);

      const listPriority = tasksResponseSchema.parse(
        await (
          await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks?sort=priority`)
        ).json(),
      );
      expect(listPriority.tasks.map((t) => t.id)).toEqual([
        tUndatedHigh.id, // prio 5
        tJun1AllDay.id, // prio 3, sortKey a0
        tJun1Timed.id, // prio 3, sortKey a1
        tPinnedNextDay.id, // prio 1
      ]);

      // --- GET /tags/:id/tasks?sort=manual|date|priority ---
      const tagManual = tagTasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/tags/${tagFocus.id}/tasks`)).json(),
      );
      expect(tagManual.tasks.map((t) => t.id)).toEqual([
        tPinnedNextDay.id, // Z9
        tJun1AllDay.id, // a0
        tJun1Timed.id, // a1
        tUndatedHigh.id, // a2
        taggedSubtask.id, // a3
      ]);
      expect(tagManual.tasks.find((t) => t.id === taggedSubtask.id)?.parent).toEqual({
        id: tUndatedHigh.id,
        title: 'Undated high',
      });

      const tagDate = tagTasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/tags/${tagFocus.id}/tasks?sort=date`)).json(),
      );
      expect(tagDate.tasks.map((t) => t.id)).toEqual([
        tJun1AllDay.id, // Jun 1 all-day, a0
        taggedSubtask.id, // Jun 1 all-day, a3
        tJun1Timed.id, // Jun 1 15:00
        tPinnedNextDay.id, // Jun 2 04:00
        tUndatedHigh.id, // undated last
      ]);

      const tagPriority = tagTasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/tags/${tagFocus.id}/tasks?sort=priority`)).json(),
      );
      expect(tagPriority.tasks.map((t) => t.id)).toEqual([
        tUndatedHigh.id, // prio 5, a2
        taggedSubtask.id, // prio 5, a3
        tJun1AllDay.id, // prio 3, a0
        tJun1Timed.id, // prio 3, a1
        tPinnedNextDay.id, // prio 1
      ]);

      // --- Sort modes on /views/today, /views/tomorrow, /views/next7 ---
      const todayPrio = todayViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/today?sort=priority')).json(),
      );
      expect(todayPrio.today.map((t) => t.id)).toEqual([
        taggedSubtask.id, // prio 5
        tJun1AllDay.id, // prio 3, a0
        tJun1Timed.id, // prio 3, a1
      ]);
      const todayDate = todayViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/today?sort=date')).json(),
      );
      expect(todayDate.today.map((t) => t.id)).toEqual([
        tJun1AllDay.id, // all-day, a0
        taggedSubtask.id, // all-day, a3
        tJun1Timed.id, // 15:00
      ]);

      const next7Prio = next7ViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/next7?sort=priority')).json(),
      );
      expect(next7Prio.days[0]!.tasks.map((t) => t.id)).toEqual([
        taggedSubtask.id,
        tJun1AllDay.id,
        tJun1Timed.id,
      ]);
      expect(next7Prio.days[1]!.tasks.map((t) => t.id)).toEqual([tPinnedNextDay.id]);

      // Soft-deleted tag -> 404
      const delTagRes = await apiRequest(alice, 'DELETE', `/tags/${tagDeleted.id}`);
      expect(delTagRes.status).toBe(200);
      const deletedTagView = await apiRequest(alice, 'GET', `/tags/${tagDeleted.id}/tasks`);
      expect(deletedTagView.status).toBe(404);
      expect(await deletedTagView.json()).toEqual({ error: 'not_found' });
    });

    it('excludes soft-deleted tasks and soft-deleted lists from every view, enforces two-user isolation, and rejects invalid query params with 400', async () => {
      const doomedList = await createListApi(alice, 'Doomed list');
      const aliceTag = await createTagApi(alice, 'alice-tag');

      const activeTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Alice active today',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [aliceTag.id],
      });
      const deletedTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Alice soft-deleted today',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [aliceTag.id],
      });
      const doomedListTaskToday = await createTaskApi(alice, {
        listId: doomedList.id,
        title: 'In doomed list today',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [aliceTag.id],
      });
      const doomedListTaskTomorrow = await createTaskApi(alice, {
        listId: doomedList.id,
        title: 'In doomed list tomorrow',
        dateKind: 'allday',
        dueDate: '2026-06-02',
      });
      const doomedCompleted = await createTaskApi(alice, {
        listId: doomedList.id,
        title: 'Completed in doomed list',
      });
      await apiRequest(alice, 'POST', `/tasks/${doomedCompleted.id}/complete`, {
        version: doomedCompleted.version,
      });
      const deletedCompleted = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Completed then deleted',
      });
      const dcRes = await apiRequest(alice, 'POST', `/tasks/${deletedCompleted.id}/complete`, {
        version: deletedCompleted.version,
      });
      const dcVersion = ((await dcRes.json()) as { task: TaskDto }).task.version;
      await apiRequest(alice, 'DELETE', `/tasks/${deletedCompleted.id}?version=${dcVersion}`);

      // Delete `deletedTask` and `doomedList`
      await apiRequest(alice, 'DELETE', `/tasks/${deletedTask.id}`);
      await apiRequest(alice, 'DELETE', `/lists/${doomedList.id}`);

      // Alice only sees `activeTask` across today, next7, tag view; tomorrow and completed are empty
      const aliceToday = todayViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/today')).json(),
      );
      expect(aliceToday.overdue).toEqual([]);
      expect(aliceToday.today.map((t) => t.id)).toEqual([activeTask.id]);
      expect(aliceToday.today.find((t) => t.id === doomedListTaskToday.id)).toBeUndefined();

      const aliceTomorrow = tomorrowViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/tomorrow')).json(),
      );
      expect(aliceTomorrow.tasks).toEqual([]);
      expect(aliceTomorrow.tasks.find((t) => t.id === doomedListTaskTomorrow.id)).toBeUndefined();

      const aliceNext7 = next7ViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/next7')).json(),
      );
      expect(aliceNext7.days[0]!.tasks.map((t) => t.id)).toEqual([activeTask.id]);
      for (let i = 1; i < 7; i += 1) {
        expect(aliceNext7.days[i]!.tasks).toEqual([]);
      }

      const aliceCompleted = completedViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/completed')).json(),
      );
      expect(aliceCompleted.items).toEqual([]);
      expect(aliceCompleted.nextCursor).toBeNull();

      const aliceTagTasks = tagTasksResponseSchema.parse(
        await (await apiRequest(alice, 'GET', `/tags/${aliceTag.id}/tasks`)).json(),
      );
      expect(aliceTagTasks.tasks.map((t) => t.id)).toEqual([activeTask.id]);

      // Also create a completed task for Alice so Bob's empty Completed view proves isolation
      const aliceVisibleCompleted = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Alice visible completed',
      });
      await apiRequest(alice, 'POST', `/tasks/${aliceVisibleCompleted.id}/complete`, {
        version: aliceVisibleCompleted.version,
      });
      const aliceTomorrowTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Alice tomorrow',
        dateKind: 'allday',
        dueDate: '2026-06-02',
      });
      expect(aliceTomorrowTask.id).toBeTruthy();

      // --- Two-user isolation: Bob sees ZERO of Alice's tasks on EVERY new endpoint ---
      const bobToday = todayViewResponseSchema.parse(
        await (await apiRequest(bob, 'GET', '/views/today')).json(),
      );
      expect(bobToday).toEqual({ overdue: [], today: [] });

      const bobTomorrow = tomorrowViewResponseSchema.parse(
        await (await apiRequest(bob, 'GET', '/views/tomorrow')).json(),
      );
      expect(bobTomorrow).toEqual({ tasks: [] });

      const bobNext7 = next7ViewResponseSchema.parse(
        await (await apiRequest(bob, 'GET', '/views/next7')).json(),
      );
      expect(bobNext7.days).toHaveLength(7);
      expect(bobNext7.days.every((d) => d.tasks.length === 0)).toBe(true);

      const bobCompleted = completedViewResponseSchema.parse(
        await (await apiRequest(bob, 'GET', '/views/completed')).json(),
      );
      expect(bobCompleted).toEqual({ items: [], nextCursor: null });

      const bobForeignTag = await apiRequest(bob, 'GET', `/tags/${aliceTag.id}/tasks`);
      expect(bobForeignTag.status).toBe(404);
      expect(await bobForeignTag.json()).toEqual({ error: 'not_found' });

      // --- Unauthenticated -> 401 on every new endpoint ---
      for (const path of [
        '/views/today',
        '/views/tomorrow',
        '/views/next7',
        '/views/completed',
        `/tags/${aliceTag.id}/tasks`,
      ]) {
        const res = await apiRequest(null, 'GET', path);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: 'unauthenticated' });
      }

      // --- Invalid query parameters & path UUID -> 400 with stable error codes ---
      for (const path of [
        `/lists/${alice.inboxId}/tasks?sort=bogus`,
        '/views/today?sort=bogus',
        '/views/tomorrow?sort=',
        '/views/next7?sort=title',
        `/tags/${aliceTag.id}/tasks?sort=invalid`,
      ]) {
        const res = await apiRequest(alice, 'GET', path);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_sort' });
      }

      for (const badCursor of [
        'not-valid-base64!',
        'e30',
        Buffer.from('{"v":2}').toString('base64url'),
      ]) {
        const res = await apiRequest(
          alice,
          'GET',
          `/views/completed?cursor=${encodeURIComponent(badCursor)}`,
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_cursor' });
      }

      for (const badLimit of ['0', '101', '-5', 'abc']) {
        const res = await apiRequest(alice, 'GET', `/views/completed?limit=${badLimit}`);
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_limit' });
      }

      const badTagUuid = await apiRequest(alice, 'GET', '/tags/not-a-uuid/tasks');
      expect(badTagUuid.status).toBe(400);
      expect(await badTagUuid.json()).toEqual({ error: 'invalid_uuid' });
    });

    it('keeps Completed empty after skipping the last occurrence and clearing rrule, preserves isRecurring on earlier completions, validates cursor timestamp bounds, and ignores explicit sort on Completed', async () => {
      // 1. Recurring COUNT=1: skip final occurrence, then PATCH rrule: null -> Completed MUST stay empty
      const singleRec = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Single-occurrence recurring task',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY;COUNT=1',
        repeatFrom: 'due',
      });
      currentInstant = Temporal.Instant.from('2026-06-01T11:00:00Z');
      const skipOnlyRes = await apiRequest(alice, 'POST', `/tasks/${singleRec.id}/skip`, {
        version: singleRec.version,
      });
      expect(skipOnlyRes.status).toBe(200);
      const skipOnlyBody = (await skipOnlyRes.json()) as {
        task: TaskDto;
        seriesEnded: boolean;
      };
      expect(skipOnlyBody.seriesEnded).toBe(true);
      expect(skipOnlyBody.task.status).toBe('completed');

      const clearSingleRes = await apiRequest(alice, 'PATCH', `/tasks/${singleRec.id}`, {
        version: skipOnlyBody.task.version,
        rrule: null,
      });
      expect(clearSingleRes.status).toBe(200);
      const clearedSingle = (await clearSingleRes.json()) as TaskDto;
      expect(clearedSingle.rrule).toBeNull();
      expect(clearedSingle.status).toBe('completed');

      const emptyCompleted = completedViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/completed')).json(),
      );
      expect(emptyCompleted).toEqual({ items: [], nextCursor: null });

      // 2. Recurring COUNT=2: complete occurrence 1, skip occurrence 2 (final), PATCH rrule: null
      // -> Completed must contain ONLY occurrence 1, and it must keep isRecurring: true from snapshot
      const twoRec = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Two-occurrence recurring task',
        priority: 5,
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY;COUNT=2',
        repeatFrom: 'due',
      });
      currentInstant = Temporal.Instant.from('2026-06-01T12:00:00Z');
      const compFirstRes = await apiRequest(alice, 'POST', `/tasks/${twoRec.id}/complete`, {
        version: twoRec.version,
      });
      expect(compFirstRes.status).toBe(200);
      const compFirstBody = (await compFirstRes.json()) as {
        task: TaskDto;
        completion: { id: string };
      };

      currentInstant = Temporal.Instant.from('2026-06-02T12:00:00Z');
      const skipLastRes = await apiRequest(alice, 'POST', `/tasks/${twoRec.id}/skip`, {
        version: compFirstBody.task.version,
      });
      expect(skipLastRes.status).toBe(200);
      const skipLastBody = (await skipLastRes.json()) as {
        task: TaskDto;
        seriesEnded: boolean;
      };
      expect(skipLastBody.seriesEnded).toBe(true);
      expect(skipLastBody.task.status).toBe('completed');

      const clearTwoRes = await apiRequest(alice, 'PATCH', `/tasks/${twoRec.id}`, {
        version: skipLastBody.task.version,
        rrule: null,
      });
      expect(clearTwoRes.status).toBe(200);

      const afterClear = completedViewResponseSchema.parse(
        await (await apiRequest(alice, 'GET', '/views/completed')).json(),
      );
      expect(afterClear.items).toHaveLength(1);
      expect(afterClear.items[0]).toMatchObject({
        id: compFirstBody.completion.id,
        completionId: compFirstBody.completion.id,
        taskId: twoRec.id,
        isRecurring: true,
        occurrenceDate: '2026-06-01',
        completedAt: '2026-06-01T12:00:00Z',
      });

      // 3. Explicit `sort` on Completed is ignored (always chronological completedAt DESC)
      const newerLowPrio = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Newer low priority one-off',
        priority: 0,
      });
      currentInstant = Temporal.Instant.from('2026-06-03T12:00:00Z');
      const compNewer = (await (
        await apiRequest(alice, 'POST', `/tasks/${newerLowPrio.id}/complete`, {
          version: newerLowPrio.version,
        })
      ).json()) as { completion: { id: string } };

      const expectedChronoIds = [compNewer.completion.id, compFirstBody.completion.id];
      for (const query of [
        '/views/completed',
        '/views/completed?sort=manual',
        '/views/completed?sort=priority',
        '/views/completed?sort=date',
        '/views/completed?sort=ignored-value',
      ]) {
        const res = await apiRequest(alice, 'GET', query);
        expect(res.status).toBe(200);
        const body = completedViewResponseSchema.parse(await res.json());
        expect(body.items.map((i) => i.id)).toEqual(expectedChronoIds);
      }

      // 4. Cursor timestamp bounds: year 0000 and leap second -> 400 invalid_cursor; 0001..9999 -> 200
      const makeCursor = (t: string): string =>
        Buffer.from(JSON.stringify({ v: 1, t, s: 'c', id: uuidv7() }), 'utf8').toString(
          'base64url',
        );

      for (const badTimestamp of [
        '0000-01-01T00:00:00.000000Z',
        '0000-12-31T23:59:59.999999Z',
        '2026-06-30T23:59:60.000000Z',
      ]) {
        const res = await apiRequest(
          alice,
          'GET',
          `/views/completed?cursor=${encodeURIComponent(makeCursor(badTimestamp))}`,
        );
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: 'invalid_cursor' });
      }

      const upperBoundRes = await apiRequest(
        alice,
        'GET',
        `/views/completed?cursor=${encodeURIComponent(makeCursor('9999-12-31T23:59:59.999999Z'))}`,
      );
      expect(upperBoundRes.status).toBe(200);
      expect(
        completedViewResponseSchema.parse(await upperBoundRes.json()).items.map((i) => i.id),
      ).toEqual(expectedChronoIds);

      const lowerBoundRes = await apiRequest(
        alice,
        'GET',
        `/views/completed?cursor=${encodeURIComponent(makeCursor('0001-01-01T00:00:00.000000Z'))}`,
      );
      expect(lowerBoundRes.status).toBe(200);
      expect(completedViewResponseSchema.parse(await lowerBoundRes.json())).toEqual({
        items: [],
        nextCursor: null,
      });
    });

    it('falls back safely without 500 and emits log-safe warnings when a stored task or user time zone is invalid', async () => {
      const capturedLogs: Record<string, unknown>[] = [];
      const logStream = new Writable({
        write(chunk: Buffer | string, _encoding, callback) {
          const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
          for (const line of text.split('\n')) {
            if (line.trim() !== '') {
              capturedLogs.push(JSON.parse(line) as Record<string, unknown>);
            }
          }
          callback();
        },
      });
      const spyLogger = pino({ level: 'warn' }, logStream);
      app = createApp({
        logger: spyLogger,
        staticDir,
        checkDatabase: () => Promise.resolve(),
        publicUrl: PUBLIC_URL,
        auth: {
          db,
          oidc: undefined,
          defaultTimeZone: 'Europe/Madrid',
          clientIp: () => '192.0.2.20',
          now: nowDate,
        },
        nowInstant,
      });

      const sharedTag = await createTagApi(alice, 'resilient');
      const goodToday = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Good today task',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        tagIds: [sharedTag.id],
      });
      const badZoneTask = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Sensitive private task title must never be logged',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '14:00',
        timeZone: 'America/New_York', // due_at = 2026-06-01T18:00:00Z = 20:00 Madrid (today)
        tagIds: [sharedTag.id],
      });
      const badZoneTomorrow = await createTaskApi(alice, {
        listId: alice.inboxId,
        title: 'Another private title for tomorrow',
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '14:00',
        timeZone: 'America/New_York', // due_at = 2026-06-02T18:00:00Z = 20:00 Madrid (tomorrow)
        tagIds: [sharedTag.id],
      });

      // Simulate stored zones becoming unresolvable (e.g., after a tzdata change)
      await sql`
        UPDATE tasks
        SET time_zone = 'Mars/Olympus'
        WHERE id IN (${badZoneTask.id}, ${badZoneTomorrow.id})
      `;

      // None of the views or date-sorted endpoints may 500
      const todayRes = await apiRequest(alice, 'GET', '/views/today?sort=date');
      expect(todayRes.status).toBe(200);
      const todayBody = todayViewResponseSchema.parse(await todayRes.json());
      expect(todayBody.overdue).toEqual([]);
      expect(todayBody.today.map((t) => t.id)).toEqual([goodToday.id, badZoneTask.id]);

      const tomorrowRes = await apiRequest(alice, 'GET', '/views/tomorrow?sort=date');
      expect(tomorrowRes.status).toBe(200);
      const tomorrowBody = tomorrowViewResponseSchema.parse(await tomorrowRes.json());
      expect(tomorrowBody.tasks.map((t) => t.id)).toEqual([badZoneTomorrow.id]);

      const next7Res = await apiRequest(alice, 'GET', '/views/next7?sort=date');
      expect(next7Res.status).toBe(200);
      const next7Body = next7ViewResponseSchema.parse(await next7Res.json());
      expect(next7Body.days[0]!.tasks.map((t) => t.id)).toEqual([goodToday.id, badZoneTask.id]);
      expect(next7Body.days[1]!.tasks.map((t) => t.id)).toEqual([badZoneTomorrow.id]);

      const tagRes = await apiRequest(alice, 'GET', `/tags/${sharedTag.id}/tasks?sort=date`);
      expect(tagRes.status).toBe(200);
      const tagBody = tagTasksResponseSchema.parse(await tagRes.json());
      expect(tagBody.tasks.map((t) => t.id)).toEqual([
        goodToday.id,
        badZoneTask.id,
        badZoneTomorrow.id,
      ]);

      const listRes = await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks?sort=date`);
      expect(listRes.status).toBe(200);
      const listBody = tasksResponseSchema.parse(await listRes.json());
      expect(listBody.tasks.map((t) => t.id)).toEqual([
        goodToday.id,
        badZoneTask.id,
        badZoneTomorrow.id,
      ]);

      // Verify log-safe warnings were emitted for bad stored task zones without leaking task titles
      expect(
        capturedLogs.some(
          (entry) =>
            entry.taskId === badZoneTask.id &&
            entry.errorCode === 'invalid_time_zone' &&
            entry.fallback === 'UTC',
        ),
      ).toBe(true);
      const serializedLogs = JSON.stringify(capturedLogs);
      expect(serializedLogs).not.toContain('Sensitive private task title');
      expect(serializedLogs).not.toContain('Another private title');
      expect(serializedLogs).not.toContain('Mars/Olympus');

      // Now corrupt the user's stored profile time zone as well -> falls back to UTC, never 500
      capturedLogs.length = 0;
      await sql`UPDATE users SET time_zone = 'Mars/Olympus' WHERE id = ${alice.id}`;

      const utcTodayRes = await apiRequest(alice, 'GET', '/views/today?sort=date');
      expect(utcTodayRes.status).toBe(200);
      const utcToday = todayViewResponseSchema.parse(await utcTodayRes.json());
      expect(utcToday.today.map((t) => t.id)).toEqual([goodToday.id, badZoneTask.id]);

      const utcListRes = await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks?sort=date`);
      expect(utcListRes.status).toBe(200);
      expect(tasksResponseSchema.parse(await utcListRes.json()).tasks).toHaveLength(3);

      expect(
        capturedLogs.some(
          (entry) =>
            entry.userId === alice.id &&
            entry.errorCode === 'invalid_time_zone' &&
            entry.fallback === 'UTC',
        ),
      ).toBe(true);
      expect(JSON.stringify(capturedLogs)).not.toContain('Mars/Olympus');
    });
  },
);
