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
  taskCompletions,
  taskTags,
} from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import { createLogger } from '../logger.js';
import { purgeActionTokensBatch } from '../push/action-tokens.js';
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
    //    Lists spend their 2-row budget draining the 2 locked lists' owner list_members first (0 list rows yet).
    const partial = await purgeExpiredTrash(db, purgeAt, {
      batchSize: 2,
      maxBatchesPerStage: 1,
    });
    expect(partial).toEqual({
      subtasks: 2,
      tasks: 2,
      checklistItems: 0,
      lists: 0,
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
        lists: 3,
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

  it('bounds dependent cascade fan-out per transaction for tags and tasks with more dependents than batchSize', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;
    const batchSize = 4;

    // --- 1. Single soft-deleted tag with 11 task_tags (> batchSize) ---
    // Note: DELETE /tags clears task_tags on live tasks today, so seed residual task_tags directly
    // on the soft-deleted tag to guard the purge job itself against unbounded tag->task_tags cascades.
    const heavyTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'Heavy Tag' })
    ).json()) as TagDto;
    const taggedTaskIds: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      const task = (await (
        await apiRequest(alice, 'POST', '/tasks', {
          listId: alice.inboxId,
          title: `Tagged live task ${i}`,
        })
      ).json()) as TaskDto;
      taggedTaskIds.push(task.id);
    }
    expect((await apiRequest(alice, 'DELETE', `/tags/${heavyTag.id}`)).status).toBe(200);
    await db
      .insert(taskTags)
      .values(taggedTaskIds.map((taskId) => ({ taskId, tagId: heavyTag.id })));

    const countTagGraph = async (tagId: string) => {
      const [row] = await sql<{ tags: string; task_tags: string }[]>`
        SELECT
          (SELECT count(*)::text FROM tags WHERE id = ${tagId}) AS tags,
          (SELECT count(*)::text FROM task_tags WHERE tag_id = ${tagId}) AS task_tags
      `;
      return {
        tags: Number(row!.tags),
        taskTags: Number(row!.task_tags),
        total: Number(row!.tags) + Number(row!.task_tags),
      };
    };

    const purgeAt = t0.add({ hours: 31 * 24 });
    let tagState = await countTagGraph(heavyTag.id);
    expect(tagState).toEqual({ tags: 1, taskTags: 11, total: 12 });

    const tagDeltas: number[] = [];
    let tagPasses = 0;
    while (tagState.total > 0) {
      tagPasses += 1;
      expect(tagPasses).toBeLessThanOrEqual(20);
      const res = await purgeExpiredTrash(db, purgeAt, {
        batchSize,
        maxBatchesPerStage: 1,
      });
      const nextState = await countTagGraph(heavyTag.id);
      const delta = tagState.total - nextState.total;
      expect(delta, `tag pass ${tagPasses} deleted ${delta} rows (> ${batchSize})`).toBeGreaterThan(
        0,
      );
      expect(
        delta,
        `tag pass ${tagPasses} deleted ${delta} rows (> ${batchSize})`,
      ).toBeLessThanOrEqual(batchSize);
      if (nextState.taskTags > 0) {
        expect(nextState.tags).toBe(1);
        expect(res.tags).toBe(0);
      } else {
        expect(nextState.tags).toBe(0);
        expect(res.tags).toBe(1);
      }
      tagDeltas.push(delta);
      tagState = nextState;
    }
    // 11 task_tags + 1 tag = 12 rows at budget 4 -> exactly 3 passes of 4 rows each.
    expect(tagDeltas).toEqual([4, 4, 4]);
    const [survivingTaggedTasks] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM tasks WHERE id = ANY(${taggedTaskIds}::uuid[])
    `;
    expect(Number(survivingTaggedTasks!.count)).toBe(11);

    // --- 2. Single soft-deleted task with high-fan-out dependents (> batchSize) ---
    const subId = uuidv7();
    await db.insert(pushSubscriptions).values({
      id: subId,
      userId: alice.id,
      endpoint: 'https://push.example.com/sub/heavy-task',
      p256dh: 'p256dh-placeholder',
      auth: 'auth-placeholder',
      userAgent: 'vitest',
      platform: 'webpush',
      createdAt: nowDate(),
    });

    const liveTags: TagDto[] = [];
    for (let i = 0; i < 6; i += 1) {
      liveTags.push(
        (await (
          await apiRequest(alice, 'POST', '/tags', { name: `Live Tag ${i}` })
        ).json()) as TagDto,
      );
    }

    const heavyTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Heavy history task',
        dateKind: 'datetime',
        dueDate: '2026-03-02',
        dueTime: '09:00',
        tagIds: liveTags.map((t) => t.id),
        checklist: Array.from({ length: 6 }, (_, i) => ({ text: `Check ${i}` })),
        reminders: [
          { kind: 'offset', offsetMinutes: 0 },
          { kind: 'offset', offsetMinutes: 10 },
          { kind: 'offset', offsetMinutes: 30 },
        ],
      })
    ).json()) as TaskDto;

    // Seed 11 task_completions including a self-FK reverts_id pair.
    const revertedTargetId = uuidv7();
    await db.insert(taskCompletions).values([
      ...Array.from({ length: 9 }, (_, i) => ({
        id: uuidv7(),
        taskId: heavyTask.id,
        occurrenceDate: `2026-02-${String(10 + i).padStart(2, '0')}`,
        occurrenceTime: '09:00:00',
        completedAt: instantToDbTimestamp(t0.subtract({ hours: 24 * (10 - i) })),
        completedBy: alice.id,
        kind: 'completed',
        revertsId: null,
        snapshot: { taskVersion: i + 1 },
      })),
      {
        id: revertedTargetId,
        taskId: heavyTask.id,
        occurrenceDate: '2026-02-25',
        occurrenceTime: '09:00:00',
        completedAt: instantToDbTimestamp(t0.subtract({ hours: 48 })),
        completedBy: alice.id,
        kind: 'completed',
        revertsId: null,
        snapshot: { taskVersion: 10 },
      },
      {
        id: uuidv7(),
        taskId: heavyTask.id,
        occurrenceDate: '2026-02-25',
        occurrenceTime: '09:00:00',
        completedAt: instantToDbTimestamp(t0.subtract({ hours: 47 })),
        completedBy: alice.id,
        kind: 'reverted',
        revertsId: revertedTargetId,
        snapshot: { taskVersion: 11 },
      },
    ]);

    // Seed 11 reminder_jobs including a 3-deep snooze chain (root -> snooze1 -> snooze2),
    // plus 6 notification_deliveries and 6 notification_action_tokens.
    const remId = heavyTask.reminders[0]!.id;
    const jobIds = Array.from({ length: 11 }, () => uuidv7());
    await db.insert(reminderJobs).values(
      jobIds.map((jobId, i) => {
        const snoozedFromJobId = i === 1 ? jobIds[0]! : i === 2 ? jobIds[1]! : null;
        return {
          id: jobId,
          reminderId: remId,
          taskId: heavyTask.id,
          userId: alice.id,
          occurrenceDate: '2026-03-02',
          occurrenceTime: '09:00:00',
          fireAt: instantToDbTimestamp(t0.add({ minutes: i * 5 })),
          status: 'done',
          generation: 100 + i,
          snoozedFromJobId,
          idempotencyKey: computeReminderJobIdempotencyKey({
            reminderId: remId,
            occurrenceDate: '2026-03-02',
            occurrenceTime: '09:00:00',
            generation: 100 + i,
            snoozedFromJobId,
          }),
        };
      }),
    );

    const deliveryIds = Array.from({ length: 6 }, () => uuidv7());
    await db.insert(notificationDeliveries).values(
      deliveryIds.map((deliveryId, i) => ({
        id: deliveryId,
        jobId: jobIds[i]!,
        subscriptionId: subId,
        status: 'accepted',
        attempts: 1,
        sentAt: nowDate(),
        statusCode: 201,
        tag: `reminder:${jobIds[i]!}`,
      })),
    );
    await db.insert(notificationActionTokens).values(
      deliveryIds.map((deliveryId, i) => ({
        tokenHash: hashToken(`heavy-task-token-${i}-0123456789abcdef`),
        userId: alice.id,
        jobId: jobIds[i]!,
        deliveryId,
        generation: 100 + i,
        allowedActions: ['complete'],
        expiresAt: instantToDbTimestamp(t0.add({ hours: 24 })),
        usedAt: null,
      })),
    );

    expect((await apiRequest(alice, 'DELETE', `/tasks/${heavyTask.id}`)).status).toBe(200);

    const countTaskGraph = async (taskId: string) => {
      const [row] = await sql<
        {
          tasks: string;
          completions: string;
          reminders: string;
          jobs: string;
          deliveries: string;
          tokens: string;
          checklist: string;
          task_tags: string;
        }[]
      >`
        SELECT
          (SELECT count(*)::text FROM tasks WHERE id = ${taskId}) AS tasks,
          (SELECT count(*)::text FROM task_completions WHERE task_id = ${taskId}) AS completions,
          (SELECT count(*)::text FROM reminders WHERE task_id = ${taskId}) AS reminders,
          (SELECT count(*)::text FROM reminder_jobs WHERE task_id = ${taskId}) AS jobs,
          (SELECT count(*)::text FROM notification_deliveries nd JOIN reminder_jobs rj ON rj.id = nd.job_id WHERE rj.task_id = ${taskId}) AS deliveries,
          (SELECT count(*)::text FROM notification_action_tokens nat JOIN reminder_jobs rj ON rj.id = nat.job_id WHERE rj.task_id = ${taskId}) AS tokens,
          (SELECT count(*)::text FROM checklist_items WHERE task_id = ${taskId}) AS checklist,
          (SELECT count(*)::text FROM task_tags WHERE task_id = ${taskId}) AS task_tags
      `;
      const counts = {
        tasks: Number(row!.tasks),
        completions: Number(row!.completions),
        reminders: Number(row!.reminders),
        jobs: Number(row!.jobs),
        deliveries: Number(row!.deliveries),
        tokens: Number(row!.tokens),
        checklist: Number(row!.checklist),
        taskTags: Number(row!.task_tags),
      };
      return {
        ...counts,
        dependents:
          counts.completions +
          counts.reminders +
          counts.jobs +
          counts.deliveries +
          counts.tokens +
          counts.checklist +
          counts.taskTags,
        total:
          counts.tasks +
          counts.completions +
          counts.reminders +
          counts.jobs +
          counts.deliveries +
          counts.tokens +
          counts.checklist +
          counts.taskTags,
      };
    };

    let taskState = await countTaskGraph(heavyTask.id);
    expect(taskState.tasks).toBe(1);
    expect(taskState.dependents).toBeGreaterThan(batchSize * 10);

    let taskPasses = 0;
    let deletedParentPasses = 0;
    while (taskState.total > 0) {
      taskPasses += 1;
      expect(taskPasses).toBeLessThanOrEqual(40);
      const res = await purgeExpiredTrash(db, purgeAt, {
        batchSize,
        maxBatchesPerStage: 1,
      });
      const nextState = await countTaskGraph(heavyTask.id);
      const delta = taskState.total - nextState.total;
      expect(
        delta,
        `task pass ${taskPasses} deleted ${delta} rows (> ${batchSize})`,
      ).toBeGreaterThan(0);
      expect(
        delta,
        `task pass ${taskPasses} deleted ${delta} rows (> ${batchSize})`,
      ).toBeLessThanOrEqual(batchSize);
      if (nextState.dependents > 0) {
        expect(nextState.tasks).toBe(1);
        expect(res.tasks).toBe(0);
      } else if (nextState.tasks === 1) {
        // Final dependent rows filled the entire batchSize budget; parent deletes in the next pass.
        expect(delta).toBe(batchSize);
        expect(res.tasks).toBe(0);
      } else {
        expect(nextState.tasks).toBe(0);
        expect(res.tasks).toBe(1);
        deletedParentPasses += 1;
      }
      taskState = nextState;
    }
    expect(taskPasses).toBeGreaterThan(10);
    expect(deletedParentPasses).toBe(1);

    // Live tags and push subscription survived intact.
    const [survivingTags] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM tags WHERE id = ANY(${liveTags.map((t) => t.id)}::uuid[])
    `;
    expect(Number(survivingTags!.count)).toBe(6);
    const [survivingSub] = await sql<{ count: string }[]>`
      SELECT count(*)::text AS count FROM push_subscriptions WHERE id = ${subId}
    `;
    expect(Number(survivingSub!.count)).toBe(1);

    // --- 3. Single full purgeExpiredTrash call drains a multi-pass tag and task cleanly ---
    const drainTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'Full Drain Tag' })
    ).json()) as TagDto;
    expect((await apiRequest(alice, 'DELETE', `/tags/${drainTag.id}`)).status).toBe(200);
    await db
      .insert(taskTags)
      .values(taggedTaskIds.slice(0, 9).map((taskId) => ({ taskId, tagId: drainTag.id })));

    const drainTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Full drain task',
      })
    ).json()) as TaskDto;
    await db.insert(taskCompletions).values(
      Array.from({ length: 9 }, (_, i) => ({
        id: uuidv7(),
        taskId: drainTask.id,
        occurrenceDate: `2026-02-${String(10 + i).padStart(2, '0')}`,
        occurrenceTime: null,
        completedAt: instantToDbTimestamp(t0.subtract({ hours: 24 * (10 - i) })),
        completedBy: alice.id,
        kind: 'completed',
        revertsId: null,
        snapshot: { taskVersion: i + 1 },
      })),
    );
    expect((await apiRequest(alice, 'DELETE', `/tasks/${drainTask.id}`)).status).toBe(200);

    const observedBatches: { stage: string; batchIndex: number }[] = [];
    const fullDrainResult = await purgeExpiredTrash(db, purgeAt, {
      batchSize,
      testHooks: {
        afterAdvisoryLock: ({ stage, batchIndex }) => {
          if (stage === 'tasks' || stage === 'tags') {
            observedBatches.push({ stage, batchIndex });
          }
        },
      },
    });
    expect(fullDrainResult).toEqual({
      subtasks: 0,
      tasks: 1,
      checklistItems: 0,
      lists: 0,
      folders: 0,
      tags: 1,
      skipped: false,
    });
    // 9 dependents + 1 parent = 10 rows at batchSize 4 -> at least 3 batch transactions per stage.
    expect(observedBatches.filter((b) => b.stage === 'tasks').length).toBeGreaterThanOrEqual(3);
    expect(observedBatches.filter((b) => b.stage === 'tags').length).toBeGreaterThanOrEqual(3);
    expect((await countTagGraph(drainTag.id)).total).toBe(0);
    expect((await countTaskGraph(drainTask.id)).total).toBe(0);
  });

  it('purges action tokens in deterministic token_hash order with FOR UPDATE SKIP LOCKED', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    const liveTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Task for action-token skip-locked test',
        dateKind: 'allday',
        dueDate: '2026-03-02',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '06:00' }],
      })
    ).json()) as TaskDto;

    const [job] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${liveTask.id} LIMIT 1
    `;
    const expiredAt = instantToDbTimestamp(t0.add({ hours: 1 }));
    // Insert out of lexical order so ORDER BY token_hash ASC is actually exercised.
    // Each unused token belongs to its own (job, subscription) delivery per the partial unique index.
    const hashes = ['tok-hash-c', 'tok-hash-a', 'tok-hash-b'];
    const tokenRows: Array<typeof notificationActionTokens.$inferInsert> = [];
    for (let i = 0; i < hashes.length; i += 1) {
      const subId = uuidv7();
      const delivId = uuidv7();
      await db.insert(pushSubscriptions).values({
        id: subId,
        userId: alice.id,
        endpoint: `https://push.example.com/sub/token-skip-locked-${i}`,
        p256dh: 'p256dh-placeholder',
        auth: 'auth-placeholder',
        userAgent: 'vitest',
        platform: 'webpush',
        createdAt: nowDate(),
      });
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
      tokenRows.push({
        tokenHash: hashes[i]!,
        userId: alice.id,
        jobId: job!.id,
        deliveryId: delivId,
        generation: 1,
        allowedActions: ['complete'],
        expiresAt: expiredAt,
        usedAt: null,
      });
    }
    await db.insert(notificationActionTokens).values(tokenRows);

    const holderSql = createSql(databaseUrl!, { max: 1 });
    const purgerSql = createSql(databaseUrl!, { max: 1 });
    const purgerDb = createDb(purgerSql);
    const lockHeld = deferred<void>();
    const releaseLock = deferred<void>();
    const purgeAt = t0.add({ hours: 2 });

    try {
      // Fail fast if purgeActionTokensBatch ever blocks on the locked row instead of skipping it.
      await purgerSql`SET lock_timeout = '500ms'`;

      const holderPromise = holderSql.begin(async (tx) => {
        await tx`
          SELECT token_hash FROM notification_action_tokens
          WHERE token_hash = 'tok-hash-a'
          FOR UPDATE
        `;
        lockHeld.resolve();
        await releaseLock.promise;
      });

      const raced = await Promise.race([
        lockHeld.promise.then(() => 'locked' as const),
        holderPromise.then(() => 'settled' as const),
      ]);
      expect(raced).toBe('locked');

      // While tok-hash-a is locked, batchSize=1 must skip it without blocking and delete tok-hash-b (next in token_hash order).
      expect(await purgeActionTokensBatch(purgerDb, purgeAt, 1)).toBe(1);
      const afterFirst = await sql<{ token_hash: string }[]>`
        SELECT token_hash FROM notification_action_tokens ORDER BY token_hash ASC
      `;
      expect(afterFirst.map((r) => r.token_hash)).toEqual(['tok-hash-a', 'tok-hash-c']);

      releaseLock.resolve();
      await holderPromise;

      // Once tok-hash-a is unlocked, ORDER BY token_hash ASC picks tok-hash-a before tok-hash-c.
      expect(await purgeActionTokensBatch(purgerDb, purgeAt, 1)).toBe(1);
      const afterSecond = await sql<{ token_hash: string }[]>`
        SELECT token_hash FROM notification_action_tokens ORDER BY token_hash ASC
      `;
      expect(afterSecond.map((r) => r.token_hash)).toEqual(['tok-hash-c']);

      // Final pass drains tok-hash-c.
      expect(await purgeActionTokensBatch(purgerDb, purgeAt, 1)).toBe(1);
      const afterThird = await sql<{ token_hash: string }[]>`
        SELECT token_hash FROM notification_action_tokens ORDER BY token_hash ASC
      `;
      expect(afterThird).toEqual([]);
    } finally {
      releaseLock.resolve();
      await Promise.all([holderSql.end(), purgerSql.end()]);
    }
  });

  it('bounds list + list_members deletions to batchSize = 1 per pass and drains across multiple passes', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    const expiredList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Expired Empty List' })
    ).json()) as ListDto;
    expect((await apiRequest(alice, 'DELETE', `/lists/${expiredList.id}`)).status).toBe(200);

    const countListGraph = async (listId: string) => {
      const [row] = await sql<{ lists: string; list_members: string }[]>`
        SELECT
          (SELECT count(*)::text FROM lists WHERE id = ${listId}) AS lists,
          (SELECT count(*)::text FROM list_members WHERE list_id = ${listId}) AS list_members
      `;
      return {
        lists: Number(row!.lists),
        listMembers: Number(row!.list_members),
        total: Number(row!.lists) + Number(row!.list_members),
      };
    };

    const purgeAt = t0.add({ hours: 31 * 24 });
    let state = await countListGraph(expiredList.id);
    expect(state).toEqual({ lists: 1, listMembers: 1, total: 2 });

    const deltas: number[] = [];
    let passes = 0;
    while (state.total > 0) {
      passes += 1;
      expect(passes).toBeLessThanOrEqual(10);
      const res = await purgeExpiredTrash(db, purgeAt, {
        batchSize: 1,
        maxBatchesPerStage: 1,
      });
      const nextState = await countListGraph(expiredList.id);
      const delta = state.total - nextState.total;
      expect(delta, `list pass ${passes} deleted ${delta} rows (> 1)`).toBe(1);
      if (nextState.listMembers > 0 || nextState.lists === 1) {
        expect(nextState.lists).toBe(1);
        expect(nextState.listMembers).toBe(0);
        expect(res.lists).toBe(0);
      } else {
        expect(nextState.lists).toBe(0);
        expect(res.lists).toBe(1);
      }
      deltas.push(delta);
      state = nextState;
    }
    expect(passes).toBe(2);
    expect(deltas).toEqual([1, 1]);

    // Also verify a single purgeExpiredTrash call with batchSize = 1 completes the stage over multiple passes.
    currentInstant = t0;
    const secondList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Second Expired Empty List' })
    ).json()) as ListDto;
    expect((await apiRequest(alice, 'DELETE', `/lists/${secondList.id}`)).status).toBe(200);
    expect(await countListGraph(secondList.id)).toEqual({ lists: 1, listMembers: 1, total: 2 });

    const listBatches: number[] = [];
    const fullRes = await purgeExpiredTrash(db, purgeAt, {
      batchSize: 1,
      testHooks: {
        afterAdvisoryLock: ({ stage, batchIndex }) => {
          if (stage === 'lists') {
            listBatches.push(batchIndex);
          }
        },
      },
    });
    expect(fullRes).toEqual({
      subtasks: 0,
      tasks: 0,
      checklistItems: 0,
      lists: 1,
      folders: 0,
      tags: 0,
      skipped: false,
    });
    // Pass 0 deletes list_members, pass 1 deletes list, pass 2 sees empty batch (since locked.length === batchSize).
    expect(listBatches).toEqual([0, 1, 2]);
    expect(await countListGraph(secondList.id)).toEqual({ lists: 0, listMembers: 0, total: 0 });
  });

  it('stops folders purge stage immediately without spinning when a soft-deleted list row is locked', async () => {
    const t0 = Temporal.Instant.from('2026-03-01T12:00:00Z');
    currentInstant = t0;

    const folder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Locked List Folder' })
    ).json()) as FolderDto;
    const list = (await (
      await apiRequest(alice, 'POST', '/lists', {
        name: 'Locked Deleted List',
        folderId: folder.id,
      })
    ).json()) as ListDto;

    expect((await apiRequest(alice, 'DELETE', `/lists/${list.id}`)).status).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/folders/${folder.id}`)).status).toBe(200);

    // Seed the defensive Stage 5 state: expired folder still referenced by a non-expired
    // soft-deleted list (so Stage 4 leaves the list alone and Stage 5 must detach it).
    const recentDeletedAt = instantToDbTimestamp(t0.add({ hours: 10 * 24 }));
    await sql`
      UPDATE lists
      SET folder_id = ${folder.id}, deleted_at = ${recentDeletedAt}
      WHERE id = ${list.id}
    `;

    const holderSql = createSql(databaseUrl!, { max: 1 });
    const purgerSql = createSql(databaseUrl!, { max: 1 });
    const purgerDb = createDb(purgerSql);
    const lockHeld = deferred<void>();
    const releaseLock = deferred<void>();
    const purgeAt = t0.add({ hours: 31 * 24 });

    try {
      // Fail fast if Stage 5 ever blocks on the locked list row instead of skipping it.
      await purgerSql`SET lock_timeout = '500ms'`;

      const holderPromise = holderSql.begin(async (tx) => {
        await tx`SELECT id FROM lists WHERE id = ${list.id} FOR UPDATE`;
        lockHeld.resolve();
        await releaseLock.promise;
      });

      const raced = await Promise.race([
        lockHeld.promise.then(() => 'locked' as const),
        holderPromise.then(() => 'settled' as const),
      ]);
      expect(raced).toBe('locked');

      const folderBatches: number[] = [];
      const duringLock = await purgeExpiredTrash(purgerDb, purgeAt, {
        batchSize: 4,
        maxBatchesPerStage: 20,
        testHooks: {
          afterAdvisoryLock: ({ stage, batchIndex }) => {
            if (stage === 'folders') {
              folderBatches.push(batchIndex);
            }
          },
        },
      });
      expect(duringLock).toEqual({
        subtasks: 0,
        tasks: 0,
        checklistItems: 0,
        lists: 0,
        folders: 0,
        tags: 0,
        skipped: false,
      });
      // Must return after a single empty batch rather than spinning to maxBatchesPerStage (20).
      expect(folderBatches).toEqual([0]);

      const [listWhileLocked] = await sql<{ folder_id: string | null }[]>`
        SELECT folder_id FROM lists WHERE id = ${list.id}
      `;
      expect(listWhileLocked?.folder_id).toBe(folder.id);

      releaseLock.resolve();
      await holderPromise;

      // Once the list lock is released, Stage 5 detaches the list and purges the folder.
      const afterUnlock = await purgeExpiredTrash(purgerDb, purgeAt, {
        batchSize: 4,
        maxBatchesPerStage: 20,
      });
      expect(afterUnlock).toEqual({
        subtasks: 0,
        tasks: 0,
        checklistItems: 0,
        lists: 0,
        folders: 1,
        tags: 0,
        skipped: false,
      });
      const [listAfterUnlock] = await sql<{ folder_id: string | null }[]>`
        SELECT folder_id FROM lists WHERE id = ${list.id}
      `;
      expect(listAfterUnlock?.folder_id).toBeNull();
      const [remainingFolder] = await sql<{ id: string }[]>`
        SELECT id FROM folders WHERE id = ${folder.id}
      `;
      expect(remainingFolder).toBeUndefined();
    } finally {
      releaseLock.resolve();
      await Promise.all([holderSql.end(), purgerSql.end()]);
    }
  });
});
