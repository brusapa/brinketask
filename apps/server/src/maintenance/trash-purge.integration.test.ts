import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FolderDto, ListDto, TagDto, TaskDto } from '@brinketask/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { saveLoginState } from '../auth/login-states.js';
import { runMaintenancePurge, startPurge } from '../auth/purge.js';
import { createSession } from '../auth/sessions.js';
import { hashToken } from '../auth/tokens.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import {
  notificationActionTokens,
  notificationDeliveries,
  pushSubscriptions,
  reminderJobs,
} from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import { createLogger } from '../logger.js';
import { instantToDbTimestamp } from '../tasks/clock.js';
import { computeReminderJobIdempotencyKey } from '../tasks/reminder-jobs.js';
import { captureLogger } from '../test/capture-logger.js';
import { computeTrashCutoff, purgeExpiredTrash } from './trash-purge.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  id: string;
  cookie: string;
  inboxId: string;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe.skipIf(!databaseUrl)('30-day trash purge and maintenance (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-purge-'));

  let currentInstant = Temporal.Instant.from('2026-03-01T12:00:00Z');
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
    user: TestUser,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Cookie: user.cookie,
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers.Origin = PUBLIC_URL;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    return Promise.resolve(
      app.fetch(
        new Request(`${PUBLIC_URL}/api/v1${path}`, {
          method,
          headers,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      ),
    );
  }

  beforeAll(async () => {
    await runMigrations(databaseUrl!, migrationsFolder, logger);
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
  });

  beforeEach(async () => {
    currentInstant = Temporal.Instant.from('2026-03-01T12:00:00Z');
    await sql`TRUNCATE users CASCADE`;
    alice = await seedUser('alice-purge', 'Europe/Madrid');
    bob = await seedUser('bob-purge', 'America/New_York');
  });

  afterAll(async () => {
    await appSql.end();
    await sql.end();
    rmSync(staticDir, { recursive: true, force: true });
  });

  it('enforces civil-time-independent 30-day boundaries (29d23h and exact 30d retained, 30d+1s purged across DST)', async () => {
    // 2026-03-01T12:00:00Z -> 2026-03-31T12:00:00Z crosses Europe/Madrid spring-forward (2026-03-29).
    const deleteAt = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = deleteAt;

    const folder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Old Folder' })
    ).json()) as FolderDto;
    const list = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Old List', folderId: folder.id })
    ).json()) as ListDto;
    const tag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'Old Tag' })
    ).json()) as TagDto;

    // Task inside the list to be deleted with the list.
    const listTask = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: list.id, title: 'Task in old list' })
    ).json()) as TaskDto;

    // Standalone deleted parent + subtask in Inbox.
    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: alice.inboxId, title: 'Old parent' })
    ).json()) as TaskDto;
    const subtask = (await (
      await apiRequest(alice, 'POST', '/tasks', { parentId: parent.id, title: 'Old subtask' })
    ).json()) as TaskDto;

    // Active task with a soft-deleted checklist item.
    const activeTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Live task',
        checklist: [{ text: 'To delete' }, { text: 'To keep' }],
      })
    ).json()) as TaskDto;
    const deletedChecklistId = activeTask.checklist[0]!.id;
    const activeChecklistId = activeTask.checklist[1]!.id;

    // Soft-delete everything at T0.
    expect(
      (await apiRequest(alice, 'DELETE', `/tasks/${activeTask.id}/checklist/${deletedChecklistId}`))
        .status,
    ).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`)).status).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/lists/${list.id}`)).status).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/folders/${folder.id}`)).status).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/tags/${tag.id}`)).status).toBe(200);

    // At 29d 23h (719 elapsed hours): nothing is purged (even though Europe/Madrid already passed 30 civil days - 1h).
    const at29d23h = deleteAt.add({ hours: 30 * 24 - 1 });
    expect(await purgeExpiredTrash(db, at29d23h)).toEqual({
      subtasks: 0,
      tasks: 0,
      checklistItems: 0,
      lists: 0,
      folders: 0,
      tags: 0,
      skipped: false,
    });

    // At exact 30d (720 elapsed hours, deleted_at === cutoff): strict `<` means still retained.
    const atExact30d = deleteAt.add({ hours: 30 * 24 });
    expect(computeTrashCutoff(atExact30d).toString()).toBe(deleteAt.toString());
    expect(await purgeExpiredTrash(db, atExact30d)).toEqual({
      subtasks: 0,
      tasks: 0,
      checklistItems: 0,
      lists: 0,
      folders: 0,
      tags: 0,
      skipped: false,
    });

    // At 30d + 1s (720h + 1s): every soft-deleted row is hard-deleted in dependency order.
    const at30dPlus1s = atExact30d.add({ seconds: 1 });
    expect(await purgeExpiredTrash(db, at30dPlus1s)).toEqual({
      subtasks: 1,
      tasks: 2, // parent + listTask
      checklistItems: 1, // standalone deleted checklist item on activeTask
      lists: 1,
      folders: 1,
      tags: 1,
      skipped: false,
    });

    // Idempotent: a second pass deletes 0 rows.
    expect(await purgeExpiredTrash(db, at30dPlus1s)).toEqual({
      subtasks: 0,
      tasks: 0,
      checklistItems: 0,
      lists: 0,
      folders: 0,
      tags: 0,
      skipped: false,
    });

    // Verify deleted rows are physically gone and live rows survived.
    const [remainingTasks] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM tasks WHERE id IN (${listTask.id}, ${parent.id}, ${subtask.id})
    `;
    expect(Number(remainingTasks!.count)).toBe(0);

    const [remainingLists] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM lists WHERE id = ${list.id}
    `;
    expect(Number(remainingLists!.count)).toBe(0);

    const [remainingFolders] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM folders WHERE id = ${folder.id}
    `;
    expect(Number(remainingFolders!.count)).toBe(0);

    const [remainingTags] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM tags WHERE id = ${tag.id}
    `;
    expect(Number(remainingTags!.count)).toBe(0);

    const [remainingChecklist] = await sql<{ id: string }[]>`
      SELECT id FROM checklist_items WHERE task_id = ${activeTask.id}
    `;
    expect(remainingChecklist?.id).toBe(activeChecklistId);
  });

  it('keeps restore working before purge and returns 404 after purge', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    // Task A: soft-deleted and restored within 60 s even after a purge tick runs in between.
    const taskA = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Restorable task',
        dateKind: 'datetime',
        dueDate: '2026-03-05',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 10 }],
      })
    ).json()) as TaskDto;
    const delA = (await (await apiRequest(alice, 'DELETE', `/tasks/${taskA.id}`)).json()) as {
      version: number;
    };

    currentInstant = t0.add({ seconds: 30 });
    expect((await purgeExpiredTrash(db, currentInstant)).tasks).toBe(0);

    const restoreA = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/restore`, {
      version: delA.version,
    });
    expect(restoreA.status).toBe(200);
    const restoredADto = (await restoreA.json()) as TaskDto;
    expect(restoredADto.id).toBe(taskA.id);

    // Task B: soft-deleted, retained in trash at 29d23h (409 cannot_restore), then purged at 30d+1s (404).
    currentInstant = t0;
    const taskB = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Expired trash task',
      })
    ).json()) as TaskDto;
    const delB = (await (await apiRequest(alice, 'DELETE', `/tasks/${taskB.id}`)).json()) as {
      version: number;
    };

    // Refresh Alice's session so it is valid at +29d23h and +31d.
    await sql`
      UPDATE sessions
      SET expires_at = ${instantToDbTimestamp(t0.add({ hours: 40 * 24 }))},
          absolute_expires_at = ${instantToDbTimestamp(t0.add({ hours: 40 * 24 }))}
      WHERE user_id = ${alice.id}
    `;

    // At 29d23h: purge does not delete taskB; restore sees the soft-deleted row and returns 409 cannot_restore.
    currentInstant = t0.add({ hours: 30 * 24 - 1 });
    expect((await purgeExpiredTrash(db, currentInstant)).tasks).toBe(0);
    const prePurgeRestore = await apiRequest(alice, 'POST', `/tasks/${taskB.id}/restore`, {
      version: delB.version,
    });
    expect(prePurgeRestore.status).toBe(409);
    expect(await prePurgeRestore.json()).toEqual({ error: 'cannot_restore' });

    // At 30d+1s: purge hard-deletes taskB; restore and GET now return 404 not_found.
    currentInstant = t0.add({ hours: 30 * 24, seconds: 1 });
    expect((await purgeExpiredTrash(db, currentInstant)).tasks).toBe(1);

    const postPurgeRestore = await apiRequest(alice, 'POST', `/tasks/${taskB.id}/restore`, {
      version: delB.version,
    });
    expect(postPurgeRestore.status).toBe(404);
    expect(await postPurgeRestore.json()).toEqual({ error: 'not_found' });

    const postPurgeGet = await apiRequest(alice, 'GET', `/tasks/${taskB.id}`);
    expect(postPurgeGet.status).toBe(404);
    expect(await postPurgeGet.json()).toEqual({ error: 'not_found' });
  });

  it('cascades purged task graphs (incl. self-FK snooze & reversion chains) while preserving completion and delivery history', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T10:00:00Z');
    currentInstant = t0;

    // 1. Seed a push subscription for Alice and then revoke it (>30d later it MUST survive for delivery FK history).
    const revokedSubId = uuidv7();
    await db.insert(pushSubscriptions).values({
      id: revokedSubId,
      userId: alice.id,
      endpoint: 'https://push.example.com/sub/revoked-history',
      p256dh: 'p256dh-placeholder',
      auth: 'auth-placeholder',
      userAgent: 'vitest',
      platform: 'webpush',
      createdAt: nowDate(),
      revokedAt: nowDate(),
    });

    // 2. Live completed recurring task + completed one-off task: task_completions history MUST survive >30d.
    const liveRecurring = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Live recurring task',
        dateKind: 'allday',
        dueDate: '2026-03-01',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '06:00' }],
      })
    ).json()) as TaskDto;
    const liveCompletion = (await (
      await apiRequest(alice, 'POST', `/tasks/${liveRecurring.id}/complete`, {
        version: liveRecurring.version,
      })
    ).json()) as { completion: { id: string } };

    // Record a historical delivery on the live task referencing the revoked subscription, AND soft-delete
    // that reminder on the live task to verify delivery FK history survives >30d.
    const liveReminderId = liveRecurring.reminders[0]!.id;
    const [existingLiveJob] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${liveRecurring.id} AND occurrence_date = '2026-03-01' LIMIT 1
    `;
    const liveJobId = existingLiveJob!.id;
    await sql`UPDATE reminder_jobs SET status = 'done' WHERE id = ${liveJobId}`;
    const liveDeliveryId = uuidv7();
    await db.insert(notificationDeliveries).values({
      id: liveDeliveryId,
      jobId: liveJobId,
      subscriptionId: revokedSubId,
      status: 'accepted',
      attempts: 1,
      sentAt: nowDate(),
      statusCode: 201,
      tag: `reminder:${liveJobId}`,
    });
    expect(
      (await apiRequest(alice, 'DELETE', `/tasks/${liveRecurring.id}/reminders/${liveReminderId}`))
        .status,
    ).toBe(200);

    // 3. Soft-deleted folder whose previously-attached active list MUST survive when the folder is purged.
    const purgedFolder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Folder to purge' })
    ).json()) as FolderDto;
    const survivingList = (await (
      await apiRequest(alice, 'POST', '/lists', {
        name: 'Surviving list',
        folderId: purgedFolder.id,
      })
    ).json()) as ListDto;
    expect((await apiRequest(alice, 'DELETE', `/folders/${purgedFolder.id}`)).status).toBe(200);

    // 4. Purged parent task with: tag, subtask, checklist, completion + reversion (self-FK),
    //    reminder + snoozed job chain (self-FK) + delivery + action token.
    const tag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'Temp tag' })
    ).json()) as TagDto;
    const doomTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Task to purge with full graph',
        dateKind: 'datetime',
        dueDate: '2026-03-02',
        dueTime: '09:00',
        tagIds: [tag.id],
        checklist: [{ text: 'Doom item' }],
        reminders: [{ kind: 'offset', offsetMinutes: 10 }],
      })
    ).json()) as TaskDto;
    const doomSub = (await (
      await apiRequest(alice, 'POST', '/tasks', { parentId: doomTask.id, title: 'Doom subtask' })
    ).json()) as TaskDto;

    // Complete + undo doomTask so task_completions has BOTH a completed row AND a reverted row (reverts_id FK).
    const doomComp = (await (
      await apiRequest(alice, 'POST', `/tasks/${doomTask.id}/complete`, {
        version: doomTask.version,
      })
    ).json()) as { completion: { id: string }; task: TaskDto };
    const doomUndo = (await (
      await apiRequest(alice, 'POST', `/tasks/${doomTask.id}/undo`, {
        completionId: doomComp.completion.id,
      })
    ).json()) as { task: TaskDto };

    // Add a snoozed job chain (job1 -> job2 via snoozed_from_job_id self-FK) + delivery + action token.
    const doomRemId = doomTask.reminders[0]!.id;
    const job1Id = uuidv7();
    const job2Id = uuidv7();
    await db.insert(reminderJobs).values([
      {
        id: job1Id,
        reminderId: doomRemId,
        taskId: doomTask.id,
        userId: alice.id,
        occurrenceDate: '2026-03-02',
        occurrenceTime: '09:00:00',
        fireAt: nowDate(),
        status: 'done',
        generation: 99,
        snoozedFromJobId: null,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: doomRemId,
          occurrenceDate: '2026-03-02',
          occurrenceTime: '09:00:00',
          generation: 99,
          snoozedFromJobId: null,
        }),
      },
      {
        id: job2Id,
        reminderId: doomRemId,
        taskId: doomTask.id,
        userId: alice.id,
        occurrenceDate: '2026-03-02',
        occurrenceTime: '09:00:00',
        fireAt: instantToDbTimestamp(t0.add({ minutes: 10 })),
        status: 'cancelled',
        generation: 99,
        snoozedFromJobId: job1Id,
        idempotencyKey: computeReminderJobIdempotencyKey({
          reminderId: doomRemId,
          occurrenceDate: '2026-03-02',
          occurrenceTime: '09:00:00',
          generation: 99,
          snoozedFromJobId: job1Id,
        }),
      },
    ]);
    const doomDeliveryId = uuidv7();
    await db.insert(notificationDeliveries).values({
      id: doomDeliveryId,
      jobId: job1Id,
      subscriptionId: revokedSubId,
      status: 'accepted',
      attempts: 1,
      sentAt: nowDate(),
      statusCode: 201,
      tag: `reminder:${job1Id}`,
    });
    await db.insert(notificationActionTokens).values({
      tokenHash: hashToken('doom-action-token-placeholder-0123456789abcdef'),
      userId: alice.id,
      jobId: job1Id,
      deliveryId: doomDeliveryId,
      generation: doomUndo.task.version,
      allowedActions: ['complete', 'snooze_10m'],
      expiresAt: instantToDbTimestamp(t0.add({ hours: 24 })),
      usedAt: null,
    });

    // Soft-delete doomTask at T0 (cascades soft-delete to doomSub).
    expect((await apiRequest(alice, 'DELETE', `/tasks/${doomTask.id}`)).status).toBe(200);

    // Bob has a live task and a recently deleted task (deleted at T0 + 20d) that MUST both survive.
    const bobLive = (await (
      await apiRequest(bob, 'POST', '/tasks', { listId: bob.inboxId, title: 'Bob live task' })
    ).json()) as TaskDto;
    const bobRecent = (await (
      await apiRequest(bob, 'POST', '/tasks', { listId: bob.inboxId, title: 'Bob recent trash' })
    ).json()) as TaskDto;
    currentInstant = t0.add({ hours: 20 * 24 });
    expect((await apiRequest(bob, 'DELETE', `/tasks/${bobRecent.id}`)).status).toBe(200);

    // Run purge at T0 + 45d (doomTask/doomSub/purgedFolder are 45d old; bobRecent is only 25d old!).
    const purgeTime = t0.add({ hours: 45 * 24 });
    const counts = await purgeExpiredTrash(db, purgeTime);
    expect(counts).toEqual({
      subtasks: 1,
      tasks: 1,
      checklistItems: 0,
      lists: 0,
      folders: 1,
      tags: 0,
      skipped: false,
    });

    // Verify full cascade of doomTask + doomSub: zero remaining rows in dependent tables.
    const [doomRows] = await sql<{ count: string }[]>`
      SELECT (
        (SELECT count(*) FROM tasks WHERE id IN (${doomTask.id}, ${doomSub.id})) +
        (SELECT count(*) FROM task_tags WHERE task_id IN (${doomTask.id}, ${doomSub.id})) +
        (SELECT count(*) FROM checklist_items WHERE task_id IN (${doomTask.id}, ${doomSub.id})) +
        (SELECT count(*) FROM reminders WHERE task_id IN (${doomTask.id}, ${doomSub.id})) +
        (SELECT count(*) FROM reminder_jobs WHERE task_id IN (${doomTask.id}, ${doomSub.id})) +
        (SELECT count(*) FROM notification_deliveries WHERE id = ${doomDeliveryId}) +
        (SELECT count(*) FROM notification_action_tokens WHERE job_id = ${job1Id}) +
        (SELECT count(*) FROM task_completions WHERE task_id IN (${doomTask.id}, ${doomSub.id}))
      )::text AS count
    `;
    expect(Number(doomRows!.count)).toBe(0);

    // Verify everything that MUST survive actually survived intact!
    const [survivingCompletion] = await sql<{ id: string }[]>`
      SELECT id FROM task_completions WHERE id = ${liveCompletion.completion.id}
    `;
    expect(survivingCompletion?.id).toBe(liveCompletion.completion.id);

    const [survivingSub] = await sql<{ id: string; revoked_at: Date | null }[]>`
      SELECT id, revoked_at FROM push_subscriptions WHERE id = ${revokedSubId}
    `;
    expect(survivingSub?.id).toBe(revokedSubId);
    expect(survivingSub?.revoked_at).not.toBeNull();

    const [survivingDelivery] = await sql<{ id: string }[]>`
      SELECT id FROM notification_deliveries WHERE id = ${liveDeliveryId}
    `;
    expect(survivingDelivery?.id).toBe(liveDeliveryId);

    const [survivingListRow] = await sql<{ id: string; folder_id: string | null }[]>`
      SELECT id, folder_id FROM lists WHERE id = ${survivingList.id}
    `;
    expect(survivingListRow).toEqual({ id: survivingList.id, folder_id: null });

    const [bobRows] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM tasks WHERE id IN (${bobLive.id}, ${bobRecent.id})
    `;
    expect(Number(bobRows!.count)).toBe(2);
  });

  it('drains multi-batch purges with bounded transactions and coordinates concurrent purgers safely', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    // Seed 3 deleted lists, 3 deleted folders, 3 deleted tags, and 5 deleted parents each with 1 deleted subtask.
    for (let i = 0; i < 3; i += 1) {
      const f = (await (
        await apiRequest(alice, 'POST', '/folders', { name: `Batch folder ${i}` })
      ).json()) as FolderDto;
      const l = (await (
        await apiRequest(alice, 'POST', '/lists', { name: `Batch list ${i}`, folderId: f.id })
      ).json()) as ListDto;
      const tg = (await (
        await apiRequest(alice, 'POST', '/tags', { name: `Batch tag ${i}` })
      ).json()) as TagDto;
      expect((await apiRequest(alice, 'DELETE', `/lists/${l.id}`)).status).toBe(200);
      expect((await apiRequest(alice, 'DELETE', `/folders/${f.id}`)).status).toBe(200);
      expect((await apiRequest(alice, 'DELETE', `/tags/${tg.id}`)).status).toBe(200);
    }

    for (let i = 0; i < 5; i += 1) {
      const p = (await (
        await apiRequest(alice, 'POST', '/tasks', { listId: alice.inboxId, title: `Batch P${i}` })
      ).json()) as TaskDto;
      await apiRequest(alice, 'POST', '/tasks', { parentId: p.id, title: `Batch S${i}` });
      expect((await apiRequest(alice, 'DELETE', `/tasks/${p.id}`)).status).toBe(200);
    }

    const purgeAt = t0.add({ hours: 31 * 24 });

    // 1. Test maxBatchesPerStage=1 with batchSize=2: only 2 subtasks deleted first, and parent tasks
    //    whose subtasks remain are NOT prematurely deleted; parents without subtasks (2 of them) can be deleted.
    const partial = await purgeExpiredTrash(db, purgeAt, {
      batchSize: 2,
      maxBatchesPerStage: 1,
    });
    expect(partial).toEqual({
      subtasks: 2,
      tasks: 2,
      checklistItems: 0,
      lists: 2,
      folders: 2,
      tags: 2,
      skipped: false,
    });

    // 2. Deterministic two-purger concurrency test with two separate DB pools (no sleeps).
    const purger1Sql = createSql(databaseUrl!, { max: 2 });
    const purger2Sql = createSql(databaseUrl!, { max: 2 });
    const purger1Db = createDb(purger1Sql);
    const purger2Db = createDb(purger2Sql);
    const lockAcquired = deferred<void>();
    const releaseLock = deferred<void>();
    let pausedOnce = false;

    try {
      const purger1Promise = purgeExpiredTrash(purger1Db, purgeAt, {
        batchSize: 2,
        testHooks: {
          afterAdvisoryLock: async ({ stage, batchIndex }) => {
            if (!pausedOnce && stage === 'subtasks' && batchIndex === 0) {
              pausedOnce = true;
              lockAcquired.resolve();
              await releaseLock.promise;
            }
          },
        },
      });

      const first = await Promise.race([
        lockAcquired.promise.then(() => 'locked' as const),
        purger1Promise.then(() => 'settled' as const),
      ]);
      expect(first).toBe('locked');

      // While purger 1 holds the advisory lock, purger 2 yields immediately without blocking or failing.
      const purger2Result = await purgeExpiredTrash(purger2Db, purgeAt, { batchSize: 2 });
      expect(purger2Result).toEqual({
        subtasks: 0,
        tasks: 0,
        checklistItems: 0,
        lists: 0,
        folders: 0,
        tags: 0,
        skipped: true,
      });

      releaseLock.resolve();
      const purger1Result = await purger1Promise;
      expect(purger1Result).toEqual({
        subtasks: 3,
        tasks: 3,
        checklistItems: 0,
        lists: 1,
        folders: 1,
        tags: 1,
        skipped: false,
      });

      // Both purgers running again are idempotent no-ops.
      const [p1After, p2After] = await Promise.all([
        purgeExpiredTrash(purger1Db, purgeAt, { batchSize: 2 }),
        purgeExpiredTrash(purger2Db, purgeAt, { batchSize: 2 }),
      ]);
      expect(p1After.subtasks + p2After.subtasks).toBe(0);
      expect(p1After.tasks + p2After.tasks).toBe(0);
      expect(p1After.lists + p2After.lists).toBe(0);
      expect(p1After.folders + p2After.folders).toBe(0);
      expect(p1After.tags + p2After.tags).toBe(0);
    } finally {
      releaseLock.resolve();
      await Promise.all([purger1Sql.end(), purger2Sql.end()]);
    }
  });

  it('runs unified maintenance loop (sessions, OIDC states, action tokens, 30-day trash) and logs structured counts', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    // Seed expired OIDC login state + expired action token + soft-deleted task.
    await saveLoginState(
      db,
      {
        state: 'expired-oidc-state-1',
        browserBindingHash: hashToken('binding-token-0123456789abcdef0123456789abcdef'),
        nonce: 'nonce-1',
        pkceVerifier: 'verifier-secret-must-never-appear-in-logs',
        redirectTo: '/',
      },
      nowDate(),
    );

    const liveTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Task for token maintenance',
        dateKind: 'allday',
        dueDate: '2026-03-02',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '06:00' }],
      })
    ).json()) as TaskDto;

    const subId = uuidv7();
    await db.insert(pushSubscriptions).values({
      id: subId,
      userId: alice.id,
      endpoint: 'https://push.example.com/sub/maint-loop',
      p256dh: 'p256dh-placeholder',
      auth: 'auth-placeholder',
      userAgent: 'vitest',
      platform: 'webpush',
      createdAt: nowDate(),
    });
    const [job] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${liveTask.id} LIMIT 1
    `;
    const delivId = uuidv7();
    await db.insert(notificationDeliveries).values({
      id: delivId,
      jobId: job!.id,
      subscriptionId: subId,
      status: 'accepted',
      attempts: 1,
      sentAt: nowDate(),
      statusCode: 201,
      tag: `reminder:${job!.id}`,
    });
    await db.insert(notificationActionTokens).values({
      tokenHash: hashToken('maint-action-token-0123456789abcdef0123456789'),
      userId: alice.id,
      jobId: job!.id,
      deliveryId: delivId,
      generation: 1,
      allowedActions: ['complete'],
      expiresAt: instantToDbTimestamp(t0.add({ hours: 24 })),
      usedAt: null,
    });

    const trashTask = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: alice.inboxId, title: 'Old trash task' })
    ).json()) as TaskDto;
    expect((await apiRequest(alice, 'DELETE', `/tasks/${trashTask.id}`)).status).toBe(200);

    // Advance clock past 30 days (both sessions, OIDC state, action token, and trash task are now eligible).
    const later = t0.add({ hours: 31 * 24 });
    const captured = captureLogger('info');
    const stop = startPurge(db, captured.logger, {
      intervalMs: 60_000,
      now: () => later,
    });
    // Wait for the immediate startup maintenance pass to complete cleanly.
    await stop();

    const parsedLogs = captured.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const summaryLog = parsedLogs.find((entry) => entry.msg === 'maintenance purge completed');
    expect(summaryLog).toBeDefined();
    expect(summaryLog).toMatchObject({
      sessions: 2, // alice + bob initial sessions expired after 30d
      loginStates: 1,
      actionTokens: 1,
      trash: {
        subtasks: 0,
        tasks: 1,
        checklistItems: 0,
        lists: 0,
        folders: 0,
        tags: 0,
        skipped: false,
      },
    });
    expect(captured.text()).not.toContain('verifier-secret');

    // Re-running maintenance directly is idempotent.
    expect(await runMaintenancePurge(db, later)).toEqual({
      sessions: 0,
      loginStates: 0,
      actionTokens: 0,
      trash: {
        subtasks: 0,
        tasks: 0,
        checklistItems: 0,
        lists: 0,
        folders: 0,
        tags: 0,
        skipped: false,
      },
    });
  });
});
