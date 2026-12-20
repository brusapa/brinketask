import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  completedViewResponseSchema,
  MAX_REMINDERS_PER_TASK,
  MAX_TAGS_PER_TASK,
  taskResponseSchema,
  tasksResponseSchema,
  todayViewResponseSchema,
  type CompleteTaskResponse,
  type ListDto,
  type TagDto,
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
import { instantToDbTimestamp } from './clock.js';
import { deleteTask, duplicateTask, updateTask } from './service.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

interface TestUser {
  readonly id: string;
  readonly cookie: string;
  readonly inboxId: string;
}

interface ReminderJobRow {
  readonly id: string;
  readonly reminder_id: string;
  readonly task_id: string;
  readonly occurrence_date: string;
  readonly occurrence_time: string | null;
  readonly fire_at: Date;
  readonly status: string;
  readonly generation: number;
}

describe.skipIf(!databaseUrl)('reopen & duplicate task endpoints (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 8 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 4 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-reopen-dup-'));

  // Fixed clock: 2026-06-10 10:00:00Z = 12:00:00+02:00 (Europe/Madrid)
  let currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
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
      ip: '192.0.2.40',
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

  async function createTaskApi(user: TestUser, body: Record<string, unknown>): Promise<TaskDto> {
    const res = await apiRequest(user, 'POST', '/tasks', body);
    expect(res.status).toBe(201);
    return taskResponseSchema.parse(await res.json());
  }

  async function createListApi(user: TestUser, name: string): Promise<ListDto> {
    const res = await apiRequest(user, 'POST', '/lists', { name });
    expect(res.status).toBe(201);
    return (await res.json()) as ListDto;
  }

  async function createTagApi(user: TestUser, name: string): Promise<TagDto> {
    const res = await apiRequest(user, 'POST', '/tags', { name });
    expect(res.status).toBe(201);
    return (await res.json()) as TagDto;
  }

  async function queryReminderJobs(taskId: string): Promise<ReminderJobRow[]> {
    return sql<ReminderJobRow[]>`
      SELECT id, reminder_id, task_id, occurrence_date::text, occurrence_time::text,
             fire_at, status, generation
      FROM reminder_jobs
      WHERE task_id = ${taskId}
      ORDER BY fire_at ASC, id ASC
    `;
  }

  async function queryCompletions(taskId: string) {
    return sql<
      {
        id: string;
        kind: string;
        reverts_id: string | null;
        occurrence_date: string | null;
        occurrence_time: string | null;
        completed_at: Date;
        completed_by: string;
        snapshot: Record<string, unknown>;
      }[]
    >`
      SELECT id, kind, reverts_id, occurrence_date::text, occurrence_time::text,
             completed_at, completed_by, snapshot
      FROM task_completions
      WHERE task_id = ${taskId}
      ORDER BY completed_at ASC, id ASC
    `;
  }

  async function countCompletions(taskId: string): Promise<number> {
    const [row] = await sql<{ count: number }[]>`
      SELECT count(*)::int AS count FROM task_completions WHERE task_id = ${taskId}
    `;
    return row?.count ?? 0;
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
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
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
        clientIp: () => '192.0.2.40',
        now: nowDate,
      },
      nowInstant,
    });
    alice = await seedUser('alice-rd', 'Europe/Madrid');
    bob = await seedUser('bob-rd', 'Europe/Madrid');
  });

  // --- POST /api/v1/tasks/:id/reopen ------------------------------------------------------------

  it('reopens a completed non-recurring task, regenerates ONLY strictly future reminder jobs, appends a durable reopened row to task_completions, drops it from Completed view, and allows re-completing', async () => {
    // Task due 2026-06-10 15:00 Europe/Madrid (= 13:00Z) with 4 reminders:
    // - 300 min before -> 10:00 Madrid (08:00Z) — > 1 h in the past at reopen (10:00Z)
    // - 135 min before -> 12:45? No: 15:00 - 195m = 11:45 Madrid (09:45Z) — 15 min in the past (< 1 h!)
    // - 180 min before -> 12:00 Madrid (10:00Z) — exact `now` boundary (not strictly future)
    // - 60 min before  -> 14:00 Madrid (12:00Z) — future
    // - 0 min before   -> 15:00 Madrid (13:00Z) — future
    currentInstant = Temporal.Instant.from('2026-06-10T07:00:00Z');
    const created = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Quarterly report',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '15:00',
      reminders: [
        { kind: 'offset', offsetMinutes: 300 }, // 08:00Z
        { kind: 'offset', offsetMinutes: 195 }, // 09:45Z
        { kind: 'offset', offsetMinutes: 180 }, // 10:00Z
        { kind: 'offset', offsetMinutes: 60 }, // 12:00Z
        { kind: 'offset', offsetMinutes: 0 }, // 13:00Z
      ],
    });
    expect(created.reminders).toHaveLength(5);

    const initialPending = (await queryReminderJobs(created.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(initialPending).toHaveLength(5);

    // Complete at 09:00Z -> all 5 pending jobs cancelled, 1 completion row recorded.
    currentInstant = Temporal.Instant.from('2026-06-10T09:00:00Z');
    const compRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/complete`, {
      version: created.version,
    });
    expect(compRes.status).toBe(200);
    const compBody = (await compRes.json()) as CompleteTaskResponse;
    expect(compBody.task.status).toBe('completed');
    expect(compBody.task.completedAt).toBe('2026-06-10T09:00:00Z');
    expect(compBody.task.completedBy).toBe(alice.id);
    expect(compBody.task.version).toBe(2);
    expect(await countCompletions(created.id)).toBe(1);

    const completedBeforeReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedBeforeReopen.items.map((i) => i.taskId)).toEqual([created.id]);

    // Reopen at 10:00Z -> ONLY the 12:00Z and 13:00Z reminders get pending jobs!
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const reopenRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/reopen`, {
      version: compBody.task.version,
    });
    expect(reopenRes.status).toBe(200);
    const reopened = taskResponseSchema.parse(await reopenRes.json());
    expect(reopened.status).toBe('open');
    expect(reopened.completedAt).toBeNull();
    expect(reopened.completedBy).toBeNull();
    expect(reopened.version).toBe(3);
    expect(reopened.updatedAt).toBe('2026-06-10T10:00:00Z');
    expect(reopened.reminders).toHaveLength(5);

    // History is strictly append-only: reopen appends a durable `kind = 'reopened'` reversal row
    // referencing the superseded completion with copied occurrence fields and minimal snapshot.
    const completionsAfterReopen = await queryCompletions(created.id);
    expect(completionsAfterReopen).toHaveLength(2);
    expect(completionsAfterReopen[0]?.id).toBe(compBody.completion.id);
    expect(completionsAfterReopen[0]?.kind).toBe('completed');
    const reopenRow = completionsAfterReopen[1]!;
    expect(reopenRow.kind).toBe('reopened');
    expect(reopenRow.reverts_id).toBe(compBody.completion.id);
    expect(reopenRow.occurrence_date).toBe('2026-06-10');
    expect(reopenRow.occurrence_time).toBe('15:00:00');
    expect(reopenRow.completed_at.toISOString()).toBe('2026-06-10T10:00:00.000Z');
    expect(reopenRow.completed_by).toBe(alice.id);
    expect(reopenRow.snapshot).toEqual({ taskVersion: compBody.task.version });

    // Only the 2 strictly future reminders (12:00Z and 13:00Z) have pending jobs, with generation = 3.
    const jobsAfterReopen = await queryReminderJobs(created.id);
    const pendingAfterReopen = jobsAfterReopen.filter((j) => j.status === 'pending');
    expect(pendingAfterReopen).toHaveLength(2);
    expect(pendingAfterReopen.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-10T12:00:00.000Z',
      '2026-06-10T13:00:00.000Z',
    ]);
    expect(pendingAfterReopen.every((j) => j.generation === 3)).toBe(true);

    // Completed view drops the reopened task; Inbox and Today view include it again.
    const completedAfterReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReopen).toEqual({ items: [], nextCursor: null });

    const inboxAfterReopen = tasksResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/lists/${alice.inboxId}/tasks`)).json(),
    );
    expect(inboxAfterReopen.tasks.map((t) => t.id)).toEqual([created.id]);

    const todayAfterReopen = todayViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/today')).json(),
    );
    expect(todayAfterReopen.today.map((t) => t.id)).toEqual([created.id]);

    // Undo of a completion that was later reopened -> 409 cannot_undo (even within undo window).
    const undoReopenedCompletion = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: compBody.completion.id,
    });
    expect(undoReopenedCompletion.status).toBe(409);
    expect(await undoReopenedCompletion.json()).toEqual({ error: 'cannot_undo' });

    // Undo targeting the `reopened` marker row itself -> 409 cannot_undo.
    const undoMarkerRow = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: reopenRow.id,
    });
    expect(undoMarkerRow.status).toBe(409);
    expect(await undoMarkerRow.json()).toEqual({ error: 'cannot_undo' });
    expect(await countCompletions(created.id)).toBe(2);

    // Re-completing the reopened task succeeds even at the exact same timestamp, appends a fresh
    // `completed` row (completed -> reopened -> completed), and appears ONCE in Completed view.
    const reCompleteRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/complete`, {
      version: reopened.version,
    });
    expect(reCompleteRes.status).toBe(200);
    const reCompBody = (await reCompleteRes.json()) as CompleteTaskResponse;
    expect(reCompBody.task.status).toBe('completed');
    expect(reCompBody.task.version).toBe(4);
    const completionsAfterReComplete = await queryCompletions(created.id);
    expect(completionsAfterReComplete.map((c) => c.kind)).toEqual([
      'completed',
      'reopened',
      'completed',
    ]);

    const completedAfterReComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReComplete.items).toHaveLength(1);
    expect(completedAfterReComplete.items[0]?.completionId).toBe(reCompBody.completion.id);
    expect(completedAfterReComplete.items[0]?.completedAt).toBe('2026-06-10T10:00:00Z');
  });

  it('reopens and undoes a direct completion carrying microsecond timestamp precision without losing the marker (PR45 r3 I1)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-10T06:00:00Z');
    const created = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Microsecond precision task',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '15:00',
    });

    currentInstant = Temporal.Instant.from('2026-06-10T07:00:00Z');
    const compRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/complete`, {
      version: created.version,
    });
    expect(compRes.status).toBe(200);
    const compBody = (await compRes.json()) as CompleteTaskResponse;

    // Stamp both the task row and its direct completion row with the same microsecond timestamp
    // (JS Date truncates `.123456` to `.123`, so comparing via a JS Date parameter would miss).
    await sql`
      UPDATE tasks
      SET completed_at = '2026-06-10T07:00:00.123456Z'::timestamptz
      WHERE id = ${created.id}
    `;
    await sql`
      UPDATE task_completions
      SET completed_at = '2026-06-10T07:00:00.123456Z'::timestamptz
      WHERE id = ${compBody.completion.id}
    `;

    const completedBefore = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedBefore.items).toHaveLength(1);
    expect(completedBefore.items[0]?.completionId).toBe(compBody.completion.id);
    expect(completedBefore.items[0]?.completedAt).toBe('2026-06-10T07:00:00.123456Z');

    // Reopen must match inside PostgreSQL at full precision and write the `reopened` marker.
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const reopenRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/reopen`, {
      version: compBody.task.version,
    });
    expect(reopenRes.status).toBe(200);
    const reopened = taskResponseSchema.parse(await reopenRes.json());
    expect(reopened.status).toBe('open');
    expect(reopened.completedAt).toBeNull();
    expect(reopened.version).toBe(3);

    const rowsAfterReopen = await queryCompletions(created.id);
    expect(rowsAfterReopen.map((r) => r.kind)).toEqual(['completed', 'reopened']);
    const marker = rowsAfterReopen[1]!;
    expect(marker.reverts_id).toBe(compBody.completion.id);
    expect(marker.occurrence_date).toBe('2026-06-10');
    expect(marker.occurrence_time).toBe('15:00:00');
    expect(marker.snapshot).toEqual({ taskVersion: compBody.task.version });

    // Superseded microsecond completion disappears from Completed view.
    const completedAfterReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReopen).toEqual({ items: [], nextCursor: null });

    // Completing the reopened task on the same occurrence must succeed (no 409 already_completed).
    const reCompleteRes = await apiRequest(alice, 'POST', `/tasks/${created.id}/complete`, {
      version: reopened.version,
    });
    expect(reCompleteRes.status).toBe(200);
    const reCompBody = (await reCompleteRes.json()) as CompleteTaskResponse;
    expect(reCompBody.task.status).toBe('completed');
    expect(reCompBody.task.version).toBe(4);

    const completedAfterReComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReComplete.items.map((i) => i.completionId)).toEqual([
      reCompBody.completion.id,
    ]);

    // Undo window also preserves microsecond precision on `task_completions.completed_at`:
    // +60 s + 1 us -> 409 cannot_undo; exact +60 s -> 200.
    await sql`
      UPDATE tasks
      SET completed_at = '2026-06-10T10:00:00.123456Z'::timestamptz
      WHERE id = ${created.id}
    `;
    await sql`
      UPDATE task_completions
      SET completed_at = '2026-06-10T10:00:00.123456Z'::timestamptz
      WHERE id = ${reCompBody.completion.id}
    `;

    currentInstant = Temporal.Instant.from('2026-06-10T10:01:00.123457Z');
    const undoJustPast = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: reCompBody.completion.id,
    });
    expect(undoJustPast.status).toBe(409);
    expect(await undoJustPast.json()).toEqual({ error: 'cannot_undo' });

    currentInstant = Temporal.Instant.from('2026-06-10T10:01:00.123456Z');
    const undoExact = await apiRequest(alice, 'POST', `/tasks/${created.id}/undo`, {
      completionId: reCompBody.completion.id,
    });
    expect(undoExact.status).toBe(200);
    const undoBody = (await undoExact.json()) as { task: TaskDto };
    expect(undoBody.task.status).toBe('open');
  });

  it('reopens a series-ended recurring task on its last occurrence without advancing, preserves earlier completed occurrences in Completed view, and re-ends cleanly on re-complete', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const rec = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Two-day series',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=2',
      repeatFrom: 'due',
      reminders: [
        { kind: 'allday', daysBefore: 0, atTime: '06:00' }, // 04:00Z on dueDate (past at 07:00Z)
        { kind: 'allday', daysBefore: 0, atTime: '18:00' }, // 16:00Z on dueDate (future at 07:00Z)
      ],
    });

    // Complete occurrence 1 (2026-06-01) -> advances to 2026-06-02.
    const c1Res = await apiRequest(alice, 'POST', `/tasks/${rec.id}/complete`, {
      version: rec.version,
    });
    expect(c1Res.status).toBe(200);
    const c1 = (await c1Res.json()) as CompleteTaskResponse;
    expect(c1.seriesEnded).toBe(false);
    expect(c1.task.dueDate).toBe('2026-06-02');
    expect(c1.task.occurrenceCount).toBe(1);

    // Complete occurrence 2 (2026-06-02, final occurrence) -> series ends!
    currentInstant = Temporal.Instant.from('2026-06-02T07:00:00Z');
    const c2Res = await apiRequest(alice, 'POST', `/tasks/${rec.id}/complete`, {
      version: c1.task.version,
    });
    expect(c2Res.status).toBe(200);
    const c2 = (await c2Res.json()) as CompleteTaskResponse;
    expect(c2.seriesEnded).toBe(true);
    expect(c2.endReason).toBe('count');
    expect(c2.task.status).toBe('completed');
    expect(c2.task.dueDate).toBe('2026-06-02');
    expect(c2.task.occurrenceCount).toBe(2);

    const completedBefore = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedBefore.items.map((i) => i.completionId)).toEqual([
      c2.completion.id,
      c1.completion.id,
    ]);

    // Reopen at 2026-06-02T07:00:00Z (09:00 Madrid): 06:00 Madrid is past, 18:00 Madrid is future.
    const reopenRes = await apiRequest(alice, 'POST', `/tasks/${rec.id}/reopen`, {
      version: c2.task.version,
    });
    expect(reopenRes.status).toBe(200);
    const reopened = taskResponseSchema.parse(await reopenRes.json());
    expect(reopened.status).toBe('open');
    expect(reopened.completedAt).toBeNull();
    expect(reopened.completedBy).toBeNull();
    // Stays on its last occurrence (2026-06-02) without advancing, restoring occurrenceCount to 1.
    expect(reopened.dueDate).toBe('2026-06-02');
    expect(reopened.rrule).toBe('FREQ=DAILY;COUNT=2');
    expect(reopened.seriesStart).toBe('2026-06-01');
    expect(reopened.occurrenceCount).toBe(1);
    expect(reopened.version).toBe(4);
    const recCompletionsAfterReopen = await queryCompletions(rec.id);
    expect(
      recCompletionsAfterReopen.map((r) => ({ kind: r.kind, revertsId: r.reverts_id })),
    ).toEqual([
      { kind: 'completed', revertsId: null },
      { kind: 'completed', revertsId: null },
      { kind: 'reopened', revertsId: c2.completion.id },
    ]);
    expect(recCompletionsAfterReopen[2]?.occurrence_date).toBe('2026-06-02');
    expect(recCompletionsAfterReopen[2]?.occurrence_time).toBeNull();
    expect(recCompletionsAfterReopen[2]?.snapshot).toEqual({ taskVersion: c2.task.version });

    // Only the future reminder (18:00 Madrid = 16:00Z) gets a pending job.
    const pendingJobs = (await queryReminderJobs(rec.id)).filter((j) => j.status === 'pending');
    expect(pendingJobs).toHaveLength(1);
    expect(pendingJobs[0]?.occurrence_date).toBe('2026-06-02');
    expect(pendingJobs[0]?.fire_at.toISOString()).toBe('2026-06-02T16:00:00.000Z');
    expect(pendingJobs[0]?.generation).toBe(4);

    // Completed view drops the reopened last occurrence (c2) while preserving occurrence 1 (c1)!
    const completedAfterReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReopen.items.map((i) => i.completionId)).toEqual([c1.completion.id]);

    // Re-completing the reopened last occurrence ends the series cleanly with count = 2 and shows
    // c3 + c1 (not superseded c2) in Completed view!
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    const c3Res = await apiRequest(alice, 'POST', `/tasks/${rec.id}/complete`, {
      version: reopened.version,
    });
    expect(c3Res.status).toBe(200);
    const c3 = (await c3Res.json()) as CompleteTaskResponse;
    expect(c3.seriesEnded).toBe(true);
    expect(c3.endReason).toBe('count');
    expect(c3.task.occurrenceCount).toBe(2);
    expect(c3.task.status).toBe('completed');

    const completedFinal = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedFinal.items.map((i) => i.completionId)).toEqual([
      c3.completion.id,
      c1.completion.id,
    ]);

    // Also verify UNTIL-ended series reopen restores open on the final date and re-ends with 'until'.
    currentInstant = Temporal.Instant.from('2026-06-05T07:00:00Z');
    const untilRec = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Until-bounded series',
      dateKind: 'allday',
      dueDate: '2026-06-05',
      rrule: 'FREQ=DAILY;UNTIL=20260605',
      repeatFrom: 'due',
    });
    const uEndRes = await apiRequest(alice, 'POST', `/tasks/${untilRec.id}/complete`, {
      version: untilRec.version,
    });
    const uEnd = (await uEndRes.json()) as CompleteTaskResponse;
    expect(uEnd.seriesEnded).toBe(true);
    expect(uEnd.endReason).toBe('until');
    expect(uEnd.task.status).toBe('completed');

    const uReopenRes = await apiRequest(alice, 'POST', `/tasks/${untilRec.id}/reopen`, {
      version: uEnd.task.version,
    });
    expect(uReopenRes.status).toBe(200);
    const uReopened = taskResponseSchema.parse(await uReopenRes.json());
    expect(uReopened.status).toBe('open');
    expect(uReopened.dueDate).toBe('2026-06-05');
    expect(uReopened.occurrenceCount).toBe(0);

    const uReComplete = (await (
      await apiRequest(alice, 'POST', `/tasks/${untilRec.id}/complete`, {
        version: uReopened.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(uReComplete.seriesEnded).toBe(true);
    expect(uReComplete.endReason).toBe('until');
    expect(uReComplete.task.occurrenceCount).toBe(1);

    // Double reopen -> re-complete -> undo -> reopen -> skip cycle on COUNT series:
    // Completed view never duplicates superseded rows, and re-completion/skip remains allowed.
    const reopen2 = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${rec.id}/reopen`, {
          version: c3.task.version,
        })
      ).json(),
    );
    expect(reopen2.occurrenceCount).toBe(1);
    const completedAfterReopen2 = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterReopen2.items.filter((i) => i.taskId === rec.id).map((i) => i.id)).toEqual(
      [c1.completion.id],
    );

    currentInstant = Temporal.Instant.from('2026-06-02T08:00:10Z');
    const c4 = (await (
      await apiRequest(alice, 'POST', `/tasks/${rec.id}/complete`, {
        version: reopen2.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(c4.seriesEnded).toBe(true);
    expect(c4.task.occurrenceCount).toBe(2);
    const completedAfterC4 = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterC4.items.filter((i) => i.taskId === rec.id).map((i) => i.id)).toEqual([
      c4.completion.id,
      c1.completion.id,
    ]);

    // Undo c4 -> task returns to open with occurrenceCount=1; earlier superseded c2/c3 stay dropped!
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:20Z');
    const undoC4 = await apiRequest(alice, 'POST', `/tasks/${rec.id}/undo`, {
      completionId: c4.completion.id,
    });
    expect(undoC4.status).toBe(200);
    const undoneTask = ((await undoC4.json()) as { task: TaskDto }).task;
    expect(undoneTask.status).toBe('open');
    expect(undoneTask.occurrenceCount).toBe(1);
    const completedAfterUndoC4 = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterUndoC4.items.filter((i) => i.taskId === rec.id).map((i) => i.id)).toEqual([
      c1.completion.id,
    ]);

    // Skip the reopened final occurrence -> series ends via skip; superseded completions stay dropped.
    const skipEndRes = await apiRequest(alice, 'POST', `/tasks/${rec.id}/skip`, {
      version: undoneTask.version,
    });
    expect(skipEndRes.status).toBe(200);
    const skipEnd = (await skipEndRes.json()) as CompleteTaskResponse;
    expect(skipEnd.seriesEnded).toBe(true);
    expect(skipEnd.task.status).toBe('completed');
    const completedAfterSkipEnd = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterSkipEnd.items.filter((i) => i.taskId === rec.id).map((i) => i.id)).toEqual(
      [c1.completion.id],
    );

    // Reopening after a reverted completion is not possible (task is already open -> 409 not_completed).
    const revertedTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Undo then reopen probe',
    });
    const revComp = (await (
      await apiRequest(alice, 'POST', `/tasks/${revertedTask.id}/complete`, {
        version: revertedTask.version,
      })
    ).json()) as CompleteTaskResponse;
    const revUndo = await apiRequest(alice, 'POST', `/tasks/${revertedTask.id}/undo`, {
      completionId: revComp.completion.id,
    });
    expect(revUndo.status).toBe(200);
    const undoneOneOff = ((await revUndo.json()) as { task: TaskDto }).task;
    const reopenAfterUndo = await apiRequest(alice, 'POST', `/tasks/${revertedTask.id}/reopen`, {
      version: undoneOneOff.version,
    });
    expect(reopenAfterUndo.status).toBe(409);
    expect(await reopenAfterUndo.json()).toEqual({ error: 'not_completed' });
  });

  it('allows recurrence edits after reopen without blocking re-completion or resurrecting Completed history, and blocks rule-edit sequences without reopen (PR45 r2 B1/B2/N1/N2)', async () => {
    // A. Extend an ended COUNT=1 series after reopen -> Completed stays empty, re-complete succeeds.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const taskExtend = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Extend after reopen',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=1',
      repeatFrom: 'due',
    });
    const extC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${taskExtend.id}/complete`, {
        version: taskExtend.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(extC1.seriesEnded).toBe(true);
    const extReopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${taskExtend.id}/reopen`, {
          version: extC1.task.version,
        })
      ).json(),
    );
    const extPatched = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskExtend.id}`, {
          version: extReopened.version,
          rrule: 'FREQ=DAILY;COUNT=3',
        })
      ).json(),
    );
    // Superseded extC1 must NOT reappear in Completed view after the recurrence edit.
    const viewAfterExtendPatch = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterExtendPatch.items.filter((i) => i.taskId === taskExtend.id)).toEqual([]);

    currentInstant = Temporal.Instant.from('2026-06-01T08:00:00Z');
    const extC2Res = await apiRequest(alice, 'POST', `/tasks/${taskExtend.id}/complete`, {
      version: extPatched.version,
    });
    expect(extC2Res.status).toBe(200);
    const extC2 = (await extC2Res.json()) as CompleteTaskResponse;
    expect(extC2.seriesEnded).toBe(false);
    expect(extC2.task.dueDate).toBe('2026-06-02');
    expect(extC2.task.occurrenceCount).toBe(1);
    const viewAfterExtendComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(
      viewAfterExtendComplete.items
        .filter((i) => i.taskId === taskExtend.id)
        .map((i) => i.completionId),
    ).toEqual([extC2.completion.id]);

    // B. Drop recurrence after reopening an ended series -> Completed stays empty, re-complete succeeds.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const taskDropRule = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Drop rule after reopen',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=1',
      repeatFrom: 'due',
    });
    const dropC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${taskDropRule.id}/complete`, {
        version: taskDropRule.version,
      })
    ).json()) as CompleteTaskResponse;
    const dropReopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${taskDropRule.id}/reopen`, {
          version: dropC1.task.version,
        })
      ).json(),
    );
    const dropPatched = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskDropRule.id}`, {
          version: dropReopened.version,
          rrule: null,
        })
      ).json(),
    );
    expect(dropPatched.rrule).toBeNull();
    const viewAfterDropPatch = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterDropPatch.items.filter((i) => i.taskId === taskDropRule.id)).toEqual([]);

    const dropC2Res = await apiRequest(alice, 'POST', `/tasks/${taskDropRule.id}/complete`, {
      version: dropPatched.version,
    });
    expect(dropC2Res.status).toBe(200);
    const dropC2 = (await dropC2Res.json()) as CompleteTaskResponse;
    expect(dropC2.task.status).toBe('completed');
    const viewAfterDropComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(
      viewAfterDropComplete.items
        .filter((i) => i.taskId === taskDropRule.id)
        .map((i) => i.completionId),
    ).toEqual([dropC2.completion.id]);

    // C. Reopen a dated one-off task and make it recurring -> Completed stays empty, re-complete succeeds.
    const taskMakeRec = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'One-off turned recurring after reopen',
      dateKind: 'allday',
      dueDate: '2026-06-01',
    });
    const mrC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${taskMakeRec.id}/complete`, {
        version: taskMakeRec.version,
      })
    ).json()) as CompleteTaskResponse;
    const mrReopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${taskMakeRec.id}/reopen`, {
          version: mrC1.task.version,
        })
      ).json(),
    );
    const mrPatched = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskMakeRec.id}`, {
          version: mrReopened.version,
          rrule: 'FREQ=DAILY',
          repeatFrom: 'due',
        })
      ).json(),
    );
    const viewAfterMakeRecPatch = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterMakeRecPatch.items.filter((i) => i.taskId === taskMakeRec.id)).toEqual([]);

    const mrC2Res = await apiRequest(alice, 'POST', `/tasks/${taskMakeRec.id}/complete`, {
      version: mrPatched.version,
    });
    expect(mrC2Res.status).toBe(200);
    const mrC2 = (await mrC2Res.json()) as CompleteTaskResponse;
    expect(mrC2.task.dueDate).toBe('2026-06-02');
    const viewAfterMakeRecComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(
      viewAfterMakeRecComplete.items
        .filter((i) => i.taskId === taskMakeRec.id)
        .map((i) => i.completionId),
    ).toEqual([mrC2.completion.id]);

    // D1. Reverse error (no reopen): change repeatFrom + backdate -> history stays visible, duplicate blocked.
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const taskRepeatFromFlip = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'RepeatFrom flip without reopen',
      dateKind: 'allday',
      dueDate: '2026-06-10',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });
    const rfC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${taskRepeatFromFlip.id}/complete`, {
        version: taskRepeatFromFlip.version,
      })
    ).json()) as CompleteTaskResponse;
    const rfPatched = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskRepeatFromFlip.id}`, {
          version: rfC1.task.version,
          dueDate: '2026-06-10',
          repeatFrom: 'completion',
        })
      ).json(),
    );
    expect(rfPatched.occurrenceCount).toBe(0);
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.filter((i) => i.taskId === taskRepeatFromFlip.id)
        .map((i) => i.completionId),
    ).toEqual([rfC1.completion.id]);
    const rfDupAttempt = await apiRequest(
      alice,
      'POST',
      `/tasks/${taskRepeatFromFlip.id}/complete`,
      {
        version: rfPatched.version,
      },
    );
    expect(rfDupAttempt.status).toBe(409);
    expect(await rfDupAttempt.json()).toEqual({ error: 'already_completed' });

    // D2. Reverse error (no reopen): edit rule away and back + backdate so live fields equal snapshot.
    const taskRoundTrip = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Rule edit round-trip without reopen',
      dateKind: 'allday',
      dueDate: '2026-06-10',
      rrule: 'FREQ=DAILY;COUNT=3',
      repeatFrom: 'due',
    });
    const rtC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${taskRoundTrip.id}/complete`, {
        version: taskRoundTrip.version,
      })
    ).json()) as CompleteTaskResponse;
    const rtAway = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskRoundTrip.id}`, {
          version: rtC1.task.version,
          rrule: 'FREQ=WEEKLY;COUNT=3',
        })
      ).json(),
    );
    const rtBack = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${taskRoundTrip.id}`, {
          version: rtAway.version,
          dueDate: '2026-06-10',
          rrule: 'FREQ=DAILY;COUNT=3',
        })
      ).json(),
    );
    expect(rtBack.rrule).toBe('FREQ=DAILY;COUNT=3');
    expect(rtBack.seriesStart).toBe('2026-06-10');
    expect(rtBack.occurrenceCount).toBe(0);
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.filter((i) => i.taskId === taskRoundTrip.id)
        .map((i) => i.completionId),
    ).toEqual([rtC1.completion.id]);
    const rtDupAttempt = await apiRequest(alice, 'POST', `/tasks/${taskRoundTrip.id}/complete`, {
      version: rtBack.version,
    });
    expect(rtDupAttempt.status).toBe(409);
    expect(await rtDupAttempt.json()).toEqual({ error: 'already_completed' });
  });

  it('never resurrects an explicitly reopened undated subtask when its recurring parent advances without re-completing the subtask, while preserving genuine prior occurrences (PR45 r2 B2)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-12T08:00:00Z');
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Weekly recurring parent',
      dateKind: 'allday',
      dueDate: '2026-06-12',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
    });
    const sub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Undated recurring child',
    });

    // Occurrence 1 (2026-06-12): genuinely complete subtask and advance parent to 2026-06-19.
    const u0 = (await (
      await apiRequest(alice, 'POST', `/tasks/${sub.id}/complete`, { version: sub.version })
    ).json()) as CompleteTaskResponse;
    currentInstant = Temporal.Instant.from('2026-06-12T09:00:00Z');
    const p1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, { version: parent.version })
    ).json()) as CompleteTaskResponse;
    expect(p1.task.dueDate).toBe('2026-06-19');
    const subOcc2 = p1.task.subtasks.find((s) => s.id === sub.id)!;
    expect(subOcc2.status).toBe('open');

    // Occurrence 2 (2026-06-19): complete subtask (u1), then EXPLICITLY reopen it.
    currentInstant = Temporal.Instant.from('2026-06-19T08:00:00Z');
    const u1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${sub.id}/complete`, { version: subOcc2.version })
    ).json()) as CompleteTaskResponse;
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.map((i) => i.completionId),
    ).toEqual([u1.completion.id, p1.completion.id, u0.completion.id]);

    currentInstant = Temporal.Instant.from('2026-06-19T08:30:00Z');
    const u1Reopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${sub.id}/reopen`, { version: u1.task.version })
      ).json(),
    );
    expect(u1Reopened.status).toBe('open');
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.map((i) => i.completionId),
    ).toEqual([p1.completion.id, u0.completion.id]);

    // Advance parent to 2026-06-26 WITHOUT re-completing the subtask.
    // Completed view must preserve genuine u0 and MUST NOT resurrect explicitly reopened u1!
    currentInstant = Temporal.Instant.from('2026-06-19T09:00:00Z');
    const p2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, { version: p1.task.version })
    ).json()) as CompleteTaskResponse;
    expect(p2.task.dueDate).toBe('2026-06-26');
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.map((i) => i.completionId),
    ).toEqual([p2.completion.id, p1.completion.id, u0.completion.id]);

    // Subtask can still complete on 2026-06-26 (u2); u1 stays excluded.
    const subOcc3 = p2.task.subtasks.find((s) => s.id === sub.id)!;
    currentInstant = Temporal.Instant.from('2026-06-26T08:00:00Z');
    const u2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${sub.id}/complete`, { version: subOcc3.version })
    ).json()) as CompleteTaskResponse;
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.map((i) => i.completionId),
    ).toEqual([u2.completion.id, p2.completion.id, p1.completion.id, u0.completion.id]);
  });

  it('preserves restarted occurrenceCount=0 on reopen when the recurrence rule was edited while completed, so the new series keeps its full COUNT (PR45 r2 I1)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const series = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Rule edited while completed',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=2',
      repeatFrom: 'due',
    });

    // Complete occurrence 1 -> advances to 2026-06-02 (occurrenceCount = 1).
    const c1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${series.id}/complete`, { version: series.version })
    ).json()) as CompleteTaskResponse;
    expect(c1.task.dueDate).toBe('2026-06-02');
    expect(c1.task.occurrenceCount).toBe(1);

    // Complete occurrence 2 -> series ends (status = completed, occurrenceCount = 2).
    currentInstant = Temporal.Instant.from('2026-06-02T07:00:00Z');
    const c2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${series.id}/complete`, { version: c1.task.version })
    ).json()) as CompleteTaskResponse;
    expect(c2.seriesEnded).toBe(true);
    expect(c2.task.status).toBe('completed');
    expect(c2.task.occurrenceCount).toBe(2);

    // Edit rule WHILE completed -> SPEC §5.4 restarts the series (occurrenceCount = 0).
    const patchedWhileCompleted = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${series.id}`, {
          version: c2.task.version,
          rrule: 'FREQ=DAILY;COUNT=3',
        })
      ).json(),
    );
    expect(patchedWhileCompleted.status).toBe('completed');
    expect(patchedWhileCompleted.occurrenceCount).toBe(0);
    expect(patchedWhileCompleted.seriesStart).toBe('2026-06-02');

    // Reopen -> must NOT overwrite occurrenceCount=0 with old series' snapshot count (1)!
    const reopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${series.id}/reopen`, {
          version: patchedWhileCompleted.version,
        })
      ).json(),
    );
    expect(reopened.status).toBe('open');
    expect(reopened.occurrenceCount).toBe(0);
    expect(reopened.dueDate).toBe('2026-06-02');

    // Complete 3 times -> the new series keeps its full COUNT=3!
    currentInstant = Temporal.Instant.from('2026-06-02T08:00:00Z');
    const n1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${series.id}/complete`, { version: reopened.version })
    ).json()) as CompleteTaskResponse;
    expect(n1.seriesEnded).toBe(false);
    expect(n1.task.occurrenceCount).toBe(1);
    expect(n1.task.dueDate).toBe('2026-06-03');

    currentInstant = Temporal.Instant.from('2026-06-03T08:00:00Z');
    const n2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${series.id}/complete`, { version: n1.task.version })
    ).json()) as CompleteTaskResponse;
    expect(n2.seriesEnded).toBe(false);
    expect(n2.task.occurrenceCount).toBe(2);
    expect(n2.task.dueDate).toBe('2026-06-04');

    currentInstant = Temporal.Instant.from('2026-06-04T08:00:00Z');
    const n3 = (await (
      await apiRequest(alice, 'POST', `/tasks/${series.id}/complete`, { version: n2.task.version })
    ).json()) as CompleteTaskResponse;
    expect(n3.seriesEnded).toBe(true);
    expect(n3.endReason).toBe('count');
    expect(n3.task.occurrenceCount).toBe(3);

    // Control: a non-rule edit (title) while completed still belongs to the ended series, so reopen
    // restores occurrenceCount=1 and a single re-complete ends the COUNT=2 series.
    currentInstant = Temporal.Instant.from('2026-06-01T07:00:00Z');
    const control = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Title edited while completed',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY;COUNT=2',
      repeatFrom: 'due',
    });
    const ctrlC1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${control.id}/complete`, { version: control.version })
    ).json()) as CompleteTaskResponse;
    currentInstant = Temporal.Instant.from('2026-06-02T07:00:00Z');
    const ctrlC2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${control.id}/complete`, {
        version: ctrlC1.task.version,
      })
    ).json()) as CompleteTaskResponse;
    const ctrlRenamed = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'PATCH', `/tasks/${control.id}`, {
          version: ctrlC2.task.version,
          title: 'Title edited while completed (renamed)',
        })
      ).json(),
    );
    const ctrlReopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${control.id}/reopen`, {
          version: ctrlRenamed.version,
        })
      ).json(),
    );
    expect(ctrlReopened.occurrenceCount).toBe(1);
    const ctrlC3 = (await (
      await apiRequest(alice, 'POST', `/tasks/${control.id}/complete`, {
        version: ctrlReopened.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(ctrlC3.seriesEnded).toBe(true);
    expect(ctrlC3.task.occurrenceCount).toBe(2);
  });

  it('keeps non-reopened recurring history visible and enforces per-occurrence uniqueness on repeatFrom=completion early completion and backdated PATCH dueDate (B1/I1 regression)', async () => {
    // Scenario 1: daily repeatFrom=completion due 2026-06-11, completed early on 2026-06-10.
    // Advances to 2026-06-11 again (occurrenceCount = 1 > snapshot 0). History stays visible,
    // and a second same-day completion on 2026-06-11 is rejected with 409 already_completed.
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const earlyTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Early completion task',
      dateKind: 'allday',
      dueDate: '2026-06-11',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'completion',
    });

    const earlyCompRes = await apiRequest(alice, 'POST', `/tasks/${earlyTask.id}/complete`, {
      version: earlyTask.version,
    });
    expect(earlyCompRes.status).toBe(200);
    const earlyComp = (await earlyCompRes.json()) as CompleteTaskResponse;
    expect(earlyComp.task.status).toBe('open');
    expect(earlyComp.task.dueDate).toBe('2026-06-11');
    expect(earlyComp.task.occurrenceCount).toBe(1);

    const completedAfterEarly = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completedAfterEarly.items.map((i) => i.completionId)).toEqual([earlyComp.completion.id]);

    const secondSameDayRes = await apiRequest(alice, 'POST', `/tasks/${earlyTask.id}/complete`, {
      version: earlyComp.task.version,
    });
    expect(secondSameDayRes.status).toBe(409);
    expect(await secondSameDayRes.json()).toEqual({ error: 'already_completed' });
    expect(await countCompletions(earlyTask.id)).toBe(1);

    // Scenario 2: daily repeatFrom=due due 2026-06-10, completed -> advances to 2026-06-11.
    // PATCH dueDate back to 2026-06-10 preserves occurrenceCount = 1: history stays visible,
    // and completing 2026-06-10 again is rejected with 409 already_completed.
    const dueTask = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Backdated due task',
      dateKind: 'allday',
      dueDate: '2026-06-10',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });

    const dueCompRes = await apiRequest(alice, 'POST', `/tasks/${dueTask.id}/complete`, {
      version: dueTask.version,
    });
    expect(dueCompRes.status).toBe(200);
    const dueComp = (await dueCompRes.json()) as CompleteTaskResponse;
    expect(dueComp.task.dueDate).toBe('2026-06-11');
    expect(dueComp.task.occurrenceCount).toBe(1);

    const patchBackRes = await apiRequest(alice, 'PATCH', `/tasks/${dueTask.id}`, {
      version: dueComp.task.version,
      dueDate: '2026-06-10',
    });
    expect(patchBackRes.status).toBe(200);
    const patchedBack = taskResponseSchema.parse(await patchBackRes.json());
    expect(patchedBack.dueDate).toBe('2026-06-10');
    expect(patchedBack.occurrenceCount).toBe(1);

    const completedAfterPatch = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(
      completedAfterPatch.items.filter((i) => i.taskId === dueTask.id).map((i) => i.completionId),
    ).toEqual([dueComp.completion.id]);

    const repeatBackdatedRes = await apiRequest(alice, 'POST', `/tasks/${dueTask.id}/complete`, {
      version: patchedBack.version,
    });
    expect(repeatBackdatedRes.status).toBe(409);
    expect(await repeatBackdatedRes.json()).toEqual({ error: 'already_completed' });
    expect(await countCompletions(dueTask.id)).toBe(1);
  });

  it('drops reopened dated subtask of a recurring parent from Completed view and shows exactly 1 item after re-complete (B2 regression)', async () => {
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Weekly parent',
      dateKind: 'allday',
      dueDate: '2026-06-12',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
    });
    const datedSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Dated subtask',
      dateKind: 'allday',
      dueDate: '2026-06-11',
    });

    // Complete -> 1 item
    const c1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${datedSub.id}/complete`, {
        version: datedSub.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(c1.task.status).toBe('completed');
    const viewAfterComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterComplete.items.map((i) => i.completionId)).toEqual([c1.completion.id]);

    // Reopen -> 0 items
    const reopenedSub = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${datedSub.id}/reopen`, {
          version: c1.task.version,
        })
      ).json(),
    );
    expect(reopenedSub.status).toBe('open');
    const viewAfterReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterReopen.items).toEqual([]);

    // Re-complete -> exactly 1 item (the new completion)
    currentInstant = Temporal.Instant.from('2026-06-10T10:05:00Z');
    const c2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${datedSub.id}/complete`, {
        version: reopenedSub.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(c2.task.status).toBe('completed');
    const viewAfterReComplete = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterReComplete.items).toHaveLength(1);
    expect(viewAfterReComplete.items[0]?.completionId).toBe(c2.completion.id);

    // Undated subtask of the same recurring parent: complete -> reopen (0) -> re-complete (1)
    // -> advance parent (still 1 entry for the undated subtask's 2026-06-12 occurrence, not 2!).
    const undatedSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Undated subtask',
    });
    const u1 = (await (
      await apiRequest(alice, 'POST', `/tasks/${undatedSub.id}/complete`, {
        version: undatedSub.version,
      })
    ).json()) as CompleteTaskResponse;
    const uReopened = taskResponseSchema.parse(
      await (
        await apiRequest(alice, 'POST', `/tasks/${undatedSub.id}/reopen`, {
          version: u1.task.version,
        })
      ).json(),
    );
    const viewAfterUndatedReopen = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(viewAfterUndatedReopen.items.filter((i) => i.taskId === undatedSub.id)).toEqual([]);

    currentInstant = Temporal.Instant.from('2026-06-10T10:10:00Z');
    const u2 = (await (
      await apiRequest(alice, 'POST', `/tasks/${undatedSub.id}/complete`, {
        version: uReopened.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(
      completedViewResponseSchema
        .parse(await (await apiRequest(alice, 'GET', '/views/completed')).json())
        .items.filter((i) => i.taskId === undatedSub.id)
        .map((i) => i.completionId),
    ).toEqual([u2.completion.id]);

    // Advance parent to 2026-06-19 -> undatedSub reopens for the next occurrence, and its prior
    // 2026-06-12 history entry stays visible ONCE (u2 only, not superseded u1).
    currentInstant = Temporal.Instant.from('2026-06-12T10:00:00Z');
    const pAdv = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
        version: parent.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(pAdv.task.dueDate).toBe('2026-06-19');
    const viewAfterParentAdvance = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(
      viewAfterParentAdvance.items
        .filter((i) => i.taskId === undatedSub.id)
        .map((i) => i.completionId),
    ).toEqual([u2.completion.id]);
  });

  it('reopens a subtask alone when its parent is completed (both direct and cascade-completed subtasks)', async () => {
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Parent project',
    });
    const directSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Direct completed subtask',
    });
    const cascadeSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Cascade completed subtask',
    });

    // Complete directSub individually, then complete parent with completeSubtasks: true.
    const dComp = (await (
      await apiRequest(alice, 'POST', `/tasks/${directSub.id}/complete`, {
        version: directSub.version,
      })
    ).json()) as CompleteTaskResponse;
    const pComp = (await (
      await apiRequest(alice, 'POST', `/tasks/${parent.id}/complete`, {
        version: parent.version,
        completeSubtasks: true,
      })
    ).json()) as CompleteTaskResponse;
    expect(pComp.task.status).toBe('completed');
    const cascadeSubAfter = pComp.task.subtasks.find((s) => s.id === cascadeSub.id)!;
    expect(cascadeSubAfter.status).toBe('completed');

    // Reopen directSub -> directSub is open, parent stays completed and untouched.
    const reopenDirectRes = await apiRequest(alice, 'POST', `/tasks/${directSub.id}/reopen`, {
      version: dComp.task.version,
    });
    expect(reopenDirectRes.status).toBe(200);
    const reopenedDirect = taskResponseSchema.parse(await reopenDirectRes.json());
    expect(reopenedDirect.status).toBe('open');
    expect(reopenedDirect.parentId).toBe(parent.id);

    // Reopen cascadeSub -> cascadeSub is open, parent STILL completed and untouched.
    const reopenCascadeRes = await apiRequest(alice, 'POST', `/tasks/${cascadeSub.id}/reopen`, {
      version: cascadeSubAfter.version,
    });
    expect(reopenCascadeRes.status).toBe(200);
    const reopenedCascade = taskResponseSchema.parse(await reopenCascadeRes.json());
    expect(reopenedCascade.status).toBe('open');

    const parentNow = taskResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/tasks/${parent.id}`)).json(),
    );
    expect(parentNow.status).toBe('completed');
    expect(parentNow.version).toBe(pComp.task.version);
    expect(parentNow.completedAt).toBe(pComp.task.completedAt);

    // Completed view now contains ONLY the parent (both subtasks dropped).
    const completed = completedViewResponseSchema.parse(
      await (await apiRequest(alice, 'GET', '/views/completed')).json(),
    );
    expect(completed.items.map((i) => i.taskId)).toEqual([parent.id]);
  });

  it('enforces version conflicts, open-task rejection, concurrency, validation, and two-user isolation on reopen', async () => {
    const task = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Alice task',
    });

    // Already open -> 409 not_completed
    const openRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, {
      version: task.version,
    });
    expect(openRes.status).toBe(409);
    expect(await openRes.json()).toEqual({ error: 'not_completed' });

    // Complete task -> version becomes 2
    const comp = (await (
      await apiRequest(alice, 'POST', `/tasks/${task.id}/complete`, { version: task.version })
    ).json()) as CompleteTaskResponse;
    expect(comp.task.version).toBe(2);

    // Stale version -> 409 version_conflict with currentVersion
    const staleRes = await apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, { version: 1 });
    expect(staleRes.status).toBe(409);
    expect(await staleRes.json()).toEqual({ error: 'version_conflict', currentVersion: 2 });

    // Two-user isolation: Bob gets 404 (never 403 or 409)
    const bobRes = await apiRequest(bob, 'POST', `/tasks/${task.id}/reopen`, { version: 2 });
    expect(bobRes.status).toBe(404);
    expect(await bobRes.json()).toEqual({ error: 'not_found' });

    // Validation & auth checks
    expect(
      (await apiRequest(null, 'POST', `/tasks/${task.id}/reopen`, { version: 2 })).status,
    ).toBe(401);
    expect(
      (await apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, { version: 2, extra: 1 }))
        .status,
    ).toBe(400);
    expect(
      (await apiRequest(alice, 'POST', '/tasks/not-a-uuid/reopen', { version: 2 })).status,
    ).toBe(400);

    // Concurrent reopens with same version -> exactly one 200 and one 409 version_conflict
    const [r1, r2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, { version: 2 }),
      apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, { version: 2 }),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const afterRace = taskResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/tasks/${task.id}`)).json(),
    );
    expect(afterRace.status).toBe('open');
    expect(afterRace.version).toBe(3);

    // Soft-deleted task -> 404
    const delRes = await apiRequest(alice, 'DELETE', `/tasks/${task.id}`);
    expect(delRes.status).toBe(200);
    const deletedReopen = await apiRequest(alice, 'POST', `/tasks/${task.id}/reopen`, {
      version: 4,
    });
    expect(deletedReopen.status).toBe(404);
    expect(await deletedReopen.json()).toEqual({ error: 'not_found' });
  });

  // --- POST /api/v1/tasks/:id/duplicate ---------------------------------------------------------

  it('deep-copies a task (fields, tags, date, restarted recurrence, unchecked checklist, reminders + jobs, open subtasks with children) placed right after the original', async () => {
    const workList = await createListApi(alice, 'Work');
    const tagA = await createTagApi(alice, 'alpha');
    const tagB = await createTagApi(alice, 'beta');
    const tagSub = await createTagApi(alice, 'sub-tag');

    // Create 3 tasks in workList so we duplicate the middle one and verify exact placement.
    const first = await createTaskApi(alice, {
      listId: workList.id,
      title: 'First task',
      sortKey: 'a0',
    });
    const original = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Weekly sprint review',
      description: 'Review velocity and blockers.',
      priority: 5,
      sortKey: 'a1',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '14:30',
      timeZone: 'America/New_York',
      rrule: 'FREQ=WEEKLY;COUNT=4',
      repeatFrom: 'due',
      tagIds: [tagA.id, tagB.id],
      checklist: [
        { text: 'Check burndown', checked: true },
        { text: 'Gather notes', checked: false },
      ],
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 30 },
      ],
    });
    const third = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Third task',
      sortKey: 'a2',
    });

    // Advance original once so its occurrenceCount = 1 and seriesStart = 2026-06-15, dueDate = 2026-06-22.
    const advRes = await apiRequest(alice, 'POST', `/tasks/${original.id}/complete`, {
      version: original.version,
    });
    expect(advRes.status).toBe(200);
    const advanced = ((await advRes.json()) as CompleteTaskResponse).task;
    expect(advanced.dueDate).toBe('2026-06-22');
    expect(advanced.seriesStart).toBe('2026-06-15');
    expect(advanced.occurrenceCount).toBe(1);

    // Check one checklist item again on original so we verify duplicate unchecks it.
    const checkRes = await apiRequest(
      alice,
      'PATCH',
      `/tasks/${original.id}/checklist/${advanced.checklist[0]!.id}`,
      { version: advanced.checklist[0]!.version, checked: true },
    );
    expect(checkRes.status).toBe(200);

    // Add 2 subtasks: one completed with checked checklist + tag + dated reminder, one open.
    const sub1 = await createTaskApi(alice, {
      parentId: original.id,
      title: 'Prepare slides',
      description: 'Include Q2 metrics',
      priority: 3,
      sortKey: 'a0',
      dateKind: 'allday',
      dueDate: '2026-06-21',
      tagIds: [tagSub.id],
      checklist: [{ text: 'Export chart', checked: true }],
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:30' }],
    });
    const sub1CompRes = await apiRequest(alice, 'POST', `/tasks/${sub1.id}/complete`, {
      version: sub1.version,
    });
    expect(sub1CompRes.status).toBe(200);

    const sub2 = await createTaskApi(alice, {
      parentId: original.id,
      title: 'Send invite',
      sortKey: 'a1',
    });

    // Duplicate original with empty body (no "copy" suffix added by server).
    const dupRes = await apiRequest(alice, 'POST', `/tasks/${original.id}/duplicate`);
    expect(dupRes.status).toBe(201);
    const dup = taskResponseSchema.parse(await dupRes.json());

    expect(dup.id).not.toBe(original.id);
    expect(dup.listId).toBe(workList.id);
    expect(dup.parentId).toBeNull();
    expect(dup.title).toBe('Weekly sprint review');
    expect(dup.description).toBe('Review velocity and blockers.');
    expect(dup.priority).toBe(5);
    expect(dup.status).toBe('open');
    expect(dup.completedAt).toBeNull();
    expect(dup.completedBy).toBeNull();
    expect(dup.version).toBe(1);
    expect(dup.tagIds.sort()).toEqual([tagA.id, tagB.id].sort());

    // Date fields preserved; recurrence restarted from current dueDate with occurrenceCount = 0.
    expect(dup.dateKind).toBe('datetime');
    expect(dup.dueDate).toBe('2026-06-22');
    expect(dup.dueTime).toBe('14:30:00');
    expect(dup.timeZone).toBe('America/New_York');
    expect(dup.dueAt).toBe(advanced.dueAt);
    expect(dup.rrule).toBe('FREQ=WEEKLY;COUNT=4');
    expect(dup.repeatFrom).toBe('due');
    expect(dup.seriesStart).toBe('2026-06-22');
    expect(dup.occurrenceCount).toBe(0);

    // Checklist copied in order and UNCHECKED.
    expect(dup.checklist).toHaveLength(2);
    expect(
      dup.checklist.map((c) => ({ text: c.text, checked: c.checked, checkedAt: c.checkedAt })),
    ).toEqual([
      { text: 'Check burndown', checked: false, checkedAt: null },
      { text: 'Gather notes', checked: false, checkedAt: null },
    ]);
    expect(dup.checklist.every((c) => c.taskId === dup.id)).toBe(true);

    // Reminders copied and pending reminder_jobs created for the duplicate.
    expect(dup.reminders).toHaveLength(2);
    expect(dup.reminders.map((r) => r.offsetMinutes).sort((a, b) => a! - b!)).toEqual([0, 30]);
    const dupJobs = (await queryReminderJobs(dup.id)).filter((j) => j.status === 'pending');
    expect(dupJobs).toHaveLength(2);
    expect(dupJobs.every((j) => j.occurrence_date === '2026-06-22' && j.generation === 1)).toBe(
      true,
    );

    // Subtasks copied in order, all OPEN, with tags, unchecked checklist, and reminders + jobs.
    expect(dup.subtasks).toHaveLength(2);
    const dupSub1 = dup.subtasks[0]!;
    const dupSub2 = dup.subtasks[1]!;
    expect(dupSub1.id).not.toBe(sub1.id);
    expect(dupSub1.parentId).toBe(dup.id);
    expect(dupSub1.listId).toBe(workList.id);
    expect(dupSub1.title).toBe('Prepare slides');
    expect(dupSub1.description).toBe('Include Q2 metrics');
    expect(dupSub1.priority).toBe(3);
    expect(dupSub1.status).toBe('open');
    expect(dupSub1.completedAt).toBeNull();
    expect(dupSub1.dueDate).toBe('2026-06-21');
    expect(dupSub1.tagIds).toEqual([tagSub.id]);
    expect(dupSub1.checklist.map((c) => ({ text: c.text, checked: c.checked }))).toEqual([
      { text: 'Export chart', checked: false },
    ]);
    expect(dupSub1.reminders).toHaveLength(1);
    expect(dupSub1.reminders[0]?.atTime).toBe('08:30:00');
    const dupSub1Jobs = (await queryReminderJobs(dupSub1.id)).filter((j) => j.status === 'pending');
    expect(dupSub1Jobs).toHaveLength(1);
    expect(dupSub1Jobs[0]?.occurrence_date).toBe('2026-06-21');

    expect(dupSub2.id).not.toBe(sub2.id);
    expect(dupSub2.title).toBe('Send invite');
    expect(dupSub2.status).toBe('open');

    // Placement: strictly right after original (first < original < dup < third).
    expect(original.sortKey < dup.sortKey).toBe(true);
    expect(dup.sortKey < third.sortKey).toBe(true);
    const listTasks = tasksResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/lists/${workList.id}/tasks?sort=manual`)).json(),
    );
    expect(listTasks.tasks.map((t) => t.id)).toEqual([first.id, original.id, dup.id, third.id]);

    // Duplicating the LAST task places the copy after it; optional `title` overrides the title.
    const dupLastRes = await apiRequest(alice, 'POST', `/tasks/${third.id}/duplicate`, {
      title: 'Third task (custom)',
    });
    expect(dupLastRes.status).toBe(201);
    const dupLast = taskResponseSchema.parse(await dupLastRes.json());
    expect(dupLast.title).toBe('Third task (custom)');
    expect(third.sortKey < dupLast.sortKey).toBe(true);

    const listTasksAfterLast = tasksResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/lists/${workList.id}/tasks?sort=manual`)).json(),
    );
    expect(listTasksAfterLast.tasks.map((t) => t.id)).toEqual([
      first.id,
      original.id,
      dup.id,
      third.id,
      dupLast.id,
    ]);
  });

  it('duplicates a completed task as open and duplicates a subtask under the same parent right after the original subtask', async () => {
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Parent task',
    });
    const subA = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Subtask A',
      sortKey: 'a0',
      dateKind: 'allday',
      dueDate: '2026-06-15',
      checklist: [{ text: 'Step 1', checked: true }],
      reminders: [{ kind: 'allday', daysBefore: 0, atTime: '09:00' }],
    });
    const subB = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Subtask B',
      sortKey: 'a1',
    });

    // Complete subA before duplicating it -> duplicate must be open!
    const compSubA = await apiRequest(alice, 'POST', `/tasks/${subA.id}/complete`, {
      version: subA.version,
    });
    expect(compSubA.status).toBe(200);

    const dupSubRes = await apiRequest(alice, 'POST', `/tasks/${subA.id}/duplicate`, {});
    expect(dupSubRes.status).toBe(201);
    const dupSub = taskResponseSchema.parse(await dupSubRes.json());
    expect(dupSub.parentId).toBe(parent.id);
    expect(dupSub.listId).toBe(alice.inboxId);
    expect(dupSub.status).toBe('open');
    expect(dupSub.completedAt).toBeNull();
    expect(dupSub.checklist.map((c) => ({ text: c.text, checked: c.checked }))).toEqual([
      { text: 'Step 1', checked: false },
    ]);
    expect((await queryReminderJobs(dupSub.id)).filter((j) => j.status === 'pending')).toHaveLength(
      1,
    );

    const hydratedParent = taskResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/tasks/${parent.id}`)).json(),
    );
    expect(hydratedParent.subtasks.map((s) => s.id)).toEqual([subA.id, dupSub.id, subB.id]);
  });

  it('supports idempotent duplicate retries with client UUIDv7, rejects collisions/mismatches, handles concurrent retries, and isolates foreign IDs', async () => {
    const taskA = await createTaskApi(alice, { listId: alice.inboxId, title: 'Task A' });
    const taskB = await createTaskApi(alice, { listId: alice.inboxId, title: 'Task B' });
    const bobTask = await createTaskApi(bob, { listId: bob.inboxId, title: 'Bob Task' });

    const clientId = uuidv7();

    // First duplicate -> 201
    const firstRes = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/duplicate`, {
      id: clientId.toUpperCase(),
      title: 'Custom copy',
    });
    expect(firstRes.status).toBe(201);
    const first = taskResponseSchema.parse(await firstRes.json());
    expect(first.id).toBe(clientId);
    expect(first.title).toBe('Custom copy');

    // Exact retry (even after editing the duplicate!) -> 200 returning the current task
    const patchDup = await apiRequest(alice, 'PATCH', `/tasks/${first.id}`, {
      version: first.version,
      title: 'Edited after duplicate',
    });
    expect(patchDup.status).toBe(200);
    const retryRes = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/duplicate`, {
      id: clientId,
      title: 'Custom copy',
    });
    expect(retryRes.status).toBe(200);
    const retry = taskResponseSchema.parse(await retryRes.json());
    expect(retry.id).toBe(clientId);
    expect(retry.title).toBe('Edited after duplicate');
    expect(retry.version).toBe(2);

    // Same client ID with different title -> 409 id_conflict
    const mismatchTitle = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/duplicate`, {
      id: clientId,
      title: 'Another title',
    });
    expect(mismatchTitle.status).toBe(409);
    expect(await mismatchTitle.json()).toEqual({ error: 'id_conflict' });

    // Same client ID against a different source task -> 409 id_conflict
    const mismatchSource = await apiRequest(alice, 'POST', `/tasks/${taskB.id}/duplicate`, {
      id: clientId,
      title: 'Custom copy',
    });
    expect(mismatchSource.status).toBe(409);
    expect(await mismatchSource.json()).toEqual({ error: 'id_conflict' });

    // Same client ID as an existing task created via POST /tasks -> 409 id_conflict
    const existingTaskIdCollision = await apiRequest(
      alice,
      'POST',
      `/tasks/${taskA.id}/duplicate`,
      { id: taskA.id },
    );
    expect(existingTaskIdCollision.status).toBe(409);
    expect(await existingTaskIdCollision.json()).toEqual({ error: 'id_conflict' });

    // Retry after duplicate was soft-deleted -> 409 id_conflict
    expect((await apiRequest(alice, 'DELETE', `/tasks/${first.id}`)).status).toBe(200);
    const deletedRetry = await apiRequest(alice, 'POST', `/tasks/${taskA.id}/duplicate`, {
      id: clientId,
      title: 'Custom copy',
    });
    expect(deletedRetry.status).toBe(409);
    expect(await deletedRetry.json()).toEqual({ error: 'id_conflict' });

    // Foreign ID collision (Bob duplicates his own task with Alice's task ID) -> 404 not_found
    const foreignIdRes = await apiRequest(bob, 'POST', `/tasks/${bobTask.id}/duplicate`, {
      id: taskA.id,
    });
    expect(foreignIdRes.status).toBe(404);
    expect(await foreignIdRes.json()).toEqual({ error: 'not_found' });

    // Foreign source task -> 404 not_found
    const foreignSourceRes = await apiRequest(bob, 'POST', `/tasks/${taskA.id}/duplicate`, {});
    expect(foreignSourceRes.status).toBe(404);
    expect(await foreignSourceRes.json()).toEqual({ error: 'not_found' });

    // Concurrent identical retries with the same client UUIDv7 -> one 201 and one 200, same task ID
    const raceId = uuidv7();
    const [p1, p2] = await Promise.all([
      apiRequest(alice, 'POST', `/tasks/${taskB.id}/duplicate`, { id: raceId }),
      apiRequest(alice, 'POST', `/tasks/${taskB.id}/duplicate`, { id: raceId }),
    ]);
    expect([p1.status, p2.status].sort((a, b) => a - b)).toEqual([200, 201]);
    const b1 = taskResponseSchema.parse(await p1.json());
    const b2 = taskResponseSchema.parse(await p2.json());
    expect(b1.id).toBe(raceId);
    expect(b2.id).toBe(raceId);
  });

  it('preserves the 5-reminder and 50-tag limits when duplicating a task at maximum capacity', async () => {
    // Create 51 tags for Alice (50 attached to original + 1 extra to verify limit on duplicate).
    const tagIds: string[] = [];
    for (let i = 0; i < MAX_TAGS_PER_TASK + 1; i += 1) {
      const tag = await createTagApi(alice, `limit-tag-${String(i).padStart(2, '0')}`);
      tagIds.push(tag.id);
    }
    const maxTagIds = tagIds.slice(0, MAX_TAGS_PER_TASK);
    expect(maxTagIds).toHaveLength(50);

    const original = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Max capacity task',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '12:00',
      tagIds: maxTagIds,
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 5 },
        { kind: 'offset', offsetMinutes: 15 },
        { kind: 'offset', offsetMinutes: 30 },
        { kind: 'offset', offsetMinutes: 60 },
      ],
    });
    expect(original.reminders).toHaveLength(MAX_REMINDERS_PER_TASK);
    expect(original.tagIds).toHaveLength(MAX_TAGS_PER_TASK);

    const dupRes = await apiRequest(alice, 'POST', `/tasks/${original.id}/duplicate`, {});
    expect(dupRes.status).toBe(201);
    const dup = taskResponseSchema.parse(await dupRes.json());

    expect(dup.reminders).toHaveLength(MAX_REMINDERS_PER_TASK);
    expect(dup.tagIds).toHaveLength(MAX_TAGS_PER_TASK);
    expect([...dup.tagIds].sort()).toEqual([...maxTagIds].sort());

    const dupJobs = (await queryReminderJobs(dup.id)).filter((j) => j.status === 'pending');
    expect(dupJobs).toHaveLength(MAX_REMINDERS_PER_TASK);

    // Adding a 6th reminder to the duplicate must still be rejected with 400 too_many_reminders.
    const sixthReminder = await apiRequest(alice, 'POST', `/tasks/${dup.id}/reminders`, {
      kind: 'offset',
      offsetMinutes: 120,
    });
    expect(sixthReminder.status).toBe(400);
    expect(await sixthReminder.json()).toEqual({ error: 'too_many_reminders' });

    // Attaching 51 tags to the duplicate must still be rejected with 400 too_many_tags.
    const fiftyFirstTag = await apiRequest(alice, 'PATCH', `/tasks/${dup.id}`, {
      version: dup.version,
      tagIds,
    });
    expect(fiftyFirstTag.status).toBe(400);
    expect(await fiftyFirstTag.json()).toEqual({ error: 'too_many_tags' });
  });

  it('excludes soft-deleted subtasks, checklist items, and reminders when duplicating, and validates auth/CSRF/body', async () => {
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Task with deleted children',
      dateKind: 'datetime',
      dueDate: '2026-06-15',
      dueTime: '12:00',
      checklist: [{ text: 'Keep item' }, { text: 'Delete item' }],
      reminders: [
        { kind: 'offset', offsetMinutes: 10 },
        { kind: 'offset', offsetMinutes: 30 },
      ],
    });
    const keepSub = await createTaskApi(alice, { parentId: parent.id, title: 'Keep subtask' });
    const dropSub = await createTaskApi(alice, { parentId: parent.id, title: 'Delete subtask' });

    const deleteReminder = parent.reminders.find((r) => r.offsetMinutes === 30)!;
    expect(
      (
        await apiRequest(
          alice,
          'DELETE',
          `/tasks/${parent.id}/checklist/${parent.checklist[1]!.id}`,
        )
      ).status,
    ).toBe(200);
    expect(
      (await apiRequest(alice, 'DELETE', `/tasks/${parent.id}/reminders/${deleteReminder.id}`))
        .status,
    ).toBe(200);
    expect((await apiRequest(alice, 'DELETE', `/tasks/${dropSub.id}`)).status).toBe(200);

    const dupRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/duplicate`, {});
    expect(dupRes.status).toBe(201);
    const dup = taskResponseSchema.parse(await dupRes.json());
    expect(dup.checklist.map((c) => c.text)).toEqual(['Keep item']);
    expect(dup.reminders.map((r) => r.offsetMinutes)).toEqual([10]);
    expect(dup.subtasks.map((s) => s.title)).toEqual([keepSub.title]);
    expect((await queryReminderJobs(dup.id)).filter((j) => j.status === 'pending')).toHaveLength(1);

    // Auth, CSRF, and malformed input checks
    expect((await apiRequest(null, 'POST', `/tasks/${parent.id}/duplicate`, {})).status).toBe(401);
    expect(
      (
        await apiRequest(
          alice,
          'POST',
          `/tasks/${parent.id}/duplicate`,
          {},
          {
            origin: 'https://evil.example',
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (await apiRequest(alice, 'POST', `/tasks/${parent.id}/duplicate`, { bogus: true })).status,
    ).toBe(400);
    const badJsonRes = await app.request(`/api/v1/tasks/${parent.id}/duplicate`, {
      method: 'POST',
      headers: {
        cookie: alice.cookie,
        origin: PUBLIC_URL,
        'content-type': 'application/json',
      },
      body: '{bad-json',
    });
    expect(badJsonRes.status).toBe(400);
    expect(await badJsonRes.json()).toEqual({ error: 'invalid_json' });

    // Soft-deleted source task -> 404
    expect((await apiRequest(alice, 'DELETE', `/tasks/${parent.id}`)).status).toBe(200);
    const deletedDup = await apiRequest(alice, 'POST', `/tasks/${parent.id}/duplicate`, {});
    expect(deletedDup.status).toBe(404);
    expect(await deletedDup.json()).toEqual({ error: 'not_found' });
  });

  it('materializes duplicate reminder jobs ONLY for strictly future fire times (M2) and copies completed subtasks as open with unchecked checklist (M3)', async () => {
    // Create task due 2026-06-10 15:00 Madrid (= 13:00Z) at 07:00Z with mixed reminders:
    // - 300 min before -> 08:00Z (> 1 h past at 10:00Z)
    // - 210 min before -> 09:30Z (30 min past at 10:00Z — within 1 h window; must NOT fire!)
    // - 180 min before -> 10:00Z (exact `now`; must NOT fire!)
    // - 60 min before  -> 12:00Z (strictly future)
    // - 0 min before   -> 13:00Z (strictly future)
    currentInstant = Temporal.Instant.from('2026-06-10T07:00:00Z');
    const parent = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Meeting with past and future reminders',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '15:00',
      reminders: [
        { kind: 'offset', offsetMinutes: 300 }, // 08:00Z
        { kind: 'offset', offsetMinutes: 210 }, // 09:30Z
        { kind: 'offset', offsetMinutes: 180 }, // 10:00Z
        { kind: 'offset', offsetMinutes: 60 }, // 12:00Z
        { kind: 'offset', offsetMinutes: 0 }, // 13:00Z
      ],
    });

    // Add a completed subtask (with past & future reminders and checked checklist) and an open subtask.
    const completedSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Completed prep subtask',
      dateKind: 'datetime',
      dueDate: '2026-06-10',
      dueTime: '14:00', // 12:00Z
      checklist: [
        { text: 'Checked step 1', checked: true },
        { text: 'Checked step 2', checked: true },
      ],
      reminders: [
        { kind: 'offset', offsetMinutes: 150 }, // 09:30Z (30 min past at 10:00Z)
        { kind: 'offset', offsetMinutes: 0 }, // 12:00Z (strictly future at 10:00Z)
      ],
    });
    const openSub = await createTaskApi(alice, {
      parentId: parent.id,
      title: 'Open follow-up subtask',
    });

    currentInstant = Temporal.Instant.from('2026-06-10T08:30:00Z');
    const subComp = (await (
      await apiRequest(alice, 'POST', `/tasks/${completedSub.id}/complete`, {
        version: completedSub.version,
      })
    ).json()) as CompleteTaskResponse;
    expect(subComp.task.status).toBe('completed');
    expect(subComp.task.completedAt).toBe('2026-06-10T08:30:00Z');
    expect(subComp.task.completedBy).toBe(alice.id);

    // Duplicate at 10:00Z -> all 5 parent reminder definitions are copied, but ONLY the 2 future
    // reminders (12:00Z and 13:00Z) materialize pending jobs.
    currentInstant = Temporal.Instant.from('2026-06-10T10:00:00Z');
    const dupRes = await apiRequest(alice, 'POST', `/tasks/${parent.id}/duplicate`, {});
    expect(dupRes.status).toBe(201);
    const dup = taskResponseSchema.parse(await dupRes.json());

    expect(dup.reminders).toHaveLength(5);
    const dupParentPending = (await queryReminderJobs(dup.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(dupParentPending.map((j) => j.fire_at.toISOString())).toEqual([
      '2026-06-10T12:00:00.000Z',
      '2026-06-10T13:00:00.000Z',
    ]);

    // Both non-deleted subtasks (including the completed one) are copied as OPEN with unchecked checklist.
    expect(dup.subtasks).toHaveLength(2);
    const dupCompletedSub = dup.subtasks.find((s) => s.title === 'Completed prep subtask')!;
    const dupOpenSub = dup.subtasks.find((s) => s.title === 'Open follow-up subtask')!;
    expect(dupCompletedSub).toBeDefined();
    expect(dupOpenSub).toBeDefined();
    expect(dupOpenSub.id).not.toBe(openSub.id);
    expect(dupOpenSub.status).toBe('open');
    expect(dupCompletedSub.status).toBe('open');
    expect(dupCompletedSub.completedAt).toBeNull();
    expect(dupCompletedSub.completedBy).toBeNull();
    expect(
      dupCompletedSub.checklist.map((c) => ({
        text: c.text,
        checked: c.checked,
        checkedAt: c.checkedAt,
      })),
    ).toEqual([
      { text: 'Checked step 1', checked: false, checkedAt: null },
      { text: 'Checked step 2', checked: false, checkedAt: null },
    ]);
    // Copied subtask keeps both reminder definitions, but ONLY its future reminder (12:00Z) gets a job!
    expect(dupCompletedSub.reminders).toHaveLength(2);
    const dupSubPending = (await queryReminderJobs(dupCompletedSub.id)).filter(
      (j) => j.status === 'pending',
    );
    expect(dupSubPending.map((j) => j.fire_at.toISOString())).toEqual(['2026-06-10T12:00:00.000Z']);

    // Original completed subtask stays completed with its checked checklist untouched.
    const origSubAfter = taskResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/tasks/${completedSub.id}`)).json(),
    );
    expect(origSubAfter.status).toBe('completed');
    expect(origSubAfter.completedAt).toBe('2026-06-10T08:30:00Z');
    expect(origSubAfter.checklist.every((c) => c.checked)).toBe(true);
  });

  it('retries duplicate transaction when a concurrent title+tag PATCH attaches a new active tag after tag lock acquisition (PR45 r2 I2)', async () => {
    const tagA = await createTagApi(alice, 'existing-tag');
    const tagB = await createTagApi(alice, 'concurrent-tag');
    const tagSubNew = await createTagApi(alice, 'concurrent-sub-tag');

    const source = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Before concurrent PATCH',
      tagIds: [tagA.id],
    });
    const sub = await createTaskApi(alice, {
      parentId: source.id,
      title: 'Subtask before PATCH',
    });

    // Interleave a title + tag PATCH on the source task between tag-lock discovery and source-task lock.
    let attempts = 0;
    const { task: dup, created } = await duplicateTask(
      db,
      alice.id,
      source.id,
      {},
      currentInstant,
      {
        afterTagLock: async (attempt) => {
          attempts += 1;
          if (attempt === 0) {
            await updateTask(
              db,
              alice.id,
              source.id,
              {
                version: source.version,
                title: 'After concurrent PATCH',
                tagIds: [tagA.id, tagB.id],
              },
              currentInstant,
            );
            await updateTask(
              db,
              alice.id,
              sub.id,
              {
                version: sub.version,
                title: 'Subtask after PATCH',
                tagIds: [tagSubNew.id],
              },
              currentInstant,
            );
          }
        },
      },
    );

    expect(created).toBe(true);
    expect(attempts).toBe(2);
    expect(dup.title).toBe('After concurrent PATCH');
    expect([...dup.tagIds].sort()).toEqual([tagA.id, tagB.id].sort());
    expect(dup.subtasks).toHaveLength(1);
    expect(dup.subtasks[0]?.title).toBe('Subtask after PATCH');
    expect(dup.subtasks[0]?.tagIds).toEqual([tagSubNew.id]);
  });

  it('authorizes active source write access before resolving client IDs and unique-violation recovery (PR45 r2 I3)', async () => {
    const aliceTask = await createTaskApi(alice, { listId: alice.inboxId, title: 'Alice source' });
    const bobTask = await createTaskApi(bob, { listId: bob.inboxId, title: 'Bob existing ID' });

    // 1. Foreign source + caller's own occupied client ID -> 404 not_found (NEVER 409 id_conflict).
    const foreignSourceOwnId = await apiRequest(bob, 'POST', `/tasks/${aliceTask.id}/duplicate`, {
      id: bobTask.id,
    });
    expect(foreignSourceOwnId.status).toBe(404);
    expect(await foreignSourceOwnId.json()).toEqual({ error: 'not_found' });

    // 2. Nonexistent source + caller's own occupied client ID -> 404 not_found.
    const missingSourceOwnId = await apiRequest(bob, 'POST', `/tasks/${uuidv7()}/duplicate`, {
      id: bobTask.id,
    });
    expect(missingSourceOwnId.status).toBe(404);
    expect(await missingSourceOwnId.json()).toEqual({ error: 'not_found' });

    // 3. Identical retry after source task has been soft-deleted -> 404 not_found (NEVER 200).
    const dupId = uuidv7();
    const firstDup = await apiRequest(alice, 'POST', `/tasks/${aliceTask.id}/duplicate`, {
      id: dupId,
      title: 'Copy before delete',
    });
    expect(firstDup.status).toBe(201);

    expect((await apiRequest(alice, 'DELETE', `/tasks/${aliceTask.id}`)).status).toBe(200);

    const retryAfterSourceDelete = await apiRequest(
      alice,
      'POST',
      `/tasks/${aliceTask.id}/duplicate`,
      { id: dupId, title: 'Copy before delete' },
    );
    expect(retryAfterSourceDelete.status).toBe(404);
    expect(await retryAfterSourceDelete.json()).toEqual({ error: 'not_found' });

    // 4. Unique-violation recovery path (`23505 tasks_pkey`) also authorizes the active source:
    // skip the pre-write lookup so `INSERT` deterministically collides on `tasks_pkey`.
    const aliceTask2 = await createTaskApi(alice, {
      listId: alice.inboxId,
      title: 'Alice source 2',
    });
    const dupId2 = uuidv7();
    const firstDup2 = await apiRequest(alice, 'POST', `/tasks/${aliceTask2.id}/duplicate`, {
      id: dupId2,
    });
    expect(firstDup2.status).toBe(201);

    // 4a. Direct 23505 recovery while source is active -> 200 (created: false).
    const recoveredActive = await duplicateTask(
      db,
      alice.id,
      aliceTask2.id,
      { id: dupId2 },
      currentInstant,
      { skipPreWriteRetryLookup: true },
    );
    expect(recoveredActive.created).toBe(false);
    expect(recoveredActive.task.id).toBe(dupId2);

    // 4b. Direct 23505 recovery when source is soft-deleted right before recovery runs -> 404 not_found.
    let recoveryHookRan = false;
    await expect(
      duplicateTask(db, alice.id, aliceTask2.id, { id: dupId2 }, currentInstant, {
        skipPreWriteRetryLookup: true,
        beforeUniqueViolationRecovery: async () => {
          recoveryHookRan = true;
          await deleteTask(
            db,
            alice.id,
            aliceTask2.id,
            { version: aliceTask2.version },
            currentInstant,
          );
        },
      }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(recoveryHookRan).toBe(true);

    // 4c. Skipping pre-write lookup after the source is already soft-deleted -> 404 not_found.
    await expect(
      duplicateTask(db, alice.id, aliceTask2.id, { id: dupId2 }, currentInstant, {
        skipPreWriteRetryLookup: true,
      }),
    ).rejects.toMatchObject({ status: 404, code: 'not_found' });

    // 5. Read-only viewer on a shared list attempting duplicate with their own occupied ID -> 403 forbidden.
    const sharedList = await createListApi(alice, 'Shared read-only list');
    await sql`
      INSERT INTO list_members (list_id, user_id, role)
      VALUES (${sharedList.id}, ${bob.id}, 'viewer')
    `;
    const sharedTask = await createTaskApi(alice, {
      listId: sharedList.id,
      title: 'Shared viewer task',
    });
    const viewerAttempt = await apiRequest(bob, 'POST', `/tasks/${sharedTask.id}/duplicate`, {
      id: bobTask.id,
    });
    expect(viewerAttempt.status).toBe(403);
    expect(await viewerAttempt.json()).toEqual({ error: 'forbidden' });
  });

  it('places duplicate after a pre-existing sort-key tie group and before the next strictly greater sibling (PR45 r2 M1)', async () => {
    const workList = await createListApi(alice, 'Tied order list');
    const tiedA = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Tied sibling A',
      sortKey: 'a1',
    });
    const tiedB = await createTaskApi(alice, {
      listId: workList.id,
      title: 'Tied sibling B',
      sortKey: 'a1',
    });
    const afterTie = await createTaskApi(alice, {
      listId: workList.id,
      title: 'After tie group',
      sortKey: 'a2',
    });

    const [firstTied, secondTied] = [tiedA, tiedB].sort((x, y) => x.id.localeCompare(y.id)) as [
      TaskDto,
      TaskDto,
    ];

    const dupRes = await apiRequest(alice, 'POST', `/tasks/${firstTied.id}/duplicate`, {
      title: 'Copy of first tied',
    });
    expect(dupRes.status).toBe(201);
    const dup = taskResponseSchema.parse(await dupRes.json());

    expect(dup.sortKey > 'a1').toBe(true);
    expect(dup.sortKey < 'a2').toBe(true);

    const ordered = tasksResponseSchema.parse(
      await (await apiRequest(alice, 'GET', `/lists/${workList.id}/tasks?sort=manual`)).json(),
    );
    expect(ordered.tasks.map((t) => t.id)).toEqual([
      firstTied.id,
      secondTied.id,
      dup.id,
      afterTie.id,
    ]);
  });
});
