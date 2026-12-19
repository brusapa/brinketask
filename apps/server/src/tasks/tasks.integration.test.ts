import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createTaskInputSchema,
  type CompleteTaskResponse,
  type DeleteTaskResponse,
  type ListsResponse,
  type Me,
  type TaskDto,
  type TasksResponse,
  type UndoTaskResponse,
} from '@brinketask/core';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { SESSION_COOKIE } from '../auth/cookies.js';
import { createSession } from '../auth/sessions.js';
import { upsertUserOnLogin } from '../auth/users.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import * as schema from '../db/schema.js';
import { listMembers, lists, tasks } from '../db/schema.js';
import { uuidv7 } from '../db/uuid.js';
import { createLogger } from '../logger.js';
import { instantToDbTimestamp } from './clock.js';
import { ApiError } from './errors.js';
import { completeTask, createTask, hydrateTasks } from './service.js';

/**
 * End-to-end integration tests for the task, checklist, reminder, and profile REST API against a
 * real PostgreSQL database (`BRINKETASK_TEST_DATABASE_URL`, set automatically by `nix flake check`).
 */
const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  id: string;
  cookie: string;
  inboxId: string;
}

interface ReminderJobDbRow {
  id: string;
  reminder_id: string;
  task_id: string;
  user_id: string;
  occurrence_date: string;
  occurrence_time: string | null;
  fire_at: Date;
  status: string;
  generation: number;
  idempotency_key: string;
}

