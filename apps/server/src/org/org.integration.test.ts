import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createTaskInputSchema,
  generateKeyBetween,
  type DeleteFolderResponse,
  type DeleteListResponse,
  type DeleteTagResponse,
  type FolderDto,
  type FoldersResponse,
  type ListDto,
  type ListsResponse,
  type TagDto,
  type TagsResponse,
  type TaskDto,
  type TasksResponse,
} from '@brinketask/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { createSession } from '../auth/sessions.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { notificationDeliveries, pushSubscriptions } from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import { createLogger } from '../logger.js';
import { instantToDbTimestamp } from '../tasks/clock.js';
import { ApiError } from '../tasks/errors.js';
import { createTask, restoreTask } from '../tasks/service.js';
import { createFolder, createList, deleteList } from './service.js';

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

describe.skipIf(!databaseUrl)('organization REST API (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-org-api-'));

  let currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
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
      ip: '192.0.2.10',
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

  async function waitForBlockedWaiter(holderPid: number, timeoutMs = 5000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const rows = await sql<{ waiter_pid: number }[]>`
        SELECT a.pid AS waiter_pid
        FROM pg_stat_activity a
        WHERE a.datname = current_database()
          AND a.state = 'active'
          AND a.wait_event_type = 'Lock'
          AND ${holderPid}::int = ANY(pg_blocking_pids(a.pid))
          AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = a.pid AND NOT l.granted)
      `;
      if (rows.length > 0) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for waiter blocked by backend PID ${holderPid}`);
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
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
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
        clientIp: () => '192.0.2.10',
        now: nowDate,
      },
      nowInstant,
    });
    alice = await seedUser('alice', 'Europe/Madrid');
    bob = await seedUser('bob', 'Europe/Madrid');
  });

  // --- Folders -----------------------------------------------------------------------------------

  it('supports folder CRUD, COLLATE "C" sortKey ordering, version conflict, and detaching lists on delete', async () => {
    // Explicit sortKeys verifying ASCII byte-wise COLLATE "C" order ('Z9' < 'Zz' < 'a0' < 'a0V' < 'a1').
    const fA0 = (await (
      await apiRequest(alice, 'POST', '/folders', { name: '  Default First  ' })
    ).json()) as FolderDto;
    expect(fA0.name).toBe('Default First');
    expect(fA0.sortKey).toBe('a0');
    expect(fA0.version).toBe(1);

    const fA1 = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Appended Second' })
    ).json()) as FolderDto;
    expect(fA1.sortKey).toBe('a1');

    const fZz = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Before a0', sortKey: 'Zz' })
    ).json()) as FolderDto;
    const fA0V = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Between a0 and a1', sortKey: 'a0V' })
    ).json()) as FolderDto;

    const listRes = await apiRequest(alice, 'GET', '/folders');
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as FoldersResponse;
    expect(listed.folders.map((f) => [f.id, f.sortKey])).toEqual([
      [fZz.id, 'Zz'],
      [fA0.id, 'a0'],
      [fA0V.id, 'a0V'],
      [fA1.id, 'a1'],
    ]);

    // PATCH rename + reorder
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:00Z');
    const patchRes = await apiRequest(alice, 'PATCH', `/folders/${fA1.id}`, {
      version: 1,
      name: 'Moved First',
      sortKey: 'Z9',
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as FolderDto;
    expect(patched.name).toBe('Moved First');
    expect(patched.sortKey).toBe('Z9');
    expect(patched.version).toBe(2);

    // Stale version -> 409
    const stalePatch = await apiRequest(alice, 'PATCH', `/folders/${fA1.id}`, {
      version: 1,
      name: 'Stale',
    });
    expect(stalePatch.status).toBe(409);
    expect(await stalePatch.json()).toEqual({ error: 'version_conflict', currentVersion: 2 });

    const reordered = (await (
      await apiRequest(alice, 'GET', '/folders')
    ).json()) as FoldersResponse;
    expect(reordered.folders.map((f) => f.id)).toEqual([fA1.id, fZz.id, fA0.id, fA0V.id]);

    // Attach two lists to fA1 and one list to fA0
    const list1 = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'In F1 A', folderId: fA1.id })
    ).json()) as ListDto;
    const list2 = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'In F1 B', folderId: fA1.id })
    ).json()) as ListDto;
    const listOther = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'In F0', folderId: fA0.id })
    ).json()) as ListDto;
    expect(list1.folderId).toBe(fA1.id);
    expect(list2.folderId).toBe(fA1.id);

    // DELETE folder with stale version -> 409
    const staleDel = await apiRequest(alice, 'DELETE', `/folders/${fA1.id}?version=1`);
    expect(staleDel.status).toBe(409);
    expect(await staleDel.json()).toEqual({ error: 'version_conflict', currentVersion: 2 });

    // DELETE folder leaves its lists with folderId = null (bumping their versions), leaves other folder's list intact
    currentInstant = Temporal.Instant.from('2026-06-01T07:10:00Z');
    const delRes = await apiRequest(alice, 'DELETE', `/folders/${fA1.id}`, { version: 2 });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as DeleteFolderResponse;
    expect(delBody).toEqual({
      id: fA1.id,
      version: 3,
      deletedAt: '2026-06-01T07:10:00Z',
    });

    const listsAfter = (await (await apiRequest(alice, 'GET', '/lists')).json()) as ListsResponse;
    const byId = new Map(listsAfter.lists.map((l) => [l.id, l]));
    expect(byId.get(list1.id)?.folderId).toBeNull();
    expect(byId.get(list1.id)?.version).toBe(2);
    expect(byId.get(list2.id)?.folderId).toBeNull();
    expect(byId.get(list2.id)?.version).toBe(2);
    expect(byId.get(listOther.id)?.folderId).toBe(fA0.id);
    expect(byId.get(listOther.id)?.version).toBe(1);

    const foldersAfter = (await (
      await apiRequest(alice, 'GET', '/folders')
    ).json()) as FoldersResponse;
    expect(foldersAfter.folders.map((f) => f.id)).toEqual([fZz.id, fA0.id, fA0V.id]);

    // Cannot create or move a list into a soft-deleted folder -> 404
    expect(
      (await apiRequest(alice, 'POST', '/lists', { name: 'Bad', folderId: fA1.id })).status,
    ).toBe(404);
    expect(
      (
        await apiRequest(alice, 'PATCH', `/lists/${list1.id}`, {
          version: 2,
          folderId: fA1.id,
        })
      ).status,
    ).toBe(404);
  });

  // --- Lists, Inbox protection & atomic delete ---------------------------------------------------

  it('protects Inbox from rename, color, folder assignment, reorder, and delete (API + DB CHECK)', async () => {
    for (const patchPayload of [
      { version: 1, name: 'Renamed Inbox' },
      { version: 1, color: '#3b82f6' },
      { version: 1, sortKey: 'a9' },
    ]) {
      const res = await apiRequest(alice, 'PATCH', `/lists/${alice.inboxId}`, patchPayload);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'inbox_immutable' });
    }

    const folder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'F' })
    ).json()) as FolderDto;
    const folderPatch = await apiRequest(alice, 'PATCH', `/lists/${alice.inboxId}`, {
      version: 1,
      folderId: folder.id,
    });
    expect(folderPatch.status).toBe(400);
    expect(await folderPatch.json()).toEqual({ error: 'inbox_immutable' });

    const delInbox = await apiRequest(alice, 'DELETE', `/lists/${alice.inboxId}`);
    expect(delInbox.status).toBe(400);
    expect(await delInbox.json()).toEqual({ error: 'inbox_immutable' });

    // DB-level CHECK invariant prevents soft-deleting Inbox directly.
    await expect(
      sql`UPDATE lists SET deleted_at = now() WHERE id = ${alice.inboxId}`,
    ).rejects.toThrow();

    // Foreign user gets 404 (not 400) on Alice's Inbox.
    expect(
      (
        await apiRequest(bob, 'PATCH', `/lists/${alice.inboxId}`, {
          version: 1,
          name: 'Hack',
        })
      ).status,
    ).toBe(404);
    expect((await apiRequest(bob, 'DELETE', `/lists/${alice.inboxId}`)).status).toBe(404);
  });

  it('supports list CRUD, COLLATE "C" ordering, and atomic soft-delete cancelling exactly N pending/dispatching jobs', async () => {
    const folder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Work' })
    ).json()) as FolderDto;

    const createRes = await apiRequest(alice, 'POST', '/lists', {
      name: '  Sprint  ',
      color: '#3B82F6',
      folderId: folder.id,
    });
    expect(createRes.status).toBe(201);
    const sprint = (await createRes.json()) as ListDto;
    expect(sprint.name).toBe('Sprint');
    expect(sprint.color).toBe('#3b82f6');
    expect(sprint.folderId).toBe(folder.id);
    expect(sprint.kind).toBe('normal');
    expect(sprint.sortKey).toBe('a0');

    const earlyList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Top Normal', sortKey: 'Zz' })
    ).json()) as ListDto;
    const secondList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Second' })
    ).json()) as ListDto;
    expect(secondList.sortKey).toBe('a1');

    // GET /lists orders Inbox first, then normal lists by sortKey COLLATE "C"
    const allLists = (await (await apiRequest(alice, 'GET', '/lists')).json()) as ListsResponse;
    expect(allLists.lists.map((l) => l.id)).toEqual([
      alice.inboxId,
      earlyList.id,
      sprint.id,
      secondList.id,
    ]);

    // PATCH list (rename, clear color, move out of folder, reorder)
    const patchRes = await apiRequest(alice, 'PATCH', `/lists/${sprint.id}`, {
      version: 1,
      name: 'Sprint Q3',
      color: null,
      folderId: null,
      sortKey: 'a2',
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as ListDto;
    expect(patched.name).toBe('Sprint Q3');
    expect(patched.color).toBeNull();
    expect(patched.folderId).toBeNull();
    expect(patched.sortKey).toBe('a2');
    expect(patched.version).toBe(2);

    // Populate Sprint Q3 with:
    // - parent1 (open, 2 reminders -> 2 pending jobs) + subtask1 (open, 1 reminder -> 1 pending job)
    // - parent2 (open, 1 reminder -> 1 dispatching job + 1 pending delivery)
    // - completedTask (completed, 0 pending jobs)
    // - previouslyDeletedTask (already soft-deleted with its own delete_batch_id)
    // Plus control tasks with pending jobs in Alice's Inbox (1 job) and Bob's Inbox (1 job).
    const parent1 = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: sprint.id,
        title: 'Parent 1',
        dateKind: 'datetime',
        dueDate: '2026-06-05',
        dueTime: '10:00',
        reminders: [
          { kind: 'offset', offsetMinutes: 0 },
          { kind: 'offset', offsetMinutes: 30 },
        ],
      })
    ).json()) as TaskDto;

    const subtask1 = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent1.id,
        title: 'Subtask 1',
        dateKind: 'allday',
        dueDate: '2026-06-05',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:00' }],
      })
    ).json()) as TaskDto;

    const parent2 = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: sprint.id,
        title: 'Parent 2',
        dateKind: 'datetime',
        dueDate: '2026-06-06',
        dueTime: '12:00',
        reminders: [{ kind: 'offset', offsetMinutes: 15 }],
      })
    ).json()) as TaskDto;

    // Simulate one job already in 'dispatching' with a 'pending' delivery.
    const [p2Job] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${parent2.id}
    `;
    const [sub] = await db
      .insert(pushSubscriptions)
      .values({
        userId: alice.id,
        endpoint: 'https://push.example/device-1',
        p256dh: 'p256dh-test',
        auth: 'auth-test',
        userAgent: 'vitest',
      })
      .returning({ id: pushSubscriptions.id });
    await sql`UPDATE reminder_jobs SET status = 'dispatching' WHERE id = ${p2Job!.id}`;
    await db.insert(notificationDeliveries).values({
      jobId: p2Job!.id,
      subscriptionId: sub!.id,
      status: 'pending',
      tag: `reminder:${p2Job!.id}`,
    });

    const completedTask = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: sprint.id, title: 'Done task' })
    ).json()) as TaskDto;
    await apiRequest(alice, 'POST', `/tasks/${completedTask.id}/complete`, { version: 1 });

    const preDeletedTask = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: sprint.id, title: 'Already deleted' })
    ).json()) as TaskDto;
    await apiRequest(alice, 'DELETE', `/tasks/${preDeletedTask.id}`);
    const [preDeletedRow] = await sql<{ delete_batch_id: string | null }[]>`
      SELECT delete_batch_id FROM tasks WHERE id = ${preDeletedTask.id}
    `;
    expect(preDeletedRow!.delete_batch_id).not.toBeNull();

    const aliceInboxTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Alice Inbox Control',
        dateKind: 'datetime',
        dueDate: '2026-06-07',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    const bobInboxTask = (await (
      await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: 'Bob Inbox Control',
        dateKind: 'datetime',
        dueDate: '2026-06-07',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;

    // Delete the list
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const delRes = await apiRequest(alice, 'DELETE', `/lists/${sprint.id}`, { version: 2 });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as DeleteListResponse;
    expect(delBody).toEqual({
      id: sprint.id,
      version: 3,
      deletedAt: '2026-06-01T08:00:00Z',
    });

    // All 4 previously active tasks (parent1, subtask1, parent2, completedTask) share ONE new delete_batch_id.
    const sprintTaskRows = await sql<
      { id: string; deleted_at: Date | null; delete_batch_id: string | null }[]
    >`
      SELECT id, deleted_at, delete_batch_id
      FROM tasks
      WHERE list_id = ${sprint.id}
      ORDER BY id ASC
    `;
    expect(sprintTaskRows).toHaveLength(5);
    const newlyDeleted = sprintTaskRows.filter((r) => r.id !== preDeletedTask.id);
    expect(newlyDeleted).toHaveLength(4);
    const batchIds = new Set(newlyDeleted.map((r) => r.delete_batch_id));
    expect(batchIds.size).toBe(1);
    const sharedBatchId = [...batchIds][0]!;
    expect(sharedBatchId).not.toBeNull();
    expect(sharedBatchId).not.toBe(preDeletedRow!.delete_batch_id);
    for (const row of newlyDeleted) {
      expect(row.deleted_at?.toISOString()).toBe('2026-06-01T08:00:00.000Z');
    }

    // Previously soft-deleted task keeps its original delete_batch_id.
    const keptPreDeleted = sprintTaskRows.find((r) => r.id === preDeletedTask.id);
    expect(keptPreDeleted?.delete_batch_id).toBe(preDeletedRow!.delete_batch_id);

    // Exactly 4 jobs in the deleted list are cancelled; 0 pending/dispatching remain.
    const sprintJobs = await sql<{ status: string }[]>`
      SELECT status FROM reminder_jobs
      WHERE task_id IN (${parent1.id}, ${subtask1.id}, ${parent2.id})
    `;
    expect(sprintJobs).toHaveLength(4);
    expect(sprintJobs.every((j) => j.status === 'cancelled')).toBe(true);

    // Non-terminal delivery for the cancelled dispatching job is marked failed with error 'job_cancelled'.
    const [deliveryAfter] = await sql<{ status: string; error: string | null }[]>`
      SELECT status, error FROM notification_deliveries WHERE job_id = ${p2Job!.id}
    `;
    expect(deliveryAfter).toEqual({ status: 'failed', error: 'job_cancelled' });

    // Control tasks' pending jobs in Alice's Inbox (1) and Bob's Inbox (1) are untouched.
    const controlJobs = await sql<{ task_id: string; status: string }[]>`
      SELECT task_id, status FROM reminder_jobs
      WHERE task_id IN (${aliceInboxTask.id}, ${bobInboxTask.id})
    `;
    expect(controlJobs).toHaveLength(2);
    expect(controlJobs.every((j) => j.status === 'pending')).toBe(true);

    // Deleted list is gone from GET /lists and GET /lists/:id/tasks returns 404.
    expect((await apiRequest(alice, 'GET', `/lists/${sprint.id}/tasks`)).status).toBe(404);
    expect((await apiRequest(alice, 'GET', `/tasks/${parent1.id}`)).status).toBe(404);
  });

  // --- Concurrent delete-list vs create-task-in-list (deterministic lock coordination) -----------

  it('serializes concurrent deleteList vs createTask in both lock orders with zero orphan tasks or jobs', async () => {
    // Interleaving 1: deleteList acquires lists FOR UPDATE first; createTask blocks and gets 404.
    const listA = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Race A' })
    ).json()) as ListDto;

    const deleteLockedA = deferred<number>();
    const releaseDeleteA = deferred();

    const deletePromiseA = deleteList(db, alice.id, listA.id, {}, currentInstant, {
      afterListLock: async (holderPid) => {
        deleteLockedA.resolve(holderPid);
        await releaseDeleteA.promise;
      },
    });

    let createPromiseA: Promise<unknown> | undefined;
    try {
      const holderPidA = await deleteLockedA.promise;
      expect(holderPidA).toBeGreaterThan(0);
      const createInputA = createTaskInputSchema.parse({
        listId: listA.id,
        title: 'Should fail on deleted list',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      });
      createPromiseA = createTask(db, alice.id, createInputA, currentInstant);
      await waitForBlockedWaiter(holderPidA);
      releaseDeleteA.resolve();

      const [delResA, createResA] = await Promise.allSettled([deletePromiseA, createPromiseA]);
      expect(delResA.status).toBe('fulfilled');
      expect(createResA.status).toBe('rejected');
      if (createResA.status === 'rejected') {
        expect(createResA.reason).toBeInstanceOf(ApiError);
        expect((createResA.reason as ApiError).status).toBe(404);
        expect((createResA.reason as ApiError).code).toBe('not_found');
      }
    } finally {
      releaseDeleteA.resolve();
      await Promise.allSettled([deletePromiseA, ...(createPromiseA ? [createPromiseA] : [])]);
    }

    const tasksInA = await sql`SELECT id FROM tasks WHERE list_id = ${listA.id}`;
    expect(tasksInA).toHaveLength(0);

    // Interleaving 2: createTask acquires lists FOR SHARE first; deleteList waits, then deletes the new task & cancels its 2 jobs.
    const listB = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Race B' })
    ).json()) as ListDto;

    const createLockedB = deferred<number>();
    const releaseCreateB = deferred();

    const createInputB = createTaskInputSchema.parse({
      listId: listB.id,
      title: 'Created just before list delete',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 15 },
      ],
    });
    const createPromiseB = createTask(db, alice.id, createInputB, currentInstant, {
      afterListLock: async (holderPid) => {
        createLockedB.resolve(holderPid);
        await releaseCreateB.promise;
      },
    });

    let deletePromiseB: Promise<unknown> | undefined;
    try {
      const holderPidB = await createLockedB.promise;
      expect(holderPidB).toBeGreaterThan(0);
      deletePromiseB = deleteList(db, alice.id, listB.id, {}, currentInstant);
      await waitForBlockedWaiter(holderPidB);
      releaseCreateB.resolve();

      const [createResB, delResB] = await Promise.allSettled([createPromiseB, deletePromiseB]);
      expect(createResB.status).toBe('fulfilled');
      expect(delResB.status).toBe('fulfilled');
    } finally {
      releaseCreateB.resolve();
      await Promise.allSettled([createPromiseB, ...(deletePromiseB ? [deletePromiseB] : [])]);
    }

    const tasksInB = await sql<
      { id: string; deleted_at: Date | null; delete_batch_id: string | null }[]
    >`
      SELECT id, deleted_at, delete_batch_id FROM tasks WHERE list_id = ${listB.id}
    `;
    expect(tasksInB).toHaveLength(1);
    expect(tasksInB[0]?.deleted_at).not.toBeNull();
    expect(tasksInB[0]?.delete_batch_id).not.toBeNull();

    const jobsInB = await sql<{ status: string }[]>`
      SELECT status FROM reminder_jobs WHERE task_id = ${tasksInB[0]!.id}
    `;
    expect(jobsInB).toHaveLength(2);
    expect(jobsInB.every((j) => j.status === 'cancelled')).toBe(true);
  });

  it('serializes concurrent deleteList vs restoreTask in both lock orders with zero active tasks or pending jobs', async () => {
    // Interleaving 1: deleteList acquires lists FOR UPDATE and snapshots active tasks first;
    // concurrent restoreTask of a soft-deleted task in the undo window must block and fail with 404.
    const listA = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Restore Race A' })
    ).json()) as ListDto;

    const taskA = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: listA.id,
        title: 'Deleted within undo window A',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const delTaskA = await apiRequest(alice, 'DELETE', `/tasks/${taskA.id}`);
    expect(delTaskA.status).toBe(200);
    const deletedVersionA = ((await delTaskA.json()) as { version: number }).version;

    const deletePausedA = deferred<number>();
    const releaseDeleteA = deferred();
    const deletePromiseA = deleteList(db, alice.id, listA.id, {}, currentInstant, {
      afterActiveTasksLock: async (holderPid) => {
        deletePausedA.resolve(holderPid);
        await releaseDeleteA.promise;
      },
    });

    let restorePromiseA: Promise<unknown> | undefined;
    try {
      const holderPidA = await deletePausedA.promise;
      expect(holderPidA).toBeGreaterThan(0);
      restorePromiseA = restoreTask(
        db,
        alice.id,
        taskA.id,
        { version: deletedVersionA },
        currentInstant.add({ seconds: 2 }),
      );
      await waitForBlockedWaiter(holderPidA);
      releaseDeleteA.resolve();

      const [delResA, restoreResA] = await Promise.allSettled([deletePromiseA, restorePromiseA]);
      expect(delResA.status).toBe('fulfilled');
      expect(restoreResA.status).toBe('rejected');
      if (restoreResA.status === 'rejected') {
        expect(restoreResA.reason).toBeInstanceOf(ApiError);
        expect((restoreResA.reason as ApiError).status).toBe(404);
        expect((restoreResA.reason as ApiError).code).toBe('not_found');
      }
    } finally {
      releaseDeleteA.resolve();
      await Promise.allSettled([deletePromiseA, ...(restorePromiseA ? [restorePromiseA] : [])]);
    }

    const activeTasksInA = await sql<{ id: string }[]>`
      SELECT id FROM tasks WHERE list_id = ${listA.id} AND deleted_at IS NULL
    `;
    expect(activeTasksInA).toHaveLength(0);
    const liveJobsInA = await sql<{ id: string }[]>`
      SELECT rj.id FROM reminder_jobs rj
      JOIN tasks t ON t.id = rj.task_id
      WHERE t.list_id = ${listA.id} AND rj.status IN ('pending', 'dispatching')
    `;
    expect(liveJobsInA).toHaveLength(0);

    // Interleaving 2: restoreTask acquires lists FOR SHARE first; deleteList waits until restore
    // commits, then soft-deletes the restored task and cancels its newly materialized reminder job.
    const listB = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Restore Race B' })
    ).json()) as ListDto;

    const taskB = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: listB.id,
        title: 'Deleted within undo window B',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '09:00',
        reminders: [{ kind: 'offset', offsetMinutes: 0 }],
      })
    ).json()) as TaskDto;
    const delTaskB = await apiRequest(alice, 'DELETE', `/tasks/${taskB.id}`);
    expect(delTaskB.status).toBe(200);
    const deletedVersionB = ((await delTaskB.json()) as { version: number }).version;

    const restorePausedB = deferred<number>();
    const releaseRestoreB = deferred();
    const restorePromiseB = restoreTask(
      db,
      alice.id,
      taskB.id,
      { version: deletedVersionB },
      currentInstant.add({ seconds: 2 }),
      {
        afterListLock: async (holderPid) => {
          restorePausedB.resolve(holderPid);
          await releaseRestoreB.promise;
        },
      },
    );

    let deletePromiseB: Promise<unknown> | undefined;
    try {
      const holderPidB = await restorePausedB.promise;
      expect(holderPidB).toBeGreaterThan(0);
      deletePromiseB = deleteList(db, alice.id, listB.id, {}, currentInstant.add({ seconds: 3 }));
      await waitForBlockedWaiter(holderPidB);
      releaseRestoreB.resolve();

      const [restoreResB, delResB] = await Promise.allSettled([restorePromiseB, deletePromiseB]);
      expect(restoreResB.status).toBe('fulfilled');
      expect(delResB.status).toBe('fulfilled');
    } finally {
      releaseRestoreB.resolve();
      await Promise.allSettled([restorePromiseB, ...(deletePromiseB ? [deletePromiseB] : [])]);
    }

    const activeTasksInB = await sql<{ id: string }[]>`
      SELECT id FROM tasks WHERE list_id = ${listB.id} AND deleted_at IS NULL
    `;
    expect(activeTasksInB).toHaveLength(0);
    const allJobsInB = await sql<{ status: string }[]>`
      SELECT rj.status FROM reminder_jobs rj
      JOIN tasks t ON t.id = rj.task_id
      WHERE t.list_id = ${listB.id}
    `;
    expect(allJobsInB).toHaveLength(2);
    expect(allJobsInB.every((j) => j.status === 'cancelled')).toBe(true);
  });

  it('serializes concurrent automatic sort-key allocation on empty folder and list collections', async () => {
    // 1. Two concurrent folder creates on an empty collection with distinct client IDs.
    const folderLocked = deferred<number>();
    const releaseFolder = deferred();

    const folder1Promise = createFolder(
      db,
      alice.id,
      { id: uuidv7(), name: 'Concurrent Folder 1' },
      currentInstant,
      {
        afterSortKeyLock: async (holderPid) => {
          folderLocked.resolve(holderPid);
          await releaseFolder.promise;
        },
      },
    );

    let folder2Promise: ReturnType<typeof createFolder> | undefined;
    try {
      const folderHolderPid = await folderLocked.promise;
      expect(folderHolderPid).toBeGreaterThan(0);
      folder2Promise = createFolder(
        db,
        alice.id,
        { id: uuidv7(), name: 'Concurrent Folder 2' },
        currentInstant,
      );
      await waitForBlockedWaiter(folderHolderPid);
      releaseFolder.resolve();

      const [f1, f2] = await Promise.all([folder1Promise, folder2Promise]);
      expect(f1.created).toBe(true);
      expect(f2.created).toBe(true);
      expect(f1.folder.sortKey).not.toBe(f2.folder.sortKey);

      const folderKeys = [f1.folder.sortKey, f2.folder.sortKey].sort();
      expect(folderKeys).toEqual(['a0', 'a1']);
      const betweenFolders = generateKeyBetween(folderKeys[0]!, folderKeys[1]!);
      expect(betweenFolders > folderKeys[0]! && betweenFolders < folderKeys[1]!).toBe(true);
    } finally {
      releaseFolder.resolve();
      await Promise.allSettled([folder1Promise, ...(folder2Promise ? [folder2Promise] : [])]);
    }

    // 2. Two concurrent list creates on an empty normal-lists collection with distinct client IDs.
    const listLocked = deferred<number>();
    const releaseList = deferred();

    const list1Promise = createList(
      db,
      alice.id,
      { id: uuidv7(), name: 'Concurrent List 1', color: null, folderId: null },
      currentInstant,
      {
        afterSortKeyLock: async (holderPid) => {
          listLocked.resolve(holderPid);
          await releaseList.promise;
        },
      },
    );

    let list2Promise: ReturnType<typeof createList> | undefined;
    try {
      const listHolderPid = await listLocked.promise;
      expect(listHolderPid).toBeGreaterThan(0);
      list2Promise = createList(
        db,
        alice.id,
        { id: uuidv7(), name: 'Concurrent List 2', color: null, folderId: null },
        currentInstant,
      );
      await waitForBlockedWaiter(listHolderPid);
      releaseList.resolve();

      const [l1, l2] = await Promise.all([list1Promise, list2Promise]);
      expect(l1.created).toBe(true);
      expect(l2.created).toBe(true);
      expect(l1.list.sortKey).not.toBe(l2.list.sortKey);

      const listKeys = [l1.list.sortKey, l2.list.sortKey].sort();
      expect(listKeys).toEqual(['a0', 'a1']);
      const betweenLists = generateKeyBetween(listKeys[0]!, listKeys[1]!);
      expect(betweenLists > listKeys[0]! && betweenLists < listKeys[1]!).toBe(true);
    } finally {
      releaseList.resolve();
      await Promise.allSettled([list1Promise, ...(list2Promise ? [list2Promise] : [])]);
    }
  });

  // --- Tags & task-tag assignment ----------------------------------------------------------------

  it('enforces case-insensitive tag uniqueness per owner, task-tag assignment/replacement, and version bumps on tag delete', async () => {
    const workTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: '  Work  ', color: '#EF4444' })
    ).json()) as TagDto;
    expect(workTag.name).toBe('Work');
    expect(workTag.color).toBe('#ef4444');

    // Duplicate case-insensitive name for same owner -> 409
    const dupTag = await apiRequest(alice, 'POST', '/tags', { name: 'work' });
    expect(dupTag.status).toBe(409);
    expect(await dupTag.json()).toEqual({ error: 'tag_name_conflict' });

    // Same name for another owner -> 201
    const bobWorkRes = await apiRequest(bob, 'POST', '/tags', { name: 'work' });
    expect(bobWorkRes.status).toBe(201);
    const bobWorkTag = (await bobWorkRes.json()) as TagDto;

    const homeTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'alpha' })
    ).json()) as TagDto;

    // GET /tags ordered case-insensitively alphabetically
    const listedTags = (await (await apiRequest(alice, 'GET', '/tags')).json()) as TagsResponse;
    expect(listedTags.tags.map((t) => t.id)).toEqual([homeTag.id, workTag.id]);

    // PATCH rename conflict -> 409; case-only self-rename -> 200
    const renameConflict = await apiRequest(alice, 'PATCH', `/tags/${homeTag.id}`, {
      version: 1,
      name: 'WORK',
    });
    expect(renameConflict.status).toBe(409);
    expect(await renameConflict.json()).toEqual({ error: 'tag_name_conflict' });

    const selfCaseRename = await apiRequest(alice, 'PATCH', `/tags/${workTag.id}`, {
      version: 1,
      name: 'work',
      color: null,
    });
    expect(selfCaseRename.status).toBe(200);
    const renamedWork = (await selfCaseRename.json()) as TagDto;
    expect(renamedWork.name).toBe('work');
    expect(renamedWork.color).toBeNull();
    expect(renamedWork.version).toBe(2);

    // Assign tags on POST /tasks (parent + subtask)
    const expectedSorted = [homeTag.id, workTag.id].sort();
    const task = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Tagged parent',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '11:00',
        reminders: [{ kind: 'offset', offsetMinutes: 10 }],
        tagIds: [workTag.id, homeTag.id],
      })
    ).json()) as TaskDto;
    expect(task.tagIds).toEqual(expectedSorted);

    const subtask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: task.id,
        title: 'Tagged subtask',
        tagIds: [workTag.id],
      })
    ).json()) as TaskDto;
    expect(subtask.tagIds).toEqual([workTag.id]);

    const unaffectedTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Untagged task',
      })
    ).json()) as TaskDto;
    expect(unaffectedTask.tagIds).toEqual([]);

    // Capture job ID before PATCHing tags -> pending jobs must remain untouched!
    const [jobBeforeTagPatch] = await sql<{ id: string }[]>`
      SELECT id FROM reminder_jobs WHERE task_id = ${task.id} AND status = 'pending'
    `;

    // Duplicate tagIds -> 400
    const dupTagAssign = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: task.version,
      tagIds: [workTag.id, workTag.id.toUpperCase()],
    });
    expect(dupTagAssign.status).toBe(400);
    expect(await dupTagAssign.json()).toEqual({ error: 'duplicate_tag_ids' });

    // Cross-owner tag assignment -> 404 (on create and patch)
    expect(
      (
        await apiRequest(alice, 'POST', '/tasks', {
          listId: alice.inboxId,
          title: 'Bad tag',
          tagIds: [bobWorkTag.id],
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
          version: task.version,
          tagIds: [bobWorkTag.id],
        })
      ).status,
    ).toBe(404);

    // Replace tags via PATCH (still preserves pending reminder job)
    const replaced = (await (
      await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
        version: task.version,
        tagIds: [workTag.id, homeTag.id],
      })
    ).json()) as TaskDto;
    expect(replaced.version).toBe(2);
    expect(replaced.tagIds).toEqual(expectedSorted);
    const jobsAfterTagPatch = await sql<{ id: string; status: string }[]>`
      SELECT id, status FROM reminder_jobs WHERE task_id = ${task.id}
    `;
    expect(jobsAfterTagPatch).toEqual([{ id: jobBeforeTagPatch!.id, status: 'pending' }]);

    // DELETE workTag -> removes links, bumps version of parent (2->3) and subtask (1->2), leaves unaffectedTask at 1
    currentInstant = Temporal.Instant.from('2026-06-01T08:30:00Z');
    const delTagRes = await apiRequest(alice, 'DELETE', `/tags/${workTag.id}?version=2`);
    expect(delTagRes.status).toBe(200);
    const delTagBody = (await delTagRes.json()) as DeleteTagResponse;
    expect(delTagBody).toEqual({
      id: workTag.id,
      version: 3,
      deletedAt: '2026-06-01T08:30:00Z',
    });

    const parentAfterDel = (await (
      await apiRequest(alice, 'GET', `/tasks/${task.id}`)
    ).json()) as TaskDto;
    expect(parentAfterDel.version).toBe(3);
    expect(parentAfterDel.tagIds).toEqual([homeTag.id]);
    expect(parentAfterDel.subtasks).toHaveLength(1);
    expect(parentAfterDel.subtasks[0]?.version).toBe(2);
    expect(parentAfterDel.subtasks[0]?.tagIds).toEqual([]);

    const unaffectedAfterDel = (await (
      await apiRequest(alice, 'GET', `/tasks/${unaffectedTask.id}`)
    ).json()) as TaskDto;
    expect(unaffectedAfterDel.version).toBe(1);

    // Deleted tag cannot be assigned -> 404; name can be reused after soft-delete -> 201!
    expect(
      (
        await apiRequest(alice, 'PATCH', `/tasks/${unaffectedTask.id}`, {
          version: 1,
          tagIds: [workTag.id],
        })
      ).status,
    ).toBe(404);
    const recreated = await apiRequest(alice, 'POST', '/tags', { name: 'Work' });
    expect(recreated.status).toBe(201);
  });

  // --- Move task between lists (every edge) ------------------------------------------------------

  it('moves tasks between lists preserving subtasks, pending jobs, and tags while resetting/validating sortKey', async () => {
    const targetList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Target' })
    ).json()) as ListDto;
    const deletedList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Gone' })
    ).json()) as ListDto;
    await apiRequest(alice, 'DELETE', `/lists/${deletedList.id}`);

    // Pre-populate targetList so we can verify sortKey reset appends after 'a1'
    const existing1 = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: targetList.id, title: 'Existing 1' })
    ).json()) as TaskDto;
    const existing2 = (await (
      await apiRequest(alice, 'POST', '/tasks', { listId: targetList.id, title: 'Existing 2' })
    ).json()) as TaskDto;
    expect([existing1.sortKey, existing2.sortKey]).toEqual(['a0', 'a1']);

    const tagA = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'TagA' })
    ).json()) as TagDto;
    const tagB = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'TagB' })
    ).json()) as TagDto;

    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Movable parent',
        sortKey: 'a0',
        dateKind: 'datetime',
        dueDate: '2026-06-12',
        dueTime: '14:00',
        reminders: [
          { kind: 'offset', offsetMinutes: 0 },
          { kind: 'offset', offsetMinutes: 60 },
        ],
        tagIds: [tagA.id, tagB.id],
      })
    ).json()) as TaskDto;

    const sub = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent.id,
        title: 'Movable sub',
        dateKind: 'allday',
        dueDate: '2026-06-12',
        reminders: [{ kind: 'allday', daysBefore: 0 }],
        tagIds: [tagA.id],
      })
    ).json()) as TaskDto;

    const jobsBefore = await sql<{ id: string; task_id: string; fire_at: Date; status: string }[]>`
      SELECT id, task_id, fire_at, status FROM reminder_jobs
      WHERE task_id IN (${parent.id}, ${sub.id})
      ORDER BY id ASC
    `;
    expect(jobsBefore).toHaveLength(3);

    // Foreign target list -> 404
    expect(
      (
        await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
          version: parent.version,
          listId: bob.inboxId,
        })
      ).status,
    ).toBe(404);

    // Soft-deleted target list -> 404
    expect(
      (
        await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
          version: parent.version,
          listId: deletedList.id,
        })
      ).status,
    ).toBe(404);

    // Invalid sortKey on move -> 400
    const badSortRes = await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
      version: parent.version,
      listId: targetList.id,
      sortKey: 'invalid!!!',
    });
    expect(badSortRes.status).toBe(400);
    expect(await badSortRes.json()).toEqual({ error: 'invalid_sort_key' });

    // Move without explicit sortKey -> sortKey reset to append after 'a1' ('a2')
    const movedRes = await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
      version: parent.version,
      listId: targetList.id,
    });
    expect(movedRes.status).toBe(200);
    const moved = (await movedRes.json()) as TaskDto;
    expect(moved.listId).toBe(targetList.id);
    expect(moved.sortKey).toBe('a2');
    expect(moved.tagIds).toEqual([tagA.id, tagB.id].sort());
    expect(moved.subtasks).toHaveLength(1);
    expect(moved.subtasks[0]?.listId).toBe(targetList.id);
    expect(moved.subtasks[0]?.version).toBe(2);
    expect(moved.subtasks[0]?.tagIds).toEqual([tagA.id]);

    // Pending jobs completely untouched (exact IDs and timestamps).
    const jobsAfter = await sql<{ id: string; task_id: string; fire_at: Date; status: string }[]>`
      SELECT id, task_id, fire_at, status FROM reminder_jobs
      WHERE task_id IN (${parent.id}, ${sub.id})
      ORDER BY id ASC
    `;
    expect(jobsAfter).toEqual(jobsBefore);

    // Verify order in targetList: Existing 1 ('a0'), Existing 2 ('a1'), Movable parent ('a2')
    const targetTasks = (await (
      await apiRequest(alice, 'GET', `/lists/${targetList.id}/tasks`)
    ).json()) as TasksResponse;
    expect(targetTasks.tasks.map((t) => t.id)).toEqual([existing1.id, existing2.id, parent.id]);

    // Move back to Inbox with explicit valid sortKey 'Zz' -> honored
    const movedBackRes = await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
      version: moved.version,
      listId: alice.inboxId,
      sortKey: 'Zz',
    });
    expect(movedBackRes.status).toBe(200);
    const movedBack = (await movedBackRes.json()) as TaskDto;
    expect(movedBack.listId).toBe(alice.inboxId);
    expect(movedBack.sortKey).toBe('Zz');
    expect(movedBack.tagIds).toEqual([tagA.id, tagB.id].sort());
  });

  it('strips source-owner tags from active and soft-deleted children on cross-owner moves regardless of parent tagIds', async () => {
    // Share Alice's list with Bob as an editor so Bob can move tasks from Alice's list to Bob's list.
    const sharedAliceList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Shared by Alice' })
    ).json()) as ListDto;
    await sql`
      INSERT INTO list_members (list_id, user_id, role)
      VALUES (${sharedAliceList.id}, ${bob.id}, 'editor')
    `;

    const bobTargetList = (await (
      await apiRequest(bob, 'POST', '/lists', { name: 'Bob Destination' })
    ).json()) as ListDto;
    const aliceTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'AliceOnly' })
    ).json()) as TagDto;
    const bobTag = (await (
      await apiRequest(bob, 'POST', '/tags', { name: 'BobOnly' })
    ).json()) as TagDto;

    async function seedTaggedFamily(label: string) {
      const parent = (await (
        await apiRequest(alice, 'POST', '/tasks', {
          listId: sharedAliceList.id,
          title: `Parent ${label}`,
          tagIds: [aliceTag.id],
        })
      ).json()) as TaskDto;
      const activeChild = (await (
        await apiRequest(alice, 'POST', '/tasks', {
          parentId: parent.id,
          title: `Active child ${label}`,
          tagIds: [aliceTag.id],
        })
      ).json()) as TaskDto;
      const deletedChild = (await (
        await apiRequest(alice, 'POST', '/tasks', {
          parentId: parent.id,
          title: `Deleted child ${label}`,
          tagIds: [aliceTag.id],
        })
      ).json()) as TaskDto;
      const delRes = await apiRequest(alice, 'DELETE', `/tasks/${deletedChild.id}`);
      expect(delRes.status).toBe(200);
      const deletedChildVersion = ((await delRes.json()) as { version: number }).version;
      return { parent, activeChild, deletedChild, deletedChildVersion };
    }

    const cases: Array<{
      label: string;
      tagIds: string[] | undefined;
      expectedParentTags: string[];
    }> = [
      { label: 'omitted', tagIds: undefined, expectedParentTags: [] },
      { label: 'empty', tagIds: [], expectedParentTags: [] },
      { label: 'replaced', tagIds: [bobTag.id], expectedParentTags: [bobTag.id] },
    ];

    for (const testCase of cases) {
      const { parent, activeChild, deletedChild, deletedChildVersion } = await seedTaggedFamily(
        testCase.label,
      );

      const moveBody: Record<string, unknown> = {
        version: parent.version,
        listId: bobTargetList.id,
      };
      if (testCase.tagIds !== undefined) {
        moveBody.tagIds = testCase.tagIds;
      }

      const moveRes = await apiRequest(bob, 'PATCH', `/tasks/${parent.id}`, moveBody);
      expect(moveRes.status, testCase.label).toBe(200);
      const moved = (await moveRes.json()) as TaskDto;
      expect(moved.listId).toBe(bobTargetList.id);
      expect(moved.tagIds).toEqual(testCase.expectedParentTags);
      expect(moved.subtasks).toHaveLength(1);
      expect(moved.subtasks[0]?.id).toBe(activeChild.id);
      expect(moved.subtasks[0]?.listId).toBe(bobTargetList.id);
      expect(moved.subtasks[0]?.tagIds).toEqual([]);

      // Soft-deleted child also moved via composite FK ON UPDATE CASCADE and lost its source-owner tag.
      const [deletedChildRow] = await sql<{ list_id: string }[]>`
        SELECT list_id FROM tasks WHERE id = ${deletedChild.id}
      `;
      expect(deletedChildRow?.list_id).toBe(bobTargetList.id);

      const childTagLinks = await sql<{ task_id: string; tag_id: string }[]>`
        SELECT task_id, tag_id FROM task_tags
        WHERE task_id IN (${activeChild.id}, ${deletedChild.id})
      `;
      expect(childTagLinks, testCase.label).toEqual([]);

      // Restoring the soft-deleted child in Bob's list must not resurrect Alice's tag.
      const restoreRes = await apiRequest(bob, 'POST', `/tasks/${deletedChild.id}/restore`, {
        version: deletedChildVersion,
      });
      expect(restoreRes.status, testCase.label).toBe(200);
      const restoredChild = (await restoreRes.json()) as TaskDto;
      expect(restoredChild.listId).toBe(bobTargetList.id);
      expect(restoredChild.tagIds).toEqual([]);
    }
  });

  // --- Idempotent creates with client UUIDv7 IDs -------------------------------------------------

  it('handles idempotent client UUIDv7 retries on folders, lists, tags, and tagged tasks (200 / 409 / 404)', async () => {
    // 1. Folder idempotency
    const folderId = uuidv7();
    const folderPayload = { id: folderId, name: 'Projects' };
    const f1 = await apiRequest(alice, 'POST', '/folders', folderPayload);
    expect(f1.status).toBe(201);
    const createdFolder = (await f1.json()) as FolderDto;

    // Rename folder, then retry original payload -> 200 with updated state
    await apiRequest(alice, 'PATCH', `/folders/${folderId}`, { version: 1, name: 'Projects v2' });
    const fRetry = await apiRequest(alice, 'POST', '/folders', folderPayload);
    expect(fRetry.status).toBe(200);
    expect(((await fRetry.json()) as FolderDto).name).toBe('Projects v2');

    // Different payload -> 409 id_conflict; foreign user -> 404
    const fMismatch = await apiRequest(alice, 'POST', '/folders', { id: folderId, name: 'Other' });
    expect(fMismatch.status).toBe(409);
    expect(await fMismatch.json()).toEqual({ error: 'id_conflict' });
    expect((await apiRequest(bob, 'POST', '/folders', folderPayload)).status).toBe(404);

    // 2. List idempotency (survives deleting its initial folder!)
    const listId = uuidv7();
    const listPayload = { id: listId, name: 'Backlog', color: '#10b981', folderId };
    const l1 = await apiRequest(alice, 'POST', '/lists', listPayload);
    expect(l1.status).toBe(201);
    await apiRequest(alice, 'DELETE', `/folders/${folderId}`);
    const lRetry = await apiRequest(alice, 'POST', '/lists', listPayload);
    expect(lRetry.status).toBe(200);
    expect(((await lRetry.json()) as ListDto).folderId).toBeNull();

    const lMismatch = await apiRequest(alice, 'POST', '/lists', { ...listPayload, name: 'Diff' });
    expect(lMismatch.status).toBe(409);
    expect(await lMismatch.json()).toEqual({ error: 'id_conflict' });
    expect((await apiRequest(bob, 'POST', '/lists', { id: listId, name: 'Steal' })).status).toBe(
      404,
    );

    // Delete list -> retry returns 409 id_conflict
    await apiRequest(alice, 'DELETE', `/lists/${listId}`);
    expect((await apiRequest(alice, 'POST', '/lists', listPayload)).status).toBe(409);

    // 3. Tag idempotency
    const tagId = uuidv7();
    const tagPayload = { id: tagId, name: 'Focus', color: '#f59e0b' };
    const t1 = await apiRequest(alice, 'POST', '/tags', tagPayload);
    expect(t1.status).toBe(201);
    const tRetry = await apiRequest(alice, 'POST', '/tags', tagPayload);
    expect(tRetry.status).toBe(200);
    expect(((await tRetry.json()) as TagDto).id).toBe(tagId);

    const tMismatch = await apiRequest(alice, 'POST', '/tags', { id: tagId, name: 'Other' });
    expect(tMismatch.status).toBe(409);
    expect(await tMismatch.json()).toEqual({ error: 'id_conflict' });
    expect((await apiRequest(bob, 'POST', '/tags', tagPayload)).status).toBe(404);

    // Delete tag -> retry returns 409 id_conflict
    await apiRequest(alice, 'DELETE', `/tags/${tagId}`);
    expect((await apiRequest(alice, 'POST', '/tags', tagPayload)).status).toBe(409);

    // 4. Tagged task idempotency (order-independent tagIds -> 200, different tagIds -> 409)
    const tag1 = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'T1' })
    ).json()) as TagDto;
    const tag2 = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'T2' })
    ).json()) as TagDto;
    const taskId = uuidv7();
    const taskRes1 = await apiRequest(alice, 'POST', '/tasks', {
      id: taskId,
      listId: alice.inboxId,
      title: 'Idempotent tagged',
      tagIds: [tag1.id, tag2.id],
    });
    expect(taskRes1.status).toBe(201);

    const taskRetryReordered = await apiRequest(alice, 'POST', '/tasks', {
      id: taskId,
      listId: alice.inboxId,
      title: 'Idempotent tagged',
      tagIds: [tag2.id, tag1.id],
    });
    expect(taskRetryReordered.status).toBe(200);

    const taskRetryDiffTags = await apiRequest(alice, 'POST', '/tasks', {
      id: taskId,
      listId: alice.inboxId,
      title: 'Idempotent tagged',
      tagIds: [tag1.id],
    });
    expect(taskRetryDiffTags.status).toBe(409);
    expect(await taskRetryDiffTags.json()).toEqual({ error: 'id_conflict' });

    // Confirm deleted folder retry also returns 409 id_conflict
    expect((await apiRequest(alice, 'POST', '/folders', folderPayload)).status).toBe(409);
    expect(createdFolder.id).toBe(folderId);
  });

  it('replays pre-0004 untagged task fingerprints with 200 and rejects changed tag sets with 409', async () => {
    const legacyTaskId = uuidv7();
    const pre0004Canonical = {
      listId: alice.inboxId,
      parentId: null,
      title: 'Created before 0004',
      description: '',
      priority: 0,
      sortKey: null,
      dateKind: 'none',
      dueDate: null,
      dueTime: null,
      timeZone: null,
      rrule: null,
      repeatFrom: null,
      checklist: [],
      reminders: [],
    };
    const pre0004Fingerprint = createHash('sha256')
      .update(JSON.stringify(pre0004Canonical))
      .digest('hex');

    await sql`
      INSERT INTO tasks (id, list_id, created_by, title, sort_key, create_fingerprint)
      VALUES (${legacyTaskId}, ${alice.inboxId}, ${alice.id}, 'Created before 0004', 'a0', ${pre0004Fingerprint})
    `;

    // Original untagged request (tagIds omitted) -> 200 idempotent replay
    const replayOmitted = await apiRequest(alice, 'POST', '/tasks', {
      id: legacyTaskId,
      listId: alice.inboxId,
      title: 'Created before 0004',
    });
    expect(replayOmitted.status).toBe(200);
    const replayedTask = (await replayOmitted.json()) as TaskDto;
    expect(replayedTask.id).toBe(legacyTaskId);
    expect(replayedTask.tagIds).toEqual([]);

    // Equivalent untagged request with explicit empty tagIds: [] -> 200 idempotent replay
    const replayEmpty = await apiRequest(alice, 'POST', '/tasks', {
      id: legacyTaskId,
      listId: alice.inboxId,
      title: 'Created before 0004',
      tagIds: [],
    });
    expect(replayEmpty.status).toBe(200);

    // Same ID with non-empty tagIds -> 409 id_conflict
    const tag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'AfterUpgrade' })
    ).json()) as TagDto;
    const changedTags = await apiRequest(alice, 'POST', '/tasks', {
      id: legacyTaskId,
      listId: alice.inboxId,
      title: 'Created before 0004',
      tagIds: [tag.id],
    });
    expect(changedTags.status).toBe(409);
    expect(await changedTags.json()).toEqual({ error: 'id_conflict' });
  });

  // --- Complete two-user isolation matrix on every new endpoint ----------------------------------

  it('enforces two-user isolation (404) and auth/CSRF across every organization endpoint', async () => {
    const aliceFolder = (await (
      await apiRequest(alice, 'POST', '/folders', { name: 'Alice Folder' })
    ).json()) as FolderDto;
    const aliceList = (await (
      await apiRequest(alice, 'POST', '/lists', { name: 'Alice List', folderId: aliceFolder.id })
    ).json()) as ListDto;
    const aliceTag = (await (
      await apiRequest(alice, 'POST', '/tags', { name: 'Alice Tag' })
    ).json()) as TagDto;
    const bobList = (await (
      await apiRequest(bob, 'POST', '/lists', { name: 'Bob List' })
    ).json()) as ListDto;
    const bobTask = (await (
      await apiRequest(bob, 'POST', '/tasks', { listId: bobList.id, title: 'Bob Task' })
    ).json()) as TaskDto;

    // Collection reads return zero cross-user rows
    const bobFolders = (await (await apiRequest(bob, 'GET', '/folders')).json()) as FoldersResponse;
    expect(bobFolders.folders).toEqual([]);
    const bobLists = (await (await apiRequest(bob, 'GET', '/lists')).json()) as ListsResponse;
    expect(bobLists.lists.map((l) => l.id)).toEqual([bob.inboxId, bobList.id]);
    const bobTags = (await (await apiRequest(bob, 'GET', '/tags')).json()) as TagsResponse;
    expect(bobTags.tags).toEqual([]);

    // Every mutating/single-resource endpoint returns 404 for foreign resources
    const forbiddenOps: [string, string, unknown?][] = [
      ['PATCH', `/folders/${aliceFolder.id}`, { version: 1, name: 'X' }],
      ['DELETE', `/folders/${aliceFolder.id}`],
      ['POST', '/lists', { name: 'Sneaky', folderId: aliceFolder.id }],
      ['PATCH', `/lists/${aliceList.id}`, { version: 1, name: 'X' }],
      ['PATCH', `/lists/${bobList.id}`, { version: 1, folderId: aliceFolder.id }],
      ['DELETE', `/lists/${aliceList.id}`],
      ['PATCH', `/lists/${alice.inboxId}`, { version: 1, name: 'X' }],
      ['DELETE', `/lists/${alice.inboxId}`],
      ['PATCH', `/tags/${aliceTag.id}`, { version: 1, name: 'X' }],
      ['DELETE', `/tags/${aliceTag.id}`],
      ['POST', '/tasks', { listId: aliceList.id, title: 'X' }],
      ['POST', '/tasks', { listId: bobList.id, title: 'X', tagIds: [aliceTag.id] }],
      ['PATCH', `/tasks/${bobTask.id}`, { version: 1, listId: aliceList.id }],
      ['PATCH', `/tasks/${bobTask.id}`, { version: 1, tagIds: [aliceTag.id] }],
    ];

    for (const [method, path, body] of forbiddenOps) {
      const res = await apiRequest(bob, method, path, body);
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: 'not_found' });
    }

    // Unauthenticated -> 401; foreign Origin -> 403
    for (const [method, path, body] of [
      ['GET', '/folders'],
      ['POST', '/folders', { name: 'Anon' }],
      ['POST', '/lists', { name: 'Anon' }],
      ['GET', '/tags'],
      ['POST', '/tags', { name: 'Anon' }],
    ] as [string, string, unknown?][]) {
      const res = await apiRequest(null, method, path, body);
      expect(res.status, `anon ${method} ${path}`).toBe(401);
    }

    const badOrigin = await apiRequest(
      alice,
      'POST',
      '/folders',
      { name: 'CSRF' },
      { origin: 'https://evil.example' },
    );
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual({ error: 'invalid_origin' });
  });
});