describe.skipIf(!databaseUrl)('task & reminder REST API (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-task-api-'));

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

  async function createExtraList(ownerId: string, name: string, sortKey: string): Promise<string> {
    const nowTs = nowDate();
    const [created] = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(lists)
        .values({ ownerId, name, sortKey, kind: 'normal', createdAt: nowTs, updatedAt: nowTs })
        .returning({ id: lists.id });
      await tx
        .insert(listMembers)
        .values({ listId: row!.id, userId: ownerId, role: 'owner', createdAt: nowTs });
      return [row!];
    });
    return created.id;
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

  async function queryReminderJobs(taskId: string): Promise<ReminderJobDbRow[]> {
    return sql<ReminderJobDbRow[]>`
      SELECT id, reminder_id, task_id, user_id, occurrence_date::text, occurrence_time::text,
             fire_at, status, generation, idempotency_key
      FROM reminder_jobs
      WHERE task_id = ${taskId}
      ORDER BY occurrence_date ASC, fire_at ASC, id ASC
    `;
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
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members, tasks, checklist_items, task_completions, reminders, reminder_jobs CASCADE`;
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

  it('GET /lists returns Inbox first, followed by other lists in sort_key order', async () => {
    const listB = await createExtraList(alice.id, 'Work', 'a2');
    const listA = await createExtraList(alice.id, 'Personal', 'a1');
    const listBeforeInbox = await createExtraList(alice.id, 'Alpha', 'Zz');

    const res = await apiRequest(alice, 'GET', '/lists');
    expect(res.status).toBe(200);
    const body = (await res.json()) as ListsResponse;
    expect(body.lists.map((l) => l.id)).toEqual([alice.inboxId, listBeforeInbox, listA, listB]);
    expect(body.lists[0]?.kind).toBe('inbox');
  });

  it('Phase 1a scenario: weekly task with 2 reminders -> complete -> exact job counts -> undo restores snapshot', async () => {
    // 2026-06-01 is a Monday; Europe/Madrid is CEST (UTC+2).
    // Task due 2026-06-01 09:00 local = 07:00Z; reminders at 0 min (07:00Z) and 30 min before (06:30Z).
    currentInstant = Temporal.Instant.from('2026-06-01T06:00:00Z');

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Weekly review',
      description: 'Check goals and calendar',
      priority: 3,
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
      checklist: [
        { text: 'Review inbox', checked: true },
        { text: 'Plan week', checked: false },
      ],
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 30 },
      ],
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TaskDto;
    expect(created.version).toBe(1);
    expect(created.reminders).toHaveLength(2);
    expect(created.checklist).toHaveLength(2);
    expect(created.dueAt).toBeNull(); // floating task

    // Add a dated subtask with a reminder and mark it completed before parent completion.
    const subRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: created.id,
      title: 'Prepare metrics',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:00' }],
    });
    expect(subRes.status).toBe(201);
    const subtask = (await subRes.json()) as TaskDto;
    const subCompleteRes = await apiRequest(alice, 'POST', `/tasks/${subtask.id}/complete`, {
      version: subtask.version,
    });
    expect(subCompleteRes.status).toBe(200);

    // Assert EXACTLY 2 pending reminder_jobs for the weekly task's 2026-06-01 occurrence.
    const jobsBefore = await queryReminderJobs(created.id);
    const pendingBefore = jobsBefore.filter((j) => j.status === 'pending');
    expect(pendingBefore).toHaveLength(2);
    expect(pendingBefore.map((j) => j.occurrence_date)).toEqual(['2026-06-01', '2026-06-01']);
    expect(pendingBefore.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-01T06:30:00.000Z',
      '2026-06-01T07:00:00.000Z',
    ]);

    // Complete the weekly task at 2026-06-01T07:05:00Z.
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:00Z');
    const completeRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/complete`, {
      version: created.version,
    });
    expect(completeRes.status).toBe(200);
    const completed = (await completeRes.json()) as CompleteTaskResponse;
    expect(completed.seriesEnded).toBe(false);
    expect(completed.task.status).toBe('open');
    expect(completed.task.dueDate).toBe('2026-06-08');
    expect(completed.task.occurrenceCount).toBe(1);
    expect(completed.task.version).toBe(2);
    expect(completed.task.checklist.every((c) => !c.checked)).toBe(true);
    expect(completed.task.subtasks[0]?.status).toBe('open');
    expect(completed.task.subtasks[0]?.dueDate).toBe('2026-06-08');

    // Assert EXACTLY 0 pending jobs for 2026-06-01 and EXACTLY 2 pending jobs for 2026-06-08.
    const jobsAfterComplete = await queryReminderJobs(created.id);
    const pendingOld = jobsAfterComplete.filter(
      (j) => j.status === 'pending' && j.occurrence_date === '2026-06-01',
    );
    const cancelledOld = jobsAfterComplete.filter(
      (j) => j.status === 'cancelled' && j.occurrence_date === '2026-06-01',
    );
    const pendingNext = jobsAfterComplete.filter(
      (j) => j.status === 'pending' && j.occurrence_date === '2026-06-08',
    );
    expect(pendingOld).toHaveLength(0);
    expect(cancelledOld).toHaveLength(2);
    expect(pendingNext).toHaveLength(2);
    expect(pendingNext.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-08T06:30:00.000Z',
      '2026-06-08T07:00:00.000Z',
    ]);
    expect(pendingNext.every((j) => j.generation === 2)).toBe(true);

    // Subtask's reminder job was also rescheduled for 2026-06-08 08:00 CEST (06:00Z).
    const subJobsAfter = await queryReminderJobs(subtask.id);
    const subPending = subJobsAfter.filter((j) => j.status === 'pending');
    expect(subPending).toHaveLength(1);
    expect(subPending[0]?.occurrence_date).toBe('2026-06-08');
    expect(subPending[0]?.fire_at.toISOString()).toBe('2026-06-08T06:00:00.000Z');

    // Undo within the 60 s window (10 s later).
    currentInstant = Temporal.Instant.from('2026-06-01T07:05:10Z');
    const undoRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: completed.completion.id,
    });
    expect(undoRes.status).toBe(200);
    const undone = (await undoRes.json()) as UndoTaskResponse;
    expect(undone.reversion.kind).toBe('reverted');
    expect(undone.reversion.revertsId).toBe(completed.completion.id);
    expect(undone.task.dueDate).toBe('2026-06-01');
    expect(undone.task.occurrenceCount).toBe(0);
    expect(undone.task.version).toBe(3);
    expect(undone.task.checklist[0]?.checked).toBe(true);
    expect(undone.task.checklist[1]?.checked).toBe(false);
    expect(undone.task.subtasks[0]?.status).toBe('completed');
    expect(undone.task.subtasks[0]?.dueDate).toBe('2026-06-01');

    // Assert EXACTLY 0 pending jobs for 2026-06-08 and EXACTLY the original 2 jobs pending again for 2026-06-01.
    const jobsAfterUndo = await queryReminderJobs(created.id);
    const pendingRestored = jobsAfterUndo.filter((j) => j.status === 'pending');
    expect(pendingRestored).toHaveLength(2);
    expect(pendingRestored.map((j) => j.occurrence_date)).toEqual(['2026-06-01', '2026-06-01']);
    expect(pendingRestored.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-01T06:30:00.000Z',
      '2026-06-01T07:00:00.000Z',
    ]);
    expect(pendingRestored.every((j) => j.generation === 3)).toBe(true);

    // Subtask's pending job cancelled again (it was completed in the snapshot).
    const subJobsAfterUndo = await queryReminderJobs(subtask.id);
    expect(subJobsAfterUndo.filter((j) => j.status === 'pending')).toHaveLength(0);

    // Append-only task_completions has 2 rows for the parent task: completed + reverted.
    const completions = await sql<{ kind: string; reverts_id: string | null }[]>`
      SELECT kind, reverts_id FROM task_completions WHERE task_id = ${created.id} ORDER BY completed_at ASC
    `;
    expect(completions).toEqual([
      { kind: 'completed', reverts_id: null },
      { kind: 'reverted', reverts_id: completed.completion.id },
    ]);

    // Second undo of the same completion fails with 409 cannot_undo.
    const secondUndo = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: completed.completion.id,
    });
    expect(secondUndo.status).toBe(409);
    expect(await secondUndo.json()).toEqual({ error: 'cannot_undo' });
  });

  it('creates pending reminder_jobs even when fire_at is already in the past at creation time', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T12:00:00Z');
    const res = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Already overdue reminder',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 15 }],
    });
    expect(res.status).toBe(201);
    const task = (await res.json()) as TaskDto;
    const jobs = await queryReminderJobs(task.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.status).toBe('pending');
    expect(jobs[0]?.fire_at.toISOString()).toBe('2026-06-01T06:45:00.000Z');
  });

  it('POST /tasks is idempotent on retry with the same client UUIDv7 id + payload and returns 409 on payload mismatch', async () => {
    const clientId = uuidv7();
    const payload = {
      id: clientId,
      listId: alice.inboxId,
      title: 'Idempotent task',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '14:00',
      reminders: [{ kind: 'offset', offsetMinutes: 10 }],
    };

    const first = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as TaskDto;
    expect(firstBody.id).toBe(clientId);

    const retry = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(retry.status).toBe(200);
    const retryBody = (await retry.json()) as TaskDto;
    expect(retryBody).toEqual(firstBody);

    const jobs = await queryReminderJobs(clientId);
    expect(jobs.filter((j) => j.status === 'pending')).toHaveLength(1);

    const mismatch = await apiRequest(alice, 'POST', '/tasks', {
      ...payload,
      title: 'Different title',
    });
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: 'id_conflict' });

    // A retry matches the original create payload: returns the current task even after edits,
    // and returns 409 id_conflict once the task is deleted.
    const editedRes = await apiRequest(alice, 'PATCH', `/tasks/${clientId}`, {
      version: firstBody.version,
      title: 'Edited title',
    });
    expect(editedRes.status).toBe(200);
    const editedBody = (await editedRes.json()) as TaskDto;

    const retryAfterEdit = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(retryAfterEdit.status).toBe(200);
    expect(await retryAfterEdit.json()).toEqual(editedBody);

    const delRes = await apiRequest(alice, 'DELETE', `/tasks/${clientId}`);
    expect(delRes.status).toBe(200);

    const retryAfterDelete = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(retryAfterDelete.status).toBe(409);
    expect(await retryAfterDelete.json()).toEqual({ error: 'id_conflict' });
  });

  it('POST /tasks retry returns 200 with identical body for reverse-sorted checklist items and multiple reminders created together', async () => {
    const clientId = uuidv7();
    const payload = {
      id: clientId,
      listId: alice.inboxId,
      title: 'Order-independent retry',
      dateKind: 'datetime',
      dueDate: '2026-06-12',
      dueTime: '15:00',
      checklist: [
        { text: 'Second by sortKey', sortKey: 'a1' },
        { text: 'First by sortKey', sortKey: 'a0' },
      ],
      reminders: [
        { kind: 'offset', offsetMinutes: 30 },
        { kind: 'offset', offsetMinutes: 0 },
      ],
    };

    const first = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as TaskDto;
    expect(firstBody.checklist.map((c) => c.text)).toEqual([
      'First by sortKey',
      'Second by sortKey',
    ]);
    expect(firstBody.reminders).toHaveLength(2);

    const retry = await apiRequest(alice, 'POST', '/tasks', payload);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstBody);

    // Changing reminder content on the same client ID still returns 409 id_conflict.
    const diffReminder = await apiRequest(alice, 'POST', '/tasks', {
      ...payload,
      reminders: [
        { kind: 'offset', offsetMinutes: 60 },
        { kind: 'offset', offsetMinutes: 0 },
      ],
    });
    expect(diffReminder.status).toBe(409);
    expect(await diffReminder.json()).toEqual({ error: 'id_conflict' });
  });

  it('POST /tasks retry stays idempotent after moving a task or its parent to another list and returns 409 after parent cascade delete', async () => {
    const secondListId = await createExtraList(alice.id, 'Work', 'a1');

    // (a) Create a parent in Inbox and a subtask with only { id, parentId, title }.
    const parentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Parent task',
    });
    expect(parentRes.status).toBe(201);
    const parent = (await parentRes.json()) as TaskDto;

    const childId = uuidv7();
    const childPayload = {
      id: childId,
      parentId: parent.id,
      title: 'Subtask without explicit listId',
    };
    const childRes = await apiRequest(alice, 'POST', '/tasks', childPayload);
    expect(childRes.status).toBe(201);
    const child = (await childRes.json()) as TaskDto;
    expect(child.id).toBe(childId);
    expect(child.listId).toBe(alice.inboxId);
    expect(child.parentId).toBe(parent.id);

    // Move the parent to another list owned by Alice; child moves with it.
    const movedParentRes = await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
      version: parent.version,
      listId: secondListId,
    });
    expect(movedParentRes.status).toBe(200);
    const movedParent = (await movedParentRes.json()) as TaskDto;
    expect(movedParent.listId).toBe(secondListId);

    // Retrying the identical subtask create payload returns 200 with the child in its new list.
    const retryAfterParentMove = await apiRequest(alice, 'POST', '/tasks', childPayload);
    expect(retryAfterParentMove.status).toBe(200);
    const retriedChild = (await retryAfterParentMove.json()) as TaskDto;
    expect(retriedChild.id).toBe(childId);
    expect(retriedChild.listId).toBe(secondListId);
    expect(retriedChild.parentId).toBe(parent.id);

    // Retrying with a different payload still returns 409 id_conflict.
    const diffChildRetry = await apiRequest(alice, 'POST', '/tasks', {
      ...childPayload,
      title: 'Different subtask title',
    });
    expect(diffChildRetry.status).toBe(409);
    expect(await diffChildRetry.json()).toEqual({ error: 'id_conflict' });

    // `listId` is compared as sent: omitting it and sending the parent's list are different payloads.
    const childRetryWithOriginalParentList = await apiRequest(alice, 'POST', '/tasks', {
      ...childPayload,
      listId: alice.inboxId,
    });
    expect(childRetryWithOriginalParentList.status).toBe(409);
    expect(await childRetryWithOriginalParentList.json()).toEqual({ error: 'id_conflict' });

    const childRetryWithCurrentParentList = await apiRequest(alice, 'POST', '/tasks', {
      ...childPayload,
      listId: secondListId,
    });
    expect(childRetryWithCurrentParentList.status).toBe(409);
    expect(await childRetryWithCurrentParentList.json()).toEqual({ error: 'id_conflict' });

    // (b) Delete the parent (cascade-deleting the child); retrying the identical child payload returns 409 id_conflict.
    const delParentRes = await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`);
    expect(delParentRes.status).toBe(200);

    const retryAfterParentDelete = await apiRequest(alice, 'POST', '/tasks', childPayload);
    expect(retryAfterParentDelete.status).toBe(409);
    expect(await retryAfterParentDelete.json()).toEqual({ error: 'id_conflict' });

    // A non-member reusing that cascade-deleted child's ID in their own list still gets 404 not_found.
    const foreignRetry = await apiRequest(bob, 'POST', '/tasks', {
      id: childId,
      listId: bob.inboxId,
      title: 'Foreign collision with deleted child',
    });
    expect(foreignRetry.status).toBe(404);
    expect(await foreignRetry.json()).toEqual({ error: 'not_found' });

    // (c) Top-level task created in Inbox, moved to another list owned by Alice -> retrying original payload returns 200 in the new list.
    const topId = uuidv7();
    const topPayload = {
      id: topId,
      listId: alice.inboxId,
      title: 'Movable top-level task',
    };
    const topRes = await apiRequest(alice, 'POST', '/tasks', topPayload);
    expect(topRes.status).toBe(201);
    const top = (await topRes.json()) as TaskDto;

    const movedTopRes = await apiRequest(alice, 'PATCH', `/tasks/${top.id}`, {
      version: top.version,
      listId: secondListId,
    });
    expect(movedTopRes.status).toBe(200);
    const movedTop = (await movedTopRes.json()) as TaskDto;
    expect(movedTop.listId).toBe(secondListId);

    const retryMovedTop = await apiRequest(alice, 'POST', '/tasks', topPayload);
    expect(retryMovedTop.status).toBe(200);
    expect(await retryMovedTop.json()).toEqual(movedTop);

    // Retrying the moved top-level task with the new listId (different from original request) returns 409 id_conflict.
    const retryMovedTopNewList = await apiRequest(alice, 'POST', '/tasks', {
      ...topPayload,
      listId: secondListId,
    });
    expect(retryMovedTopNewList.status).toBe(409);
    expect(await retryMovedTopNewList.json()).toEqual({ error: 'id_conflict' });
  });

  it('POST /tasks retry stays snapshot-consistent under concurrent parent cascade delete on both pre-write and tasks_pkey paths', async () => {
    // Dedicated second connection so the paused retry transaction and the concurrent HTTP DELETE
    // deterministically execute on two separate PostgreSQL connections.
    const retrySql = createSql(databaseUrl!, { max: 1 });
    const retryDb = createDb(retrySql);

    try {
      for (const path of ['pre-write', 'tasks_pkey'] as const) {
        const parentRes = await apiRequest(alice, 'POST', '/tasks', {
          listId: alice.inboxId,
          title: `Parent for concurrent delete (${path})`,
        });
        expect(parentRes.status).toBe(201);
        const parent = (await parentRes.json()) as TaskDto;

        const childId = uuidv7();
        const childPayload = {
          id: childId,
          parentId: parent.id,
          title: `Subtask with checklist (${path})`,
          checklist: [{ text: 'Must stay consistent' }],
        };
        const childRes = await apiRequest(alice, 'POST', '/tasks', childPayload);
        expect(childRes.status).toBe(201);
        const child = (await childRes.json()) as TaskDto;
        expect(child.checklist).toHaveLength(1);
        expect(child.checklist[0]?.text).toBe('Must stay consistent');

        const parsedInput = createTaskInputSchema.parse(childPayload);

        let signalRowRead!: () => void;
        const rowReadReached = new Promise<void>((resolve) => {
          signalRowRead = resolve;
        });
        let signalResume!: () => void;
        const resumeHydration = new Promise<void>((resolve) => {
          signalResume = resolve;
        });

        // Start retry on connection 1 and pause strictly between reading the task row and hydrating.
        const retryPromise = createTask(retryDb, alice.id, parsedInput, nowInstant(), {
          skipPreWriteRetryLookup: path === 'tasks_pkey',
          afterRetryRowRead: async () => {
            signalRowRead();
            await resumeHydration;
          },
        });

        let retryOutcome: { task: TaskDto; created: boolean } | undefined;
        let retryError: unknown;
        const retrySettled = retryPromise.then(
          (outcome) => {
            retryOutcome = outcome;
            return 'settled' as const;
          },
          (err) => {
            retryError = err;
            return 'settled' as const;
          },
        );

        try {
          const first = await Promise.race([
            rowReadReached.then(() => 'hook' as const),
            retrySettled,
          ]);
          if (first !== 'hook') {
            throw new Error(
              `createTask settled before afterRetryRowRead hook (outcome=${String(retryOutcome !== undefined)}, error=${String(retryError)})`,
            );
          }

          // Complete a cascade delete of the parent on connection 2 via the HTTP API.
          const delRes = await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`);
          expect(delRes.status).toBe(200);
        } finally {
          // Always release the hydration gate and await retry settlement before closing retrySql.
          signalResume();
          await retrySettled;
        }

        if (retryOutcome !== undefined) {
          // Valid outcome 1: complete pre-delete snapshot DTO (same version, 1 checklist item).
          expect(retryOutcome.created).toBe(false);
          expect(retryOutcome.task.version).toBe(child.version);
          expect(retryOutcome.task.checklist).toHaveLength(1);
          expect(retryOutcome.task).toEqual(child);
        } else {
          // Valid outcome 2: 409 id_conflict (never a torn DTO with an empty checklist).
          expect(retryError).toBeInstanceOf(ApiError);
          expect((retryError as ApiError).status).toBe(409);
          expect((retryError as ApiError).code).toBe('id_conflict');
        }

        // After the cascade delete has committed, any subsequent retry must return 409 id_conflict.
        const postDeleteRetry = await apiRequest(alice, 'POST', '/tasks', childPayload);
        expect(postDeleteRetry.status).toBe(409);
        expect(await postDeleteRetry.json()).toEqual({ error: 'id_conflict' });
      }

      // Concurrent identical subtask creates still resolve via the tasks_pkey path (one 201, rest 200).
      const raceParentRes = await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Parent for concurrent creates',
      });
      expect(raceParentRes.status).toBe(201);
      const raceParent = (await raceParentRes.json()) as TaskDto;

      const raceChildId = uuidv7();
      const racePayload = {
        id: raceChildId,
        parentId: raceParent.id,
        title: 'Concurrent subtask create',
        checklist: [{ text: 'Shared checklist item' }],
      };
      const responses = await Promise.all(
        Array.from({ length: 6 }, () => apiRequest(alice, 'POST', '/tasks', racePayload)),
      );
      const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
      expect(statuses).toEqual([200, 200, 200, 200, 200, 201]);

      const bodies = (await Promise.all(responses.map((r) => r.json()))) as TaskDto[];
      for (const body of bodies) {
        expect(body.id).toBe(raceChildId);
        expect(body.checklist).toHaveLength(1);
        expect(body.checklist[0]?.text).toBe('Shared checklist item');
        expect(body).toEqual(bodies[0]);
      }
    } finally {
      await retrySql.end();
    }
  });

  it('skip consumes COUNT, series end completes the task for good, and undo reopens it', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: '3-day course',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
      reminders: [
        { kind: 'allday', daysBefore: 0, atTime: '09:00' },
        { kind: 'allday', daysBefore: 0, atTime: '18:00' },
      ],
    });
    expect(createRes.status).toBe(201);
    let task = (await createRes.json()) as TaskDto;

    const pendingBeforeSkip = (await queryReminderJobs(task.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(pendingBeforeSkip).toHaveLength(2);
    expect(pendingBeforeSkip.map((j) => j.occurrence_date)).toEqual(['2026-06-01', '2026-06-01']);

    // Occurrence 1: skip → consumes COUNT (occurrenceCount: 1), advances to 2026-06-02.
    const skipRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/skip`, {
      version: task.version,
    });
    expect(skipRes.status).toBe(200);
    const skipped = (await skipRes.json()) as CompleteTaskResponse;
    expect(skipped.completion.kind).toBe('skipped');
    expect(skipped.seriesEnded).toBe(false);
    expect(skipped.task.dueDate).toBe('2026-06-02');
    expect(skipped.task.occurrenceCount).toBe(1);
    task = skipped.task;

    // Complete pending-job set immediately after skip: 0 for 2026-06-01, exactly 2 for 2026-06-02.
    const jobsAfterSkip = await queryReminderJobs(task.id);
    const pendingSkippedOcc = jobsAfterSkip.filter(
      (j) => j.status === 'pending' && j.occurrence_date === '2026-06-01',
    );
    const cancelledSkippedOcc = jobsAfterSkip.filter(
      (j) => j.status === 'cancelled' && j.occurrence_date === '2026-06-01',
    );
    const pendingAfterSkip = jobsAfterSkip.filter((j) => j.status === 'pending');
    expect(pendingSkippedOcc).toHaveLength(0);
    expect(cancelledSkippedOcc).toHaveLength(2);
    expect(pendingAfterSkip).toHaveLength(2);
    expect(pendingAfterSkip.map((j) => j.occurrence_date)).toEqual(['2026-06-02', '2026-06-02']);
    expect(pendingAfterSkip.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-02T07:00:00.000Z',
      '2026-06-02T16:00:00.000Z',
    ]);
    expect(pendingAfterSkip.every((j) => j.generation === task.version)).toBe(true);

    // Occurrence 2: complete → occurrenceCount: 2, advances to 2026-06-03.
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    const c2Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
      version: task.version,
    });
    expect(c2Res.status).toBe(200);
    const c2 = (await c2Res.json()) as CompleteTaskResponse;
    expect(c2.seriesEnded).toBe(false);
    expect(c2.task.dueDate).toBe('2026-06-03');
    expect(c2.task.occurrenceCount).toBe(2);
    task = c2.task;

    const pendingAfterC2 = (await queryReminderJobs(task.id)).filter((j) => j.status === 'pending');
    expect(pendingAfterC2).toHaveLength(2);
    expect(pendingAfterC2.map((j) => j.occurrence_date)).toEqual(['2026-06-03', '2026-06-03']);

    // Occurrence 3 (final): complete → seriesEnded: true, task completed for good, 0 pending jobs.
    currentInstant = Temporal.Instant.from('2026-06-03T08:00:00Z');
    const c3Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
      version: task.version,
    });
    expect(c3Res.status).toBe(200);
    const c3 = (await c3Res.json()) as CompleteTaskResponse;
    expect(c3.seriesEnded).toBe(true);
    expect(c3.endReason).toBe('count');
    expect(c3.task.status).toBe('completed');
    expect(c3.task.occurrenceCount).toBe(3);

    const jobsEnded = await queryReminderJobs(task.id);
    expect(jobsEnded.filter((j) => j.status === 'pending')).toHaveLength(0);

    // Undo final completion → back to open on 2026-06-03 with exactly 2 pending jobs.
    currentInstant = Temporal.Instant.from('2026-06-03T08:00:15Z');
    const undoFinal = await apiRequest(alice, 'POST', `/tasks/${task.id}/undo`, {
      completionId: c3.completion.id,
    });
    expect(undoFinal.status).toBe(200);
    const undoneFinal = (await undoFinal.json()) as UndoTaskResponse;
    expect(undoneFinal.task.status).toBe('open');
    expect(undoneFinal.task.dueDate).toBe('2026-06-03');
    expect(undoneFinal.task.occurrenceCount).toBe(2);
    const jobsReopened = (await queryReminderJobs(task.id)).filter((j) => j.status === 'pending');
    expect(jobsReopened).toHaveLength(2);
    expect(jobsReopened.map((j) => j.occurrence_date)).toEqual(['2026-06-03', '2026-06-03']);

    // Skip on non-recurring task returns 400.
    const plainRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'One-off',
    });
    const plain = (await plainRes.json()) as TaskDto;
    const badSkip = await apiRequest(alice, 'POST', `/tasks/${plain.id}/skip`, {
      version: plain.version,
    });
    expect(badSkip.status).toBe(400);
    expect(await badSkip.json()).toEqual({ error: 'not_recurring' });
  });

  it('supports repeat_from=completion and rejects disallowed RRULE parts for completion mode', async () => {
    const badRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Bad completion rule',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      repeatFrom: 'completion',
    });
    expect(badRes.status).toBe(400);
    expect(await badRes.json()).toEqual({ error: 'invalid_rrule_for_completion_mode' });

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Water plants',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '18:00',
      rrule: 'FREQ=DAILY;INTERVAL=3',
      repeatFrom: 'completion',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    expect(createRes.status).toBe(201);
    const task = (await createRes.json()) as TaskDto;

    // Complete 4 days late on 2026-06-05 (Madrid civil day 2026-06-05) -> next is 2026-06-08 18:00.
    currentInstant = Temporal.Instant.from('2026-06-05T10:00:00Z');
    const compRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
      version: task.version,
    });
    expect(compRes.status).toBe(200);
    const comp = (await compRes.json()) as CompleteTaskResponse;
    expect(comp.task.dueDate).toBe('2026-06-08');
    expect(comp.task.dueTime).toBe('18:00:00');
    const pending = (await queryReminderJobs(task.id)).filter((j) => j.status === 'pending');
    expect(pending).toHaveLength(1);
    expect(pending[0]?.fire_at.toISOString()).toBe('2026-06-08T16:00:00.000Z');
  });

  it('handles DST spring-forward gap, fall-back overlap, and weekly transition end-to-end', async () => {
    currentInstant = Temporal.Instant.from('2026-03-20T10:00:00Z');

    // Spring-forward gap: 2026-03-29 02:30 Europe/Madrid -> 03:30+02:00 (01:30Z).
    // 1 day before (1440 min) uses civil-day arithmetic -> 2026-03-28 02:30+01:00 (01:30Z).
    const springRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Spring gap',
      dateKind: 'datetime',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      timeZone: 'Europe/Madrid',
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 1440 },
      ],
    });
    expect(springRes.status).toBe(201);
    const springTask = (await springRes.json()) as TaskDto;
    expect(springTask.dueAt).toBe('2026-03-29T01:30:00Z');
    const springJobs = (await queryReminderJobs(springTask.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(springJobs.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-03-28T01:30:00.000Z',
      '2026-03-29T01:30:00.000Z',
    ]);

    // Fall-back overlap: 2026-10-25 02:30 Europe/Madrid -> first instant 02:30+02:00 (00:30Z).
    const fallRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Fall overlap',
      dateKind: 'datetime',
      dueDate: '2026-10-25',
      dueTime: '02:30',
      timeZone: 'Europe/Madrid',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    expect(fallRes.status).toBe(201);
    const fallTask = (await fallRes.json()) as TaskDto;
    expect(fallTask.dueAt).toBe('2026-10-25T00:30:00Z');
    const fallJobs = (await queryReminderJobs(fallTask.id)).filter((j) => j.status === 'pending');
    expect(fallJobs[0]?.fire_at.toISOString()).toBe('2026-10-25T00:30:00.000Z');

    // Weekly recurring task crossing spring-forward: 2026-03-22 09:00 CET (08:00Z) -> 2026-03-29 09:00 CEST (07:00Z).
    const weeklyDstRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Sunday standup',
      dateKind: 'datetime',
      dueDate: '2026-03-22',
      dueTime: '09:00',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const weeklyDst = (await weeklyDstRes.json()) as TaskDto;
    expect(
      (await queryReminderJobs(weeklyDst.id))
        .filter((j) => j.status === 'pending')[0]
        ?.fire_at.toISOString(),
    ).toBe('2026-03-22T08:00:00.000Z');

    currentInstant = Temporal.Instant.from('2026-03-22T08:05:00Z');
    const advRes = await apiRequest(alice, 'POST', `/tasks/${weeklyDst.id}/complete`, {
      version: weeklyDst.version,
    });
    expect(advRes.status).toBe(200);
    const advJobs = (await queryReminderJobs(weeklyDst.id)).filter((j) => j.status === 'pending');
    expect(advJobs).toHaveLength(1);
    expect(advJobs[0]?.occurrence_date).toBe('2026-03-29');
    expect(advJobs[0]?.fire_at.toISOString()).toBe('2026-03-29T07:00:00.000Z');
  });

  it('PATCH /me recomputes pending fire_at for floating and all-day tasks while leaving pinned tasks unchanged', async () => {
    // Alice starts in Europe/Madrid (2026-06-15 is CEST = UTC+2).
    const floatingRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Floating 09:00',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const floating = (await floatingRes.json()) as TaskDto;
    expect(floating.dueAt).toBeNull();

    const alldayRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'All-day task',
      dateKind: 'allday',
      dueDate: '2026-06-15',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: null }],
    });
    const allday = (await alldayRes.json()) as TaskDto;
    expect(allday.dueAt).toBeNull();

    const pinnedRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Pinned NY 09:00',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '09:00',
      timeZone: 'America/New_York',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const pinned = (await pinnedRes.json()) as TaskDto;
    expect(pinned.dueAt).toBe('2026-06-15T13:00:00Z');

    // Second user (Bob) also has a floating task in Europe/Madrid — must stay untouched.
    const bobFloatingRes = await apiRequest(bob, 'POST', '/tasks', {
      listId: bob.inboxId,
      title: 'Bob floating 09:00',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const bobFloating = (await bobFloatingRes.json()) as TaskDto;

    // Before zone change: Madrid CEST (UTC+2) — assert full pending set per task.
    const floatingBefore = (await queryReminderJobs(floating.id)).filter(
      (j) => j.status === 'pending',
    );
    const alldayBefore = (await queryReminderJobs(allday.id)).filter((j) => j.status === 'pending');
    const pinnedBefore = (await queryReminderJobs(pinned.id)).filter((j) => j.status === 'pending');
    const bobBefore = (await queryReminderJobs(bobFloating.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(floatingBefore.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-15T07:00:00.000Z',
    ]);
    expect(alldayBefore.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T04:00:00.000Z']);
    expect(pinnedBefore.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T13:00:00.000Z']);
    expect(bobBefore.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T07:00:00.000Z']);

    // Reject invalid fixed-offset timeZone
    const badZone = await apiRequest(alice, 'PATCH', '/me', { version: 1, timeZone: '+02:00' });
    expect(badZone.status).toBe(400);
    expect(await badZone.json()).toEqual({ error: 'invalid_time_zone' });

    // Switch Alice to US/Eastern (canonicalizes to America/New_York, EDT = UTC-4)
    const patchMe = await apiRequest(alice, 'PATCH', '/me', { version: 1, timeZone: 'US/Eastern' });
    expect(patchMe.status).toBe(200);
    const me = (await patchMe.json()) as Me;
    expect(me.timeZone).toBe('America/New_York');

    // Assert full pending set per task: Alice's floating & all-day jobs recomputed, pinned keeps
    // exact same job identity & fire_at, and Bob's floating job is completely untouched.
    const floatingAfter = (await queryReminderJobs(floating.id)).filter(
      (j) => j.status === 'pending',
    );
    const alldayAfter = (await queryReminderJobs(allday.id)).filter((j) => j.status === 'pending');
    const pinnedAfter = (await queryReminderJobs(pinned.id)).filter((j) => j.status === 'pending');
    const bobAfter = (await queryReminderJobs(bobFloating.id)).filter(
      (j) => j.status === 'pending',
    );

    expect(floatingAfter.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T13:00:00.000Z']);
    expect(alldayAfter.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T10:00:00.000Z']);
    expect(pinnedAfter.map((j) => j.id)).toEqual(pinnedBefore.map((j) => j.id));
    expect(pinnedAfter.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T13:00:00.000Z']);
    expect(bobAfter.map((j) => j.id)).toEqual(bobBefore.map((j) => j.id));
    expect(bobAfter.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-15T07:00:00.000Z']);
  });

  it('enforces optimistic concurrency (409), 60 s undo window, and task edit invalidating undo', async () => {
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Concurrency test',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '10:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    const task = (await createRes.json()) as TaskDto;

    // Update bumps version 1 -> 2
    const patchOk = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: 1,
      title: 'Updated title',
    });
    expect(patchOk.status).toBe(200);

    // Stale version 1 -> 409 version_conflict
    const patchStale = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: 1,
      title: 'Stale write',
    });
    expect(patchStale.status).toBe(409);
    expect(await patchStale.json()).toEqual({ error: 'version_conflict', currentVersion: 2 });

    // Complete at version 2 -> version 3
    const compRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, { version: 2 });
    expect(compRes.status).toBe(200);
    const comp = (await compRes.json()) as CompleteTaskResponse;

    // Edit task after completion (version 3 -> 4) -> undo now fails with 409 cannot_undo
    const postCompEdit = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: 3,
      description: 'Edited after complete',
    });
    expect(postCompEdit.status).toBe(200);
    const undoEdited = await apiRequest(alice, 'POST', `/tasks/${task.id}/undo`, {
      completionId: comp.completion.id,
    });
    expect(undoEdited.status).toBe(409);
    expect(await undoEdited.json()).toEqual({ error: 'cannot_undo' });

    // Window expiry test (> 60 s after completion -> 409 cannot_undo)
    const t2Res = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Window test',
    });
    const t2 = (await t2Res.json()) as TaskDto;
    const c2Res = await apiRequest(alice, 'POST', `/tasks/${t2.id}/complete`, { version: 1 });
    const c2 = (await c2Res.json()) as CompleteTaskResponse;
    currentInstant = currentInstant.add({ seconds: 61 });
    const undoLate = await apiRequest(alice, 'POST', `/tasks/${t2.id}/undo`, {
      completionId: c2.completion.id,
    });
    expect(undoLate.status).toBe(409);
    expect(await undoLate.json()).toEqual({ error: 'cannot_undo' });
  });

  it('soft-deletes task + subtasks, cancels pending jobs, and supports restore within 60 s', async () => {
    const parentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Parent to delete',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '11:00',
      reminders: [{ kind: 'offset', offsetMinutes: 15 }],
    });
    const parent = (await parentRes.json()) as TaskDto;

    const childRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Child to delete',
      dateKind: 'allday',
      dueDate: '2026-06-10',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:00' }],
    });
    const child = (await childRes.json()) as TaskDto;

    // Delete parent
    const delRes = await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`);
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as DeleteTaskResponse;
    expect(delBody.version).toBe(2);

    // Both parent and child now 404 on GET and have 0 pending jobs
    expect((await apiRequest(alice, 'GET', `/tasks/${parent.id}`)).status).toBe(404);
    expect((await apiRequest(alice, 'GET', `/tasks/${child.id}`)).status).toBe(404);
    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      0,
    );
    expect((await queryReminderJobs(child.id)).filter((j) => j.status === 'pending')).toHaveLength(
      0,
    );

    // Wrong version on restore -> 409 version_conflict
    const badRestore = await apiRequest(alice, 'POST', `/tasks/${parent.id}/restore`, {
      version: 1,
    });
    expect(badRestore.status).toBe(409);
    expect(await badRestore.json()).toEqual({ error: 'version_conflict', currentVersion: 2 });

    // Restore within 60 s -> parent, child, and their pending jobs are back!
    currentInstant = currentInstant.add({ seconds: 30 });
    const restoreRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/restore`, {
      version: 2,
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as TaskDto;
    expect(restored.version).toBe(3);
    expect(restored.subtasks).toHaveLength(1);
    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );
    expect((await queryReminderJobs(child.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );

    // Delete again and wait > 60 s -> restore fails with 409 cannot_restore
    const delAgain = await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`);
    const delAgainBody = (await delAgain.json()) as DeleteTaskResponse;
    currentInstant = currentInstant.add({ seconds: 61 });
    const lateRestore = await apiRequest(alice, 'POST', `/tasks/${parent.id}/restore`, {
      version: delAgainBody.version,
    });
    expect(lateRestore.status).toBe(409);
    expect(await lateRestore.json()).toEqual({ error: 'cannot_restore' });
  });

  it('restore does not resurrect a subtask independently deleted at the exact same instant as its parent', async () => {
    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Parent with two children',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '11:00',
        reminders: [{ kind: 'offset', offsetMinutes: 15 }],
      })
    ).json()) as TaskDto;

    const childIndependent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent.id,
        title: 'Independently deleted child',
        dateKind: 'allday',
        dueDate: '2026-06-10',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:00' }],
      })
    ).json()) as TaskDto;

    const childCascaded = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent.id,
        title: 'Cascade deleted child',
        dateKind: 'allday',
        dueDate: '2026-06-10',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
      })
    ).json()) as TaskDto;

    // Delete childIndependent and then parent at the EXACT same injected instant.
    currentInstant = Temporal.Instant.from('2026-06-01T09:00:00Z');
    const delChild = await apiRequest(alice, 'DELETE', `/tasks/${childIndependent.id}`);
    expect(delChild.status).toBe(200);
    const delParent = await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`);
    expect(delParent.status).toBe(200);
    const delParentBody = (await delParent.json()) as DeleteTaskResponse;

    // Restore parent 10 s later: only parent + childCascaded come back; childIndependent stays deleted with 0 pending jobs.
    currentInstant = currentInstant.add({ seconds: 10 });
    const restoreRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/restore`, {
      version: delParentBody.version,
    });
    expect(restoreRes.status).toBe(200);
    const restored = (await restoreRes.json()) as TaskDto;
    expect(restored.subtasks.map((s) => s.id)).toEqual([childCascaded.id]);

    expect((await apiRequest(alice, 'GET', `/tasks/${childIndependent.id}`)).status).toBe(404);
    expect(
      (await queryReminderJobs(childIndependent.id)).filter((j) => j.status === 'pending'),
    ).toHaveLength(0);
    expect(
      (await queryReminderJobs(childCascaded.id)).filter((j) => j.status === 'pending'),
    ).toHaveLength(1);
    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );
  });

  it('enforces 5-reminder limit, reminder/date-kind mismatch 400, and reminder CRUD', async () => {
    const noDateRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'No date',
    });
    const noDate = (await noDateRes.json()) as TaskDto;

    // Reminder on no-date task -> 400
    const remOnNoDate = await apiRequest(alice, 'POST', `/tasks/${noDate.id}/reminders`, {
      kind: 'offset',
      offsetMinutes: 0,
    });
    expect(remOnNoDate.status).toBe(400);
    expect(await remOnNoDate.json()).toEqual({ error: 'incompatible_reminder_kind' });

    const dtRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Timed task',
      dateKind: 'datetime',
      dueDate: '2026-06-12',
      dueTime: '15:00',
    });
    const dtTask = (await dtRes.json()) as TaskDto;

    // Mismatched allday reminder on datetime task -> 400
    const mismatchRem = await apiRequest(alice, 'POST', `/tasks/${dtTask.id}/reminders`, {
      kind: 'allday',
      daysBefore: 0,
    });
    expect(mismatchRem.status).toBe(400);
    expect(await mismatchRem.json()).toEqual({ error: 'incompatible_reminder_kind' });

    // Add 5 valid reminders -> all succeed; 6th -> 400 too_many_reminders
    let lastReminderId = '';
    for (const offset of [0, 5, 10, 30, 60]) {
      const r = await apiRequest(alice, 'POST', `/tasks/${dtTask.id}/reminders`, {
        kind: 'offset',
        offsetMinutes: offset,
      });
      expect(r.status).toBe(201);
      const body = (await r.json()) as { reminder: { id: string } };
      lastReminderId = body.reminder.id;
    }
    expect((await queryReminderJobs(dtTask.id)).filter((j) => j.status === 'pending')).toHaveLength(
      5,
    );

    const sixth = await apiRequest(alice, 'POST', `/tasks/${dtTask.id}/reminders`, {
      kind: 'offset',
      offsetMinutes: 120,
    });
    expect(sixth.status).toBe(400);
    expect(await sixth.json()).toEqual({ error: 'too_many_reminders' });

    // Switching datetime -> allday without replacing reminders -> 400
    const currentTask = (await (
      await apiRequest(alice, 'GET', `/tasks/${dtTask.id}`)
    ).json()) as TaskDto;
    const badKindSwitch = await apiRequest(alice, 'PATCH', `/tasks/${dtTask.id}`, {
      version: currentTask.version,
      dateKind: 'allday',
    });
    expect(badKindSwitch.status).toBe(400);
    expect(await badKindSwitch.json()).toEqual({ error: 'incompatible_reminder_kind' });

    // Update & delete reminder -> pending jobs stay exact
    const patchRem = await apiRequest(
      alice,
      'PATCH',
      `/tasks/${dtTask.id}/reminders/${lastReminderId}`,
      { version: 1, kind: 'offset', offsetMinutes: 45 },
    );
    expect(patchRem.status).toBe(200);
    expect((await queryReminderJobs(dtTask.id)).filter((j) => j.status === 'pending')).toHaveLength(
      5,
    );

    const delRem = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${dtTask.id}/reminders/${lastReminderId}`,
    );
    expect(delRem.status).toBe(200);
    expect((await queryReminderJobs(dtTask.id)).filter((j) => j.status === 'pending')).toHaveLength(
      4,
    );

    // Switching dateKind to 'none' removes remaining reminders and cancels pending jobs
    const refreshed = (await (
      await apiRequest(alice, 'GET', `/tasks/${dtTask.id}`)
    ).json()) as TaskDto;
    const clearDate = await apiRequest(alice, 'PATCH', `/tasks/${dtTask.id}`, {
      version: refreshed.version,
      dateKind: 'none',
    });
    expect(clearDate.status).toBe(200);
    const cleared = (await clearDate.json()) as TaskDto;
    expect(cleared.reminders).toHaveLength(0);
    expect((await queryReminderJobs(dtTask.id)).filter((j) => j.status === 'pending')).toHaveLength(
      0,
    );
  });

  it('enforces subtask rules (same list on move, no grandchildren, no rrule) and checklist CRUD + reorder', async () => {
    const workListId = await createExtraList(alice.id, 'Work', 'a1');
    const parentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Project launch',
    });
    const parent = (await parentRes.json()) as TaskDto;

    // Subtask with mismatched listId -> 400
    const badListSub = await apiRequest(alice, 'POST', '/tasks', {
      listId: workListId,
      parentId: parent.id,
      title: 'Wrong list sub',
    });
    expect(badListSub.status).toBe(400);
    expect(await badListSub.json()).toEqual({ error: 'subtask_list_mismatch' });

    // Subtask with rrule -> 400
    const badRRuleSub = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Recurring sub',
      dateKind: 'allday',
      dueDate: '2026-06-10',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });
    expect(badRRuleSub.status).toBe(400);
    expect(await badRRuleSub.json()).toEqual({ error: 'subtask_cannot_recur' });

    // Valid subtask inherits parent's list
    const subRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Write release notes',
    });
    expect(subRes.status).toBe(201);
    const sub = (await subRes.json()) as TaskDto;
    expect(sub.listId).toBe(alice.inboxId);

    // Grandchild rejected by API AND DB trigger
    const grandchildRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: sub.id,
      title: 'Grandchild',
    });
    expect(grandchildRes.status).toBe(400);
    expect(await grandchildRes.json()).toEqual({ error: 'max_subtask_depth_exceeded' });

    await expect(
      sql`
        INSERT INTO tasks (id, list_id, parent_id, created_by, title, sort_key)
        VALUES (${uuidv7()}, ${alice.inboxId}, ${sub.id}, ${alice.id}, 'DB grandchild', 'a0')
      `,
    ).rejects.toThrow();

    // Moving subtask independently -> 400
    const moveSub = await apiRequest(alice, 'PATCH', `/tasks/${sub.id}`, {
      version: sub.version,
      listId: workListId,
    });
    expect(moveSub.status).toBe(400);
    expect(await moveSub.json()).toEqual({ error: 'cannot_move_subtask_independently' });

    // Moving parent to Work moves subtask into Work atomically!
    const moveParent = await apiRequest(alice, 'PATCH', `/tasks/${parent.id}`, {
      version: parent.version,
      listId: workListId,
    });
    expect(moveParent.status).toBe(200);
    const moved = (await moveParent.json()) as TaskDto;
    expect(moved.listId).toBe(workListId);
    expect(moved.subtasks[0]?.listId).toBe(workListId);

    // Verify Inbox is now empty and Work has the moved task
    const inboxTasks = (await (
      await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks`)
    ).json()) as TasksResponse;
    expect(inboxTasks.tasks).toHaveLength(0);
    const workTasks = (await (
      await apiRequest(alice, 'GET', `/lists/${workListId}/tasks`)
    ).json()) as TasksResponse;
    expect(workTasks.tasks.map((t) => t.id)).toEqual([parent.id]);

    // Checklist CRUD + reorder
    const c1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/checklist`, { text: 'First' })
    ).json()) as { item: { id: string; version: number } };
    const c2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/checklist`, { text: 'Second' })
    ).json()) as { item: { id: string; version: number } };
    const c3 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/checklist`, { text: 'Third' })
    ).json()) as { item: { id: string; version: number } };

    const patchItem = await apiRequest(
      alice,
      'PATCH',
      `/tasks/${parent.id}/checklist/${c1.item.id}`,
      {
        version: c1.item.version,
        text: 'First edited',
        checked: true,
      },
    );
    expect(patchItem.status).toBe(200);

    const reorder = await apiRequest(alice, 'POST', `/tasks/${parent.id}/checklist/reorder`, {
      itemIds: [c3.item.id, c1.item.id, c2.item.id],
    });
    expect(reorder.status).toBe(200);

    const delItem = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${parent.id}/checklist/${c2.item.id}`,
    );
    expect(delItem.status).toBe(200);

    const afterChecklist = (await (
      await apiRequest(alice, 'GET', `/tasks/${parent.id}`)
    ).json()) as TaskDto;
    expect(afterChecklist.checklist.map((i) => i.text)).toEqual(['Third', 'First edited']);
    expect(afterChecklist.checklist[1]?.checked).toBe(true);
  });

  it('non-recurring parent complete with completeSubtasks=false preserves subtask jobs on undo, and completeSubtasks=true completes & restores subtasks', async () => {
    const pRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Non-recurring parent',
      dateKind: 'allday',
      dueDate: '2026-06-15',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
    });
    const parent = (await pRes.json()) as TaskDto;

    const sRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Subtask with reminder',
      dateKind: 'allday',
      dueDate: '2026-06-14',
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
    });
    const sub = (await sRes.json()) as TaskDto;

    // 1. Complete parent with completeSubtasks=false -> subtask stays open and keeps its pending job
    const c1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
        version: parent.version,
        completeSubtasks: false,
      })
    ).json()) as CompleteTaskResponse;
    expect(c1.task.status).toBe('completed');
    expect(c1.task.subtasks[0]?.status).toBe('open');
    expect((await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending')).toHaveLength(1);

    // Undo cleanly without colliding on untouched subtask job
    const u1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/undo`, {
        completionId: c1.completion.id,
      })
    ).json()) as UndoTaskResponse;
    expect(u1.task.status).toBe('open');
    expect((await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending')).toHaveLength(1);

    // 2. Complete parent with completeSubtasks=true -> subtask also completed & job cancelled
    const c2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
        version: u1.task.version,
        completeSubtasks: true,
      })
    ).json()) as CompleteTaskResponse;
    expect(c2.task.subtasks[0]?.status).toBe('completed');
    expect((await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending')).toHaveLength(0);

    // Undo restores both parent and subtask + their pending jobs
    const u2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/undo`, {
        completionId: c2.completion.id,
      })
    ).json()) as UndoTaskResponse;
    expect(u2.task.subtasks[0]?.status).toBe('open');
    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );
    expect((await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending')).toHaveLength(1);
  });

  it('isolation: a second user gets 404 on EVERY new endpoint for the first user resources', async () => {
    // Set up Alice's task, checklist item, reminder, completion, and a deleted task.
    const tRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Alice private task',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
      checklist: [{ text: 'Alice item' }],
      reminders: [{ kind: 'offset', offsetMinutes: 10 }],
    });
    expect(tRes.status).toBe(201);
    const aliceTask = (await tRes.json()) as TaskDto;
    const aliceItemId = aliceTask.checklist[0]!.id;
    const aliceReminderId = aliceTask.reminders[0]!.id;

    // A second Alice task that is completed (for undo isolation) and a third that is deleted (for restore isolation)
    const compTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Alice completed task',
    });
    const compTask = (await compTaskRes.json()) as TaskDto;
    const compResult = (await (
      await apiRequest(alice, 'POST', `/tasks/${compTask.id}/complete`, { version: 1 })
    ).json()) as CompleteTaskResponse;

    const delTaskRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Alice deleted task',
    });
    const delTask = (await delTaskRes.json()) as TaskDto;
    const delResult = (await (
      await apiRequest(alice, 'DELETE', `/tasks/${delTask.id}`)
    ).json()) as DeleteTaskResponse;

    // Bob's own task (for testing moving Bob's task into Alice's list)
    const bobTask = (await (
      await apiRequest(bob, 'POST', '/tasks', { listId: bob.inboxId, title: 'Bob task' })
    ).json()) as TaskDto;

    // Bob's GET /lists never includes Alice's Inbox
    const bobLists = (await (await apiRequest(bob, 'GET', '/lists')).json()) as ListsResponse;
    expect(bobLists.lists.map((l) => l.id)).toEqual([bob.inboxId]);

    // Every single endpoint targeting Alice's resources returns 404 to Bob:
    const crossUserCases: Array<[string, string, unknown?]> = [
      ['GET', `/lists/${alice.inboxId}/tasks`],
      ['POST', '/tasks', { listId: alice.inboxId, title: 'Injected' }],
      ['POST', '/tasks', { id: aliceTask.id, listId: bob.inboxId, title: 'Foreign task ID' }],
      ['POST', '/tasks', { parentId: aliceTask.id, title: 'Injected subtask' }],
      ['GET', `/tasks/${aliceTask.id}`],
      ['PATCH', `/tasks/${aliceTask.id}`, { version: aliceTask.version, title: 'Hijack' }],
      ['PATCH', `/tasks/${bobTask.id}`, { version: bobTask.version, listId: alice.inboxId }],
      ['DELETE', `/tasks/${aliceTask.id}`],
      ['POST', `/tasks/${aliceTask.id}/complete`, { version: aliceTask.version }],
      ['POST', `/tasks/${aliceTask.id}/skip`, { version: aliceTask.version }],
      ['POST', `/tasks/${compTask.id}/undo`, { completionId: compResult.completion.id }],
      ['POST', `/tasks/${delTask.id}/restore`, { version: delResult.version }],
      ['POST', `/tasks/${aliceTask.id}/checklist`, { text: 'Injected item' }],
      [
        'PATCH',
        `/tasks/${aliceTask.id}/checklist/${aliceItemId}`,
        { version: 1, text: 'Hijacked item' },
      ],
      ['DELETE', `/tasks/${aliceTask.id}/checklist/${aliceItemId}`],
      ['POST', `/tasks/${aliceTask.id}/checklist/reorder`, { itemIds: [aliceItemId] }],
      ['POST', `/tasks/${aliceTask.id}/reminders`, { kind: 'offset', offsetMinutes: 5 }],
      [
        'PATCH',
        `/tasks/${aliceTask.id}/reminders/${aliceReminderId}`,
        { version: 1, kind: 'offset', offsetMinutes: 5 },
      ],
      ['DELETE', `/tasks/${aliceTask.id}/reminders/${aliceReminderId}`],
    ];

    for (const [method, path, body] of crossUserCases) {
      const res = await apiRequest(bob, method, path, body);
      expect(res.status, `${method} ${path} should return 404 to Bob`).toBe(404);
      expect(await res.json()).toEqual({ error: 'not_found' });
    }

    // Verify the foreign-ID POST did not create anything in Bob's Inbox.
    const bobInboxTasks = (await (
      await apiRequest(bob, 'GET', `/lists/${bob.inboxId}/tasks`)
    ).json()) as TasksResponse;
    expect(bobInboxTasks.tasks.map((t) => t.id)).toEqual([bobTask.id]);
  });

  it('concurrency: two parallel completes of the same occurrence produce exactly one completion', async () => {
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Concurrent weekly task',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 30 },
      ],
    });
    const task = (await createRes.json()) as TaskDto;

    const [r1, r2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, { version: 1 }),
      apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, { version: 1 }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const completions = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM task_completions WHERE task_id = ${task.id}
    `;
    expect(completions[0]?.count).toBe(1);

    const pendingJobs = (await queryReminderJobs(task.id)).filter((j) => j.status === 'pending');
    expect(pendingJobs).toHaveLength(2);
    expect(pendingJobs.every((j) => j.occurrence_date === '2026-06-08')).toBe(true);
  });

  it('concurrency: parallel reminder additions respect the 5-reminder limit via SELECT FOR UPDATE', async () => {
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Concurrent reminder cap',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 5 },
        { kind: 'offset', offsetMinutes: 10 },
        { kind: 'offset', offsetMinutes: 15 },
      ],
    });
    const task = (await createRes.json()) as TaskDto;

    const [r1, r2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
        kind: 'offset',
        offsetMinutes: 30,
      }),
      apiRequest(alice, 'POST', `/tasks/${task.id}/reminders`, {
        kind: 'offset',
        offsetMinutes: 60,
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 400]);

    const remRows = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM reminders WHERE task_id = ${task.id} AND deleted_at IS NULL
    `;
    expect(remRows[0]?.count).toBe(5);
  });

  it('enforces Origin CSRF check on mutating task routes and 401 on unauthenticated access', async () => {
    const unauth = await apiRequest(null, 'GET', '/lists');
    expect(unauth.status).toBe(401);

    const noOrigin = await apiRequest(
      alice,
      'POST',
      '/tasks',
      { listId: alice.inboxId, title: 'No origin' },
      { origin: 'https://evil.example' },
    );
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: 'invalid_origin' });
  });

  it('requires UUIDv7 for client-supplied create IDs while keeping path lookups accepting any UUID', async () => {
    const uuidV4 = '550e8400-e29b-41d4-a716-446655440000';

    const taskV4 = await apiRequest(alice, 'POST', '/tasks', {
      id: uuidV4,
      listId: alice.inboxId,
      title: 'v4 task',
    });
    expect(taskV4.status).toBe(400);
    expect(await taskV4.json()).toEqual({ error: 'invalid_uuid' });

    const inlineChecklistV4 = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'inline v4',
      checklist: [{ id: uuidV4, text: 'item' }],
    });
    expect(inlineChecklistV4.status).toBe(400);
    expect(await inlineChecklistV4.json()).toEqual({ error: 'invalid_uuid' });

    const created = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Valid host task',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '09:00',
      })
    ).json()) as TaskDto;

    const checklistV4 = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, {
      id: uuidV4,
      text: 'bad id',
    });
    expect(checklistV4.status).toBe(400);
    expect(await checklistV4.json()).toEqual({ error: 'invalid_uuid' });

    const reminderV4 = await apiRequest(alice, 'POST', `/tasks/${created.id}/reminders`, {
      id: uuidV4,
      kind: 'offset',
      offsetMinutes: 10,
    });
    expect(reminderV4.status).toBe(400);
    expect(await reminderV4.json()).toEqual({ error: 'invalid_uuid' });

    // Path parameters / lookups still accept UUIDv4 (returns 404, not 400).
    const lookupV4 = await apiRequest(alice, 'GET', `/tasks/${uuidV4}`);
    expect(lookupV4.status).toBe(404);
    expect(await lookupV4.json()).toEqual({ error: 'not_found' });
  });

  it('handles client-ID retries, visible conflicts, cross-user collisions, and duplicate inline IDs on nested resources', async () => {
    const aliceTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Alice nested host',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '10:00',
      })
    ).json()) as TaskDto;

    const aliceOtherTask = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Alice other task',
        dateKind: 'datetime',
        dueDate: '2026-06-16',
        dueTime: '10:00',
      })
    ).json()) as TaskDto;

    const bobTask = (await (
      await apiRequest(bob, 'POST', '/tasks', {
        listId: bob.inboxId,
        title: 'Bob nested host',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '10:00',
      })
    ).json()) as TaskDto;

    // 1. Checklist item: idempotent retry -> 201 then 200; visible conflict -> 409; cross-user -> 404.
    const itemId = uuidv7();
    const cFirst = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/checklist`, {
      id: itemId,
      text: 'Pack passport',
    });
    expect(cFirst.status).toBe(201);
    const cFirstBody = (await cFirst.json()) as { item: { id: string }; taskVersion: number };
    expect(cFirstBody.item.id).toBe(itemId);
    expect(cFirstBody.taskVersion).toBe(2);

    const cRetry = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/checklist`, {
      id: itemId,
      text: 'Pack passport',
    });
    expect(cRetry.status).toBe(200);
    expect(await cRetry.json()).toEqual(cFirstBody);

    const cMismatch = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/checklist`, {
      id: itemId,
      text: 'Different text',
    });
    expect(cMismatch.status).toBe(409);
    expect(await cMismatch.json()).toEqual({ error: 'id_conflict' });

    const cOtherTask = await apiRequest(alice, 'POST', `/tasks/${aliceOtherTask.id}/checklist`, {
      id: itemId,
      text: 'Pack passport',
    });
    expect(cOtherTask.status).toBe(409);
    expect(await cOtherTask.json()).toEqual({ error: 'id_conflict' });

    const cForeign = await apiRequest(bob, 'POST', `/tasks/${bobTask.id}/checklist`, {
      id: itemId,
      text: 'Pack passport',
    });
    expect(cForeign.status).toBe(404);
    expect(await cForeign.json()).toEqual({ error: 'not_found' });

    // 2. Reminder: idempotent retry (even at 5-reminder cap) -> 201 then 200; visible conflict -> 409; cross-user -> 404.
    for (const offset of [0, 5, 10, 15]) {
      const r = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/reminders`, {
        kind: 'offset',
        offsetMinutes: offset,
      });
      expect(r.status).toBe(201);
    }
    const remId = uuidv7();
    const rFirst = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/reminders`, {
      id: remId,
      kind: 'offset',
      offsetMinutes: 30,
    });
    expect(rFirst.status).toBe(201);
    const rFirstBody = (await rFirst.json()) as { reminder: { id: string }; taskVersion: number };
    expect(rFirstBody.reminder.id).toBe(remId);

    const rRetry = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/reminders`, {
      id: remId,
      kind: 'offset',
      offsetMinutes: 30,
    });
    expect(rRetry.status).toBe(200);
    expect(await rRetry.json()).toEqual(rFirstBody);

    const rMismatch = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/reminders`, {
      id: remId,
      kind: 'offset',
      offsetMinutes: 45,
    });
    expect(rMismatch.status).toBe(409);
    expect(await rMismatch.json()).toEqual({ error: 'id_conflict' });

    const rOtherTask = await apiRequest(alice, 'POST', `/tasks/${aliceOtherTask.id}/reminders`, {
      id: remId,
      kind: 'offset',
      offsetMinutes: 30,
    });
    expect(rOtherTask.status).toBe(409);
    expect(await rOtherTask.json()).toEqual({ error: 'id_conflict' });

    const rForeign = await apiRequest(bob, 'POST', `/tasks/${bobTask.id}/reminders`, {
      id: remId,
      kind: 'offset',
      offsetMinutes: 30,
    });
    expect(rForeign.status).toBe(404);
    expect(await rForeign.json()).toEqual({ error: 'not_found' });

    // 3. Inline checklist[] and reminders[] collisions on POST /tasks (visible -> 409, foreign -> 404).
    const inlineVisibleChecklist = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Colliding inline checklist',
      checklist: [{ id: itemId, text: 'dupe' }],
    });
    expect(inlineVisibleChecklist.status).toBe(409);
    expect(await inlineVisibleChecklist.json()).toEqual({ error: 'id_conflict' });

    const inlineForeignChecklist = await apiRequest(bob, 'POST', '/tasks', {
      listId: bob.inboxId,
      title: 'Foreign inline checklist',
      checklist: [{ id: itemId, text: 'dupe' }],
    });
    expect(inlineForeignChecklist.status).toBe(404);
    expect(await inlineForeignChecklist.json()).toEqual({ error: 'not_found' });

    const inlineVisibleReminder = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Colliding inline reminder',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '11:00',
      reminders: [{ id: remId, kind: 'offset', offsetMinutes: 10 }],
    });
    expect(inlineVisibleReminder.status).toBe(409);
    expect(await inlineVisibleReminder.json()).toEqual({ error: 'id_conflict' });

    const inlineForeignReminder = await apiRequest(bob, 'POST', '/tasks', {
      listId: bob.inboxId,
      title: 'Foreign inline reminder',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '11:00',
      reminders: [{ id: remId, kind: 'offset', offsetMinutes: 10 }],
    });
    expect(inlineForeignReminder.status).toBe(404);
    expect(await inlineForeignReminder.json()).toEqual({ error: 'not_found' });

    // 4. Duplicate IDs inside one create payload -> 400 with stable code.
    const dupId = uuidv7();
    const dupInlineChecklist = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Dup checklist in payload',
      checklist: [
        { id: dupId, text: 'one' },
        { id: dupId, text: 'two' },
      ],
    });
    expect(dupInlineChecklist.status).toBe(400);
    expect(await dupInlineChecklist.json()).toEqual({ error: 'duplicate_checklist_item_ids' });

    const dupInlineReminders = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Dup reminders in payload',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '11:00',
      reminders: [
        { id: dupId, kind: 'offset', offsetMinutes: 0 },
        { id: dupId, kind: 'offset', offsetMinutes: 15 },
      ],
    });
    expect(dupInlineReminders.status).toBe(400);
    expect(await dupInlineReminders.json()).toEqual({ error: 'duplicate_reminder_ids' });

    // 5. Mixed-case duplicate inline UUIDs return 400 (not 404), and case-only create retries return 200.
    const mixedChecklistId = '01950000-0000-7abc-8def-0000000000a1';
    const mixedDupChecklist = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Mixed-case dup checklist',
      checklist: [
        { id: mixedChecklistId, text: 'lower' },
        { id: mixedChecklistId.toUpperCase(), text: 'upper' },
      ],
    });
    expect(mixedDupChecklist.status).toBe(400);
    expect(await mixedDupChecklist.json()).toEqual({ error: 'duplicate_checklist_item_ids' });

    const mixedReminderId = '01950000-0000-7abc-8def-0000000000b2';
    const mixedDupReminders = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Mixed-case dup reminders',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '11:00',
      reminders: [
        { id: mixedReminderId, kind: 'offset', offsetMinutes: 0 },
        { id: mixedReminderId.toUpperCase(), kind: 'offset', offsetMinutes: 15 },
      ],
    });
    expect(mixedDupReminders.status).toBe(400);
    expect(await mixedDupReminders.json()).toEqual({ error: 'duplicate_reminder_ids' });

    const caseTaskId = '01950000-0000-7abc-8def-0000000000c3';
    const caseChecklistId = '01950000-0000-7abc-8def-0000000000d4';
    const caseReminderId = '01950000-0000-7abc-8def-0000000000e5';
    const caseCreate = await apiRequest(alice, 'POST', '/tasks', {
      id: caseTaskId,
      listId: alice.inboxId,
      title: 'Case-normalized retry',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '12:00',
      checklist: [{ id: caseChecklistId, text: 'item' }],
      reminders: [{ id: caseReminderId, kind: 'offset', offsetMinutes: 10 }],
    });
    expect(caseCreate.status).toBe(201);
    const caseCreateBody = (await caseCreate.json()) as TaskDto;

    const caseRetry = await apiRequest(alice, 'POST', '/tasks', {
      id: caseTaskId.toUpperCase(),
      listId: alice.inboxId.toUpperCase(),
      title: 'Case-normalized retry',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '12:00',
      checklist: [{ id: caseChecklistId.toUpperCase(), text: 'item' }],
      reminders: [{ id: caseReminderId.toUpperCase(), kind: 'offset', offsetMinutes: 10 }],
    });
    expect(caseRetry.status).toBe(200);
    expect(await caseRetry.json()).toEqual(caseCreateBody);

    // Confirm Bob's Inbox still only has his original task (none of the colliding POSTs created anything).
    const bobTasks = (await (
      await apiRequest(bob, 'GET', `/lists/${bob.inboxId}/tasks`)
    ).json()) as TasksResponse;
    expect(bobTasks.tasks.map((t) => t.id)).toEqual([bobTask.id]);
    expect(bobTasks.tasks[0]?.checklist).toHaveLength(0);
    expect(bobTasks.tasks[0]?.reminders).toHaveLength(0);
  });

  it('allows completing an undated subtask across multiple occurrences of a recurring parent while keeping undo working', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const parentRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Daily standup',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });
    expect(parentRes.status).toBe(201);
    let parent = (await parentRes.json()) as TaskDto;

    const childRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Review board (undated)',
    });
    expect(childRes.status).toBe(201);
    let child = (await childRes.json()) as TaskDto;
    expect(child.dateKind).toBe('none');

    // Occurrence 1 (2026-06-01): complete child -> advance parent.
    const c1Res = await apiRequest(alice, 'POST', `/tasks/${child.id}/complete`, {
      version: child.version,
    });
    expect(c1Res.status).toBe(200);
    const c1 = (await c1Res.json()) as CompleteTaskResponse;
    expect(c1.completion.occurrenceDate).toBe('2026-06-01');
    expect(c1.completion.occurrenceTime).toBe('09:00:00');
    expect(c1.task.status).toBe('completed');

    const p1Res = await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
      version: parent.version,
    });
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as CompleteTaskResponse;
    parent = p1.task;
    expect(parent.dueDate).toBe('2026-06-02');
    expect(parent.subtasks[0]?.status).toBe('open');
    child = (await (await apiRequest(alice, 'GET', `/tasks/${child.id}`)).json()) as TaskDto;

    // Occurrence 2 (2026-06-02): complete child again -> undo -> complete again -> advance parent.
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    const c2Res = await apiRequest(alice, 'POST', `/tasks/${child.id}/complete`, {
      version: child.version,
    });
    expect(c2Res.status).toBe(200);
    const c2 = (await c2Res.json()) as CompleteTaskResponse;
    expect(c2.completion.occurrenceDate).toBe('2026-06-02');
    expect(c2.task.status).toBe('completed');

    currentInstant = Temporal.Instant.from('2026-06-02T08:00:10Z');
    const u2Res = await apiRequest(alice, 'POST', `/tasks/${child.id}/undo`, {
      completionId: c2.completion.id,
    });
    expect(u2Res.status).toBe(200);
    const u2 = (await u2Res.json()) as UndoTaskResponse;
    expect(u2.task.status).toBe('open');
    expect(u2.task.dueDate).toBeNull();

    const c2RetryRes = await apiRequest(alice, 'POST', `/tasks/${child.id}/complete`, {
      version: u2.task.version,
    });
    expect(c2RetryRes.status).toBe(200);

    const p2Res = await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
      version: parent.version,
    });
    expect(p2Res.status).toBe(200);
    parent = ((await p2Res.json()) as CompleteTaskResponse).task;
    expect(parent.dueDate).toBe('2026-06-03');
    child = (await (await apiRequest(alice, 'GET', `/tasks/${child.id}`)).json()) as TaskDto;

    // Occurrence 3 (2026-06-03): complete child a third time.
    currentInstant = Temporal.Instant.from('2026-06-03T08:00:00Z');
    const c3Res = await apiRequest(alice, 'POST', `/tasks/${child.id}/complete`, {
      version: child.version,
    });
    expect(c3Res.status).toBe(200);
    const c3 = (await c3Res.json()) as CompleteTaskResponse;
    expect(c3.completion.occurrenceDate).toBe('2026-06-03');

    // History is append-only: 4 rows (completed 06-01, completed 06-02, reverted 06-02, completed 06-02, completed 06-03 -> 5 rows).
    const history = await sql<{ kind: string; occurrence_date: string | null }[]>`
      SELECT kind, occurrence_date::text FROM task_completions
      WHERE task_id = ${child.id}
      ORDER BY completed_at ASC, id ASC
    `;
    expect(history).toEqual([
      { kind: 'completed', occurrence_date: '2026-06-01' },
      { kind: 'completed', occurrence_date: '2026-06-02' },
      { kind: 'reverted', occurrence_date: '2026-06-02' },
      { kind: 'completed', occurrence_date: '2026-06-02' },
      { kind: 'completed', occurrence_date: '2026-06-03' },
    ]);
  });

  it('PATCH with unchanged canonical rrule and repeatFrom preserves seriesStart/occurrenceCount, while changing repeatFrom restarts the series', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: '3-day series',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
    });
    expect(createRes.status).toBe(201);
    let task = (await createRes.json()) as TaskDto;

    // Complete occurrence 1 -> occurrenceCount = 1, seriesStart = 2026-06-01, dueDate = 2026-06-02.
    const c1Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
      version: task.version,
    });
    expect(c1Res.status).toBe(200);
    task = ((await c1Res.json()) as CompleteTaskResponse).task;
    expect(task.occurrenceCount).toBe(1);
    expect(task.seriesStart).toBe('2026-06-01');
    expect(task.dueDate).toBe('2026-06-02');

    // PATCH title + same canonical rrule (even lowercase) + same repeatFrom -> series untouched!
    const patchSame = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, {
      version: task.version,
      title: '3-day series renamed',
      rrule: 'freq=daily;count=3',
      repeatFrom: 'due',
    });
    expect(patchSame.status).toBe(200);
    task = (await patchSame.json()) as TaskDto;
    expect(task.title).toBe('3-day series renamed');
    expect(task.occurrenceCount).toBe(1);
    expect(task.seriesStart).toBe('2026-06-01');
    expect(task.dueDate).toBe('2026-06-02');

    // Complete occurrence 2 and occurrence 3 -> series ends after total 3 occurrences.
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    const c2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, { version: task.version })
    ).json()) as CompleteTaskResponse;
    expect(c2.seriesEnded).toBe(false);
    expect(c2.task.occurrenceCount).toBe(2);

    currentInstant = Temporal.Instant.from('2026-06-03T08:00:00Z');
    const c3 = (await (
      await apiRequest(alice, 'POST', `/tasks/${c2.task.id}/complete`, { version: c2.task.version })
    ).json()) as CompleteTaskResponse;
    expect(c3.seriesEnded).toBe(true);
    expect(c3.endReason).toBe('count');
    expect(c3.task.occurrenceCount).toBe(3);

    // Changing repeatFrom counts as an edit and restarts the series.
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const t2Res = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Switch repeatFrom',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
    });
    const t2 = (await t2Res.json()) as TaskDto;
    const t2Comp = (await (
      await apiRequest(alice, 'POST', `/tasks/${t2.id}/complete`, { version: t2.version })
    ).json()) as CompleteTaskResponse;
    expect(t2Comp.task.occurrenceCount).toBe(1);
    expect(t2Comp.task.seriesStart).toBe('2026-06-01');
    expect(t2Comp.task.dueDate).toBe('2026-06-02');

    const patchRepeatFrom = await apiRequest(alice, 'PATCH', `/tasks/${t2.id}`, {
      version: t2Comp.task.version,
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'completion',
    });
    expect(patchRepeatFrom.status).toBe(200);
    const restarted = (await patchRepeatFrom.json()) as TaskDto;
    expect(restarted.repeatFrom).toBe('completion');
    expect(restarted.seriesStart).toBe('2026-06-02');
    expect(restarted.occurrenceCount).toBe(0);
  });

  it('PATCH moving due date before seriesStart without recurrence change re-anchors seriesStart while preserving occurrenceCount', async () => {
    for (const resendRecurrence of [false, true]) {
      currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
      const createRes = await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: resendRecurrence ? 'Backdate with unchanged rule' : 'Backdate omitting rule',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY;COUNT=3',
        repeatFrom: 'due',
      });
      expect(createRes.status).toBe(201);
      let task = (await createRes.json()) as TaskDto;

      // Complete occurrence 1 -> occurrenceCount = 1, seriesStart = 2026-06-01, dueDate = 2026-06-02.
      const c1Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
        version: task.version,
      });
      expect(c1Res.status).toBe(200);
      task = ((await c1Res.json()) as CompleteTaskResponse).task;
      expect(task.occurrenceCount).toBe(1);
      expect(task.seriesStart).toBe('2026-06-01');
      expect(task.dueDate).toBe('2026-06-02');

      // PATCH dueDate before seriesStart (2026-05-30), either omitting or re-sending unchanged recurrence.
      const patchBody: Record<string, unknown> = {
        version: task.version,
        dueDate: '2026-05-30',
      };
      if (resendRecurrence) {
        patchBody.rrule = 'freq=daily;count=3';
        patchBody.repeatFrom = 'due';
      }
      const patchRes = await apiRequest(alice, 'PATCH', `/tasks/${task.id}`, patchBody);
      expect(patchRes.status).toBe(200);
      task = (await patchRes.json()) as TaskDto;
      expect(task.dueDate).toBe('2026-05-30');
      expect(task.seriesStart).toBe('2026-05-30');
      expect(task.occurrenceCount).toBe(1);

      // Exactly 2 more completions end the series (total 3 consumed occurrences).
      currentInstant = Temporal.Instant.from('2026-05-30T08:00:00Z');
      const c2Res = await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, {
        version: task.version,
      });
      expect(c2Res.status).toBe(200);
      const c2 = (await c2Res.json()) as CompleteTaskResponse;
      expect(c2.seriesEnded).toBe(false);
      expect(c2.task.occurrenceCount).toBe(2);
      expect(c2.task.dueDate).toBe('2026-05-31');

      currentInstant = Temporal.Instant.from('2026-05-31T08:00:00Z');
      const c3Res = await apiRequest(alice, 'POST', `/tasks/${c2.task.id}/complete`, {
        version: c2.task.version,
      });
      expect(c3Res.status).toBe(200);
      const c3 = (await c3Res.json()) as CompleteTaskResponse;
      expect(c3.seriesEnded).toBe(true);
      expect(c3.endReason).toBe('count');
      expect(c3.task.occurrenceCount).toBe(3);
      expect(c3.task.status).toBe('completed');
    }
  });

  it('hydrateTasks enforces list_members on every child query (returns no children for non-members even with a pre-move task row)', async () => {
    // Create a shared list (Alice owner, Bob viewer) with a task, then move the task to Alice's private Inbox.
    const sharedListId = await createExtraList(alice.id, 'Shared', 'a1');
    await db
      .insert(listMembers)
      .values({ listId: sharedListId, userId: bob.id, role: 'viewer', createdAt: nowDate() });

    const created = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: sharedListId,
        title: 'Task about to move',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '10:00',
        checklist: [{ text: 'Shared item' }],
        reminders: [{ kind: 'offset', offsetMinutes: 15 }],
      })
    ).json()) as TaskDto;

    await apiRequest(alice, 'POST', '/tasks', {
      parentId: created.id,
      title: 'Shared subtask',
    });

    // Capture the raw DB row BEFORE moving out of the shared list (simulating a stale parent read).
    const [preMoveRow] = await db.select().from(tasks).where(eq(tasks.id, created.id)).limit(1);
    expect(preMoveRow).toBeDefined();

    // Move task into Alice's private Inbox and add private child data there.
    const moveRes = await apiRequest(alice, 'PATCH', `/tasks/${created.id}`, {
      version: created.version,
      listId: alice.inboxId,
    });
    expect(moveRes.status).toBe(200);
    await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, { text: 'Private item' });

    // Invoking hydrateTasks directly as Bob with the pre-move row returns NO subtasks, checklist, reminders, or tags.
    const [forBob] = await hydrateTasks(db, bob.id, [preMoveRow!]);
    expect(forBob?.subtasks).toEqual([]);
    expect(forBob?.checklist).toEqual([]);
    expect(forBob?.reminders).toEqual([]);
    expect(forBob?.tagIds).toEqual([]);

    // Invoking hydrateTasks as Alice returns all child rows.
    const [forAlice] = await hydrateTasks(db, alice.id, [preMoveRow!]);
    expect(forAlice?.subtasks).toHaveLength(1);
    expect(forAlice?.checklist).toHaveLength(2);
    expect(forAlice?.reminders).toHaveLength(1);
  });

  it('undo returns 409 cannot_undo with no changes when a subtask was created after completion', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Weekly parent',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=WEEKLY',
        repeatFrom: 'due',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
      })
    ).json()) as TaskDto;

    const comp = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, { version: parent.version })
    ).json()) as CompleteTaskResponse;
    expect(comp.task.dueDate).toBe('2026-06-08');

    // Add a new subtask after completion.
    const newSubRes = await apiRequest(alice, 'POST', '/tasks', {
      parentId: parent.id,
      title: 'Added after complete',
      dateKind: 'allday',
      dueDate: '2026-06-08',
    });
    expect(newSubRes.status).toBe(201);
    const newSub = (await newSubRes.json()) as TaskDto;

    // Undo must fail with 409 cannot_undo and leave parent, new subtask, completions, and jobs untouched.
    currentInstant = currentInstant.add({ seconds: 10 });
    const undoRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/undo`, {
      completionId: comp.completion.id,
    });
    expect(undoRes.status).toBe(409);
    expect(await undoRes.json()).toEqual({ error: 'cannot_undo' });

    const parentAfter = (await (
      await apiRequest(alice, 'GET', `/tasks/${parent.id}`)
    ).json()) as TaskDto;
    expect(parentAfter.dueDate).toBe('2026-06-08');
    expect(parentAfter.version).toBe(comp.task.version);
    expect(parentAfter.subtasks.map((s) => s.id)).toEqual([newSub.id]);

    const completions = await sql<{ kind: string }[]>`
      SELECT kind FROM task_completions WHERE task_id = ${parent.id}
    `;
    expect(completions).toEqual([{ kind: 'completed' }]);

    const pendingJobs = (await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending');
    expect(pendingJobs).toHaveLength(1);
    expect(pendingJobs[0]?.occurrence_date).toBe('2026-06-08');
  });

  it('non-schedule PATCH (title edit) bumps tasks.version without touching pending reminder_jobs', async () => {
    const created = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Original title',
        dateKind: 'datetime',
        dueDate: '2026-06-15',
        dueTime: '10:00',
        reminders: [{ kind: 'offset', offsetMinutes: 15 }],
      })
    ).json()) as TaskDto;
    expect(created.version).toBe(1);

    const jobsBefore = await queryReminderJobs(created.id);
    expect(jobsBefore).toHaveLength(1);
    expect(jobsBefore[0]?.status).toBe('pending');
    expect(jobsBefore[0]?.generation).toBe(1);

    const patchRes = await apiRequest(alice, 'PATCH', `/tasks/${created.id}`, {
      version: 1,
      title: 'Renamed title',
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as TaskDto;
    expect(patched.version).toBe(2);
    expect(patched.title).toBe('Renamed title');

    const jobsAfter = await queryReminderJobs(created.id);
    expect(jobsAfter).toHaveLength(1);
    expect(jobsAfter[0]?.id).toBe(jobsBefore[0]?.id);
    expect(jobsAfter[0]?.status).toBe('pending');
    expect(jobsAfter[0]?.generation).toBe(1);
    expect(jobsAfter[0]?.fire_at.toISOString()).toBe(jobsBefore[0]?.fire_at.toISOString());
  });

  it('rejects completeSubtasks on recurring parents (400) and leaves open subtasks and their jobs intact on series end', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Final-occurrence recurring parent',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY;COUNT=1',
        repeatFrom: 'due',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
      })
    ).json()) as TaskDto;

    const sub = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent.id,
        title: 'Open subtask with reminder',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        reminders: [{ kind: 'allday', daysBefore: 0, atTime: '10:00' }],
      })
    ).json()) as TaskDto;

    const subJobsBefore = (await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending');
    expect(subJobsBefore).toHaveLength(1);

    // Passing completeSubtasks: true or false on a recurring parent -> 400 complete_subtasks_not_allowed.
    for (const flag of [true, false]) {
      const badRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
        version: parent.version,
        completeSubtasks: flag,
      });
      expect(badRes.status).toBe(400);
      expect(await badRes.json()).toEqual({ error: 'complete_subtasks_not_allowed' });
    }

    // Completing the final occurrence completes the parent and leaves the open subtask and its pending job intact.
    const endRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
      version: parent.version,
    });
    expect(endRes.status).toBe(200);
    const ended = (await endRes.json()) as CompleteTaskResponse;
    expect(ended.seriesEnded).toBe(true);
    expect(ended.endReason).toBe('count');
    expect(ended.task.status).toBe('completed');
    expect(ended.task.subtasks[0]?.status).toBe('open');

    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      0,
    );
    const subJobsAfter = (await queryReminderJobs(sub.id)).filter((j) => j.status === 'pending');
    expect(subJobsAfter).toHaveLength(1);
    expect(subJobsAfter[0]?.id).toBe(subJobsBefore[0]?.id);
    expect(subJobsAfter[0]?.fire_at.toISOString()).toBe(subJobsBefore[0]?.fire_at.toISOString());

    // Undo restores the parent while keeping the untouched subtask job intact.
    currentInstant = currentInstant.add({ seconds: 10 });
    const undoRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/undo`, {
      completionId: ended.completion.id,
    });
    expect(undoRes.status).toBe(200);
    const undone = (await undoRes.json()) as UndoTaskResponse;
    expect(undone.task.status).toBe('open');
    expect((await queryReminderJobs(parent.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );
    const subJobsAfterUndo = (await queryReminderJobs(sub.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(subJobsAfterUndo).toHaveLength(1);
    expect(subJobsAfterUndo[0]?.id).toBe(subJobsBefore[0]?.id);
  });

  it('completion scopes the initial parentId metadata lookup by active list membership while keeping parent-before-child lock order', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const parent = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Alice recurring parent',
        dateKind: 'allday',
        dueDate: '2026-06-01',
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
      })
    ).json()) as TaskDto;

    const child = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        parentId: parent.id,
        title: 'Alice subtask',
      })
    ).json()) as TaskDto;

    const loggedQueries: string[] = [];
    const loggedDb = drizzle(sql, {
      schema,
      logger: {
        logQuery(query: string) {
          loggedQueries.push(query);
        },
      },
    });

    // Bob trying to complete Alice's subtask must get 404 and every SELECT on tasks must be membership-scoped.
    await expect(
      completeTask(
        loggedDb,
        bob.id,
        child.id,
        { version: child.version, completeSubtasks: undefined },
        currentInstant,
      ),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' } satisfies Partial<ApiError>);

    const bobTaskQueries = loggedQueries.filter((q) => /from\s+"tasks"/i.test(q));
    expect(bobTaskQueries.length).toBeGreaterThan(0);
    for (const q of bobTaskQueries) {
      expect(q).toMatch(/list_members/i);
      expect(q).toMatch(/l\.deleted_at\s+is\s+null/i);
    }

    // Alice completing her own subtask locks parent FOR SHARE before child FOR UPDATE.
    loggedQueries.length = 0;
    const completed = await completeTask(
      loggedDb,
      alice.id,
      child.id,
      { version: child.version, completeSubtasks: undefined },
      currentInstant,
    );
    expect(completed.task.status).toBe('completed');

    const aliceTaskSelects = loggedQueries.filter((q) => /select\b.*from\s+"tasks"/i.test(q));
    const firstForShareIdx = aliceTaskSelects.findIndex((q) => /for\s+share/i.test(q));
    const firstForUpdateIdx = aliceTaskSelects.findIndex((q) => /for\s+update/i.test(q));
    expect(firstForShareIdx).toBeGreaterThanOrEqual(0);
    expect(firstForUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(firstForShareIdx).toBeLessThan(firstForUpdateIdx);
  });

  it('enforces optional taskVersion precondition on nested checklist and reminder mutations (Issue #12)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-05T08:00:00Z');
    const created = (await (
      await apiRequest(alice, 'POST', '/tasks', {
        listId: alice.inboxId,
        title: 'Task with nested version preconditions',
        dateKind: 'datetime',
        dueDate: '2026-06-10',
        dueTime: '09:00',
      })
    ).json()) as TaskDto;
    expect(created.version).toBe(1);

    // 1. Checklist create: stale taskVersion -> 409 version_conflict (no side effects).
    const staleChecklistCreate = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, {
      text: 'Should fail',
      taskVersion: 99,
    });
    expect(staleChecklistCreate.status).toBe(409);
    expect(await staleChecklistCreate.json()).toEqual({
      error: 'version_conflict',
      currentVersion: 1,
    });

    // Matching taskVersion succeeds and bumps taskVersion to 2.
    const item1Id = uuidv7();
    const item1Create = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, {
      id: item1Id,
      text: 'Item 1',
      taskVersion: 1,
    });
    expect(item1Create.status).toBe(201);
    const item1Body = (await item1Create.json()) as { item: { id: string }; taskVersion: number };
    expect(item1Body.taskVersion).toBe(2);

    // Idempotent retry with original client id + original taskVersion=1 still returns 200.
    const item1Retry = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, {
      id: item1Id,
      text: 'Item 1',
      taskVersion: 1,
    });
    expect(item1Retry.status).toBe(200);
    expect(await item1Retry.json()).toEqual(item1Body);

    // Add item 2 with matching taskVersion=2 -> bumps to 3.
    const item2Res = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist`, {
      text: 'Item 2',
      taskVersion: 2,
    });
    expect(item2Res.status).toBe(201);
    const item2Body = (await item2Res.json()) as { item: { id: string }; taskVersion: number };
    expect(item2Body.taskVersion).toBe(3);

    // A concurrent sibling addition invalidates a patch even when the item version matches.
    const stalePatch = await apiRequest(
      alice,
      'PATCH',
      `/tasks/${created.id}/checklist/${item1Id}`,
      {
        version: 1,
        taskVersion: 2,
        text: 'Stale edit',
      },
    );
    expect(stalePatch.status).toBe(409);
    expect(await stalePatch.json()).toEqual({ error: 'version_conflict', currentVersion: 3 });

    // 2. Checklist reorder: stale taskVersion -> 409 version_conflict.
    const staleReorder = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist/reorder`, {
      itemIds: [item2Body.item.id, item1Body.item.id],
      taskVersion: 2,
    });
    expect(staleReorder.status).toBe(409);
    expect(await staleReorder.json()).toEqual({ error: 'version_conflict', currentVersion: 3 });

    // Matching taskVersion=3 succeeds -> bumps to 4.
    const okReorder = await apiRequest(alice, 'POST', `/tasks/${created.id}/checklist/reorder`, {
      itemIds: [item2Body.item.id, item1Body.item.id],
      taskVersion: 3,
    });
    expect(okReorder.status).toBe(200);
    const reorderBody = (await okReorder.json()) as {
      items: { id: string }[];
      taskVersion: number;
    };
    expect(reorderBody.taskVersion).toBe(4);
    expect(reorderBody.items.map((i) => i.id)).toEqual([item2Body.item.id, item1Body.item.id]);

    // 3. Checklist delete: stale taskVersion via query AND via JSON body -> 409 version_conflict.
    const staleDeleteQuery = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/checklist/${item1Body.item.id}?taskVersion=3`,
    );
    expect(staleDeleteQuery.status).toBe(409);
    expect(await staleDeleteQuery.json()).toEqual({ error: 'version_conflict', currentVersion: 4 });

    const staleDeleteBody = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/checklist/${item1Body.item.id}`,
      { taskVersion: 3 },
    );
    expect(staleDeleteBody.status).toBe(409);
    expect(await staleDeleteBody.json()).toEqual({ error: 'version_conflict', currentVersion: 4 });

    // Invalid taskVersion param on delete -> 400.
    const badDeleteBody = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/checklist/${item1Body.item.id}`,
      { unknown: 1 },
    );
    expect(badDeleteBody.status).toBe(400);
    expect(await badDeleteBody.json()).toEqual({ error: 'unknown_field' });

    // Matching taskVersion=4 via JSON body succeeds -> bumps to 5.
    const okDeleteItem1 = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/checklist/${item1Body.item.id}`,
      { taskVersion: 4 },
    );
    expect(okDeleteItem1.status).toBe(200);
    expect(((await okDeleteItem1.json()) as { taskVersion: number }).taskVersion).toBe(5);

    // Matching taskVersion=5 via query param succeeds -> bumps to 6.
    const okDeleteItem2 = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/checklist/${item2Body.item.id}?taskVersion=5`,
    );
    expect(okDeleteItem2.status).toBe(200);
    expect(((await okDeleteItem2.json()) as { taskVersion: number }).taskVersion).toBe(6);

    // 4. Reminder create: stale taskVersion -> 409 version_conflict.
    const staleReminderCreate = await apiRequest(alice, 'POST', `/tasks/${created.id}/reminders`, {
      kind: 'offset',
      offsetMinutes: 15,
      taskVersion: 5,
    });
    expect(staleReminderCreate.status).toBe(409);
    expect(await staleReminderCreate.json()).toEqual({
      error: 'version_conflict',
      currentVersion: 6,
    });

    // Matching taskVersion=6 succeeds -> bumps to 7.
    const rem1Id = uuidv7();
    const okReminderCreate = await apiRequest(alice, 'POST', `/tasks/${created.id}/reminders`, {
      id: rem1Id,
      kind: 'offset',
      offsetMinutes: 15,
      taskVersion: 6,
    });
    expect(okReminderCreate.status).toBe(201);
    const rem1Body = (await okReminderCreate.json()) as {
      reminder: { id: string };
      taskVersion: number;
    };
    expect(rem1Body.taskVersion).toBe(7);

    // Idempotent retry with original client id + original taskVersion=6 returns 200.
    const rem1Retry = await apiRequest(alice, 'POST', `/tasks/${created.id}/reminders`, {
      id: rem1Id,
      kind: 'offset',
      offsetMinutes: 15,
      taskVersion: 6,
    });
    expect(rem1Retry.status).toBe(200);
    expect(await rem1Retry.json()).toEqual(rem1Body);

    // 5. Reminder delete: stale taskVersion via query AND via JSON body -> 409 version_conflict.
    const staleRemDelQuery = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/reminders/${rem1Body.reminder.id}?taskVersion=6`,
    );
    expect(staleRemDelQuery.status).toBe(409);
    expect(await staleRemDelQuery.json()).toEqual({ error: 'version_conflict', currentVersion: 7 });

    const staleRemDelBody = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/reminders/${rem1Body.reminder.id}`,
      { taskVersion: 6 },
    );
    expect(staleRemDelBody.status).toBe(409);
    expect(await staleRemDelBody.json()).toEqual({ error: 'version_conflict', currentVersion: 7 });

    // Matching taskVersion=7 succeeds -> bumps to 8 and removes reminder & pending job.
    const okRemDel = await apiRequest(
      alice,
      'DELETE',
      `/tasks/${created.id}/reminders/${rem1Body.reminder.id}?taskVersion=7`,
    );
    expect(okRemDel.status).toBe(200);
    expect(((await okRemDel.json()) as { taskVersion: number }).taskVersion).toBe(8);

    // Confirm final task state is intact at version 8 with 0 checklist items and 0 reminders.
    const finalTask = (await (
      await apiRequest(alice, 'GET', `/tasks/${created.id}`)
    ).json()) as TaskDto;
    expect(finalTask.version).toBe(8);
    expect(finalTask.checklist).toHaveLength(0);
    expect(finalTask.reminders).toHaveLength(0);
  });

  it('supports time, location, and wifi trigger_type values in schema while scheduling only time triggers (SPEC §5.5)', async () => {
    // 1. API accepts only time reminders and rejects explicit non-time triggerType fields.
    const rejectedInline = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Rejected non-time inline trigger',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0, triggerType: 'location' }],
    });
    expect(rejectedInline.status).toBe(400);
    expect(await rejectedInline.json()).toEqual({ error: 'unknown_field' });

    const createRes = await apiRequest(alice, 'POST', '/tasks', {
      listId: alice.inboxId,
      title: 'Trigger types task',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 0 }],
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as TaskDto;
    expect(created.reminders).toHaveLength(1);
    const timeReminderId = created.reminders[0]!.id;
    expect(created.reminders[0]!.triggerType).toBe('time');

    const rejectedSubroute = await apiRequest(alice, 'POST', `/tasks/${created.id}/reminders`, {
      kind: 'offset',
      offsetMinutes: 10,
      triggerType: 'wifi',
    });
    expect(rejectedSubroute.status).toBe(400);
    expect(await rejectedSubroute.json()).toEqual({ error: 'unknown_field' });

    // 2. Schema check constraints allow 'time', 'location', and 'wifi', and reject other values.
    const locationReminderId = uuidv7();
    const wifiReminderId = uuidv7();
    await sql`
      INSERT INTO reminders (id, task_id, trigger_type, offset_minutes, days_before, at_time)
      VALUES
        (${locationReminderId}, ${created.id}, 'location', NULL, NULL, NULL),
        (${wifiReminderId}, ${created.id}, 'wifi', NULL, NULL, NULL)
    `;

    let invalidTriggerError: { code?: string; constraint_name?: string } | undefined;
    try {
      await sql`
        INSERT INTO reminders (id, task_id, trigger_type, offset_minutes, days_before, at_time)
        VALUES (${uuidv7()}, ${created.id}, 'bluetooth', NULL, NULL, NULL)
      `;
    } catch (err) {
      invalidTriggerError = err as { code?: string; constraint_name?: string };
    }
    expect(invalidTriggerError?.code).toBe('23514');
    expect(invalidTriggerError?.constraint_name).toBe('reminders_trigger_type_check');

    // 3. Reads return stored location/wifi rows cleanly, while task and zone rescheduling create
    // pending reminder_jobs strictly for trigger_type = 'time' reminders.
    const readRes = await apiRequest(alice, 'GET', `/tasks/${created.id}`);
    expect(readRes.status).toBe(200);
    const readTask = (await readRes.json()) as TaskDto;
    expect(readTask.reminders.map((r) => r.triggerType).sort()).toEqual([
      'location',
      'time',
      'wifi',
    ]);

    const patchRes = await apiRequest(alice, 'PATCH', `/tasks/${created.id}`, {
      version: created.version,
      dueDate: '2026-06-11',
    });
    expect(patchRes.status).toBe(200);

    const jobsAfterDateEdit = await queryReminderJobs(created.id);
    const pendingAfterDateEdit = jobsAfterDateEdit.filter((j) => j.status === 'pending');
    expect(pendingAfterDateEdit).toHaveLength(1);
    expect(pendingAfterDateEdit[0]!.reminder_id).toBe(timeReminderId);
    expect(pendingAfterDateEdit[0]!.occurrence_date).toBe('2026-06-11');
    expect(
      jobsAfterDateEdit.filter(
        (j) => j.reminder_id === locationReminderId || j.reminder_id === wifiReminderId,
      ),
    ).toHaveLength(0);

    // Changing profile time zone recalculates floating time reminders only (0 jobs for location/wifi).
    const me = (await (await apiRequest(alice, 'GET', '/me')).json()) as Me;
    const zonePatch = await apiRequest(alice, 'PATCH', '/me', {
      version: me.version,
      timeZone: 'America/New_York',
    });
    expect(zonePatch.status).toBe(200);

    const jobsAfterZoneEdit = await queryReminderJobs(created.id);
    const pendingAfterZoneEdit = jobsAfterZoneEdit.filter((j) => j.status === 'pending');
    expect(pendingAfterZoneEdit).toHaveLength(1);
    expect(pendingAfterZoneEdit[0]!.reminder_id).toBe(timeReminderId);
    expect(pendingAfterZoneEdit[0]!.fire_at.toISOString()).toBe('2026-06-11T13:00:00.000Z');
    expect(
      jobsAfterZoneEdit.filter(
        (j) => j.reminder_id === locationReminderId || j.reminder_id === wifiReminderId,
      ),
    ).toHaveLength(0);
  });
});
