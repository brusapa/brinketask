import {
  completeTaskInputSchema,
  createChecklistItemInputSchema,
  createReminderInputSchema,
  createTaskInputSchema,
  DEFAULT_COMPLETED_LIMIT,
  duplicateTaskInputSchema,
  MAX_COMPLETED_LIMIT,
  meInputSchema,
  reopenTaskInputSchema,
  reorderChecklistInputSchema,
  restoreTaskInputSchema,
  searchQueryInputSchema,
  skipTaskInputSchema,
  snoozeReminderInputSchema,
  taskSortModeSchema,
  undoTaskInputSchema,
  updateChecklistItemInputSchema,
  updateReminderInputSchema,
  updateTaskInputSchema,
  uuidSchema,
  versionSchema,
  type SearchQueryInput,
  type TaskSortMode,
} from '@brinketask/core';
import { Hono, type Context } from 'hono';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import type { AppEnv } from '../http/env.js';
import type { Logger } from '../logger.js';
import type { InstantClock } from './clock.js';
import { ApiError, badRequest } from './errors.js';
import {
  completeTask,
  createChecklistItem,
  createReminder,
  createTask,
  deleteChecklistItem,
  deleteReminder,
  deleteTask,
  duplicateTask,
  getTaskById,
  listOpenTasksInList,
  listUserLists,
  reopenTask,
  reorderChecklistItems,
  restoreTask,
  skipTask,
  snoozeReminder,
  undoTaskCompletion,
  updateChecklistItem,
  updateReminder,
  updateTask,
  updateUserProfile,
} from './service.js';
import { getSidebarCounts } from './counts.js';
import { searchTasks } from './search.js';
import {
  listCompletedView,
  listNext7View,
  listTagTasks,
  listTodayView,
  listTomorrowView,
} from './views.js';

export interface TaskRoutesDeps {
  readonly db: Db;
  readonly now: InstantClock;
  readonly logger?: Logger | undefined;
}

export function requireUserId(c: Context<AppEnv>): string {
  const session = c.get('session');
  if (!session) {
    throw new ApiError(401, 'unauthenticated');
  }
  return session.user.id;
}

export function parseUuidParam(raw: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest('invalid_uuid');
  }
  return parsed.data;
}

export async function parseJsonBody<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('invalid_json');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw badRequest(first?.message ?? 'invalid_request');
  }
  return parsed.data;
}

async function parseOptionalJsonBody<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> {
  const text = await c.req.text();
  let raw: unknown;
  if (text.trim() === '') {
    raw = {};
  } else {
    try {
      raw = JSON.parse(text);
    } catch {
      throw badRequest('invalid_json');
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw badRequest(first?.message ?? 'invalid_request');
  }
  return parsed.data;
}

async function parseOptionalDeleteVersionParam(
  c: Context<AppEnv>,
  field: 'version' | 'taskVersion',
): Promise<number | undefined> {
  const queryVersion = c.req.query(field);
  if (queryVersion !== undefined) {
    if (!/^\d+$/.test(queryVersion)) {
      throw badRequest('invalid_version');
    }
    const parsed = versionSchema.safeParse(Number(queryVersion));
    if (!parsed.success) throw badRequest('invalid_version');
    return parsed.data;
  }
  const contentLength = c.req.header('content-length');
  const contentType = c.req.header('content-type') ?? '';
  if (
    (contentLength !== undefined && contentLength !== '0') ||
    contentType.includes('application/json')
  ) {
    const text = await c.req.text();
    if (text.trim() === '') return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw badRequest('invalid_json');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw badRequest('invalid_request');
    }
    const keys = Object.keys(raw);
    if (keys.length === 0) return undefined;
    if (keys.length > 1 || !Object.hasOwn(raw, field)) {
      throw badRequest('unknown_field');
    }
    const parsed = versionSchema.safeParse((raw as Record<string, unknown>)[field]);
    if (!parsed.success) throw badRequest('invalid_version');
    return parsed.data;
  }
  return undefined;
}

export async function parseOptionalDeleteVersion(c: Context<AppEnv>): Promise<number | undefined> {
  return parseOptionalDeleteVersionParam(c, 'version');
}

export async function parseOptionalDeleteTaskVersion(
  c: Context<AppEnv>,
): Promise<number | undefined> {
  return parseOptionalDeleteVersionParam(c, 'taskVersion');
}

export function parseSortQuery(c: Context<AppEnv>): TaskSortMode {
  const raw = c.req.query('sort');
  if (raw === undefined) return 'manual';
  const parsed = taskSortModeSchema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'invalid_sort');
  }
  return parsed.data;
}

function parseCompletedQuery(c: Context<AppEnv>): {
  readonly cursor: string | undefined;
  readonly limit: number;
} {
  const rawCursor = c.req.query('cursor');
  const cursor = rawCursor !== undefined && rawCursor !== '' ? rawCursor : undefined;

  const rawLimit = c.req.query('limit');
  if (rawLimit === undefined || rawLimit === '') {
    return { cursor, limit: DEFAULT_COMPLETED_LIMIT };
  }
  if (!/^\d+$/.test(rawLimit)) {
    throw badRequest('invalid_limit');
  }
  const parsedLimit = Number.parseInt(rawLimit, 10);
  if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_COMPLETED_LIMIT) {
    throw badRequest('invalid_limit');
  }
  return { cursor, limit: parsedLimit };
}

function parseSearchQuery(c: Context<AppEnv>): SearchQueryInput {
  const raw: Record<string, unknown> = {};
  for (const [key, value] of new URL(c.req.url).searchParams.entries()) {
    const nextValue = Object.hasOwn(raw, key)
      ? Array.isArray(raw[key])
        ? [...(raw[key] as string[]), value]
        : [raw[key], value]
      : value;
    Object.defineProperty(raw, key, {
      value: nextValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  if (!Object.hasOwn(raw, 'q')) {
    raw.q = '';
  }

  if (Object.hasOwn(raw, 'limit') && typeof raw.limit === 'string' && /^\d+$/.test(raw.limit)) {
    raw.limit = Number.parseInt(raw.limit, 10);
  }

  const parsed = searchQueryInputSchema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest(parsed.error.issues[0]?.message ?? 'invalid_search_query');
  }
  return parsed.data;
}

export function createTaskApiRoutes({ db, now, logger }: TaskRoutesDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // --- Profile ---

  router.patch('/me', async (c) => {
    const userId = requireUserId(c);
    const input = await parseJsonBody(c, meInputSchema);
    const updated = await updateUserProfile(db, userId, input, now(), logger);
    return c.json(updated, 200);
  });

  // --- Lists ---

  router.get('/lists', async (c) => {
    const userId = requireUserId(c);
    const result = await listUserLists(db, userId);
    return c.json({ lists: result }, 200);
  });

  router.get('/lists/:id/tasks', async (c) => {
    const userId = requireUserId(c);
    const listId = parseUuidParam(c.req.param('id'));
    const sort = parseSortQuery(c);
    const result = await listOpenTasksInList(db, userId, listId, sort, logger);
    return c.json({ tasks: result }, 200);
  });

  // --- Smart list & tag views ---

  router.get('/counts', async (c) => {
    const userId = requireUserId(c);
    const result = await getSidebarCounts(db, userId, now(), logger);
    return c.json(result, 200);
  });

  router.get('/views/today', async (c) => {
    const userId = requireUserId(c);
    const sort = parseSortQuery(c);
    const result = await listTodayView(db, userId, now(), sort, logger);
    return c.json(result, 200);
  });

  router.get('/views/tomorrow', async (c) => {
    const userId = requireUserId(c);
    const sort = parseSortQuery(c);
    const result = await listTomorrowView(db, userId, now(), sort, logger);
    return c.json(result, 200);
  });

  router.get('/views/next7', async (c) => {
    const userId = requireUserId(c);
    const sort = parseSortQuery(c);
    const result = await listNext7View(db, userId, now(), sort, logger);
    return c.json(result, 200);
  });

  router.get('/views/completed', async (c) => {
    const userId = requireUserId(c);
    const { cursor, limit } = parseCompletedQuery(c);
    const result = await listCompletedView(db, userId, { cursor, limit });
    return c.json(result, 200);
  });

  router.get('/tags/:id/tasks', async (c) => {
    const userId = requireUserId(c);
    const tagId = parseUuidParam(c.req.param('id'));
    const sort = parseSortQuery(c);
    const result = await listTagTasks(db, userId, tagId, sort, logger);
    return c.json(result, 200);
  });

  // --- Search ---

  router.get('/search', async (c) => {
    const userId = requireUserId(c);
    const query = parseSearchQuery(c);
    const result = await searchTasks(db, userId, query);
    return c.json(result, 200);
  });

  // --- Tasks ---

  router.post('/tasks', async (c) => {
    const userId = requireUserId(c);
    const input = await parseJsonBody(c, createTaskInputSchema);
    const { task, created } = await createTask(db, userId, input, now());
    return c.json(task, created ? 201 : 200);
  });

  router.get('/tasks/:id', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const task = await getTaskById(db, userId, taskId);
    return c.json(task, 200);
  });

  router.patch('/tasks/:id', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, updateTaskInputSchema);
    const task = await updateTask(db, userId, taskId, input, now());
    return c.json(task, 200);
  });

  router.delete('/tasks/:id', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const version = await parseOptionalDeleteVersion(c);
    const deleted = await deleteTask(db, userId, taskId, { version }, now());
    return c.json(deleted, 200);
  });

  router.post('/tasks/:id/complete', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, completeTaskInputSchema);
    const result = await completeTask(db, userId, taskId, input, now());
    return c.json(result, 200);
  });

  router.post('/tasks/:id/skip', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, skipTaskInputSchema);
    const result = await skipTask(db, userId, taskId, input, now());
    return c.json(result, 200);
  });

  router.post('/tasks/:id/undo', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, undoTaskInputSchema);
    const result = await undoTaskCompletion(db, userId, taskId, input, now());
    return c.json(result, 200);
  });

  router.post('/tasks/:id/restore', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, restoreTaskInputSchema);
    const task = await restoreTask(db, userId, taskId, input, now());
    return c.json(task, 200);
  });

  router.post('/tasks/:id/reopen', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, reopenTaskInputSchema);
    const task = await reopenTask(db, userId, taskId, input, now());
    return c.json(task, 200);
  });

  router.post('/tasks/:id/duplicate', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseOptionalJsonBody(c, duplicateTaskInputSchema);
    const { task, created } = await duplicateTask(db, userId, taskId, input, now());
    return c.json(task, created ? 201 : 200);
  });

  // --- Checklist items ---

  router.post('/tasks/:id/checklist', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, createChecklistItemInputSchema);
    const { item, taskVersion, created } = await createChecklistItem(
      db,
      userId,
      taskId,
      input,
      now(),
    );
    return c.json({ item, taskVersion }, created ? 201 : 200);
  });

  router.post('/tasks/:id/checklist/reorder', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, reorderChecklistInputSchema);
    const result = await reorderChecklistItems(db, userId, taskId, input, now());
    return c.json(result, 200);
  });

  router.patch('/tasks/:id/checklist/:itemId', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const itemId = parseUuidParam(c.req.param('itemId'));
    const input = await parseJsonBody(c, updateChecklistItemInputSchema);
    const result = await updateChecklistItem(db, userId, taskId, itemId, input, now());
    return c.json(result, 200);
  });

  router.delete('/tasks/:id/checklist/:itemId', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const itemId = parseUuidParam(c.req.param('itemId'));
    const taskVersion = await parseOptionalDeleteTaskVersion(c);
    const result = await deleteChecklistItem(db, userId, taskId, itemId, { taskVersion }, now());
    return c.json(result, 200);
  });

  // --- Reminders ---

  router.post('/tasks/:id/reminders', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const input = await parseJsonBody(c, createReminderInputSchema);
    const { reminder, taskVersion, created } = await createReminder(
      db,
      userId,
      taskId,
      input,
      now(),
    );
    return c.json({ reminder, taskVersion }, created ? 201 : 200);
  });

  router.patch('/tasks/:id/reminders/:reminderId', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const reminderId = parseUuidParam(c.req.param('reminderId'));
    const input = await parseJsonBody(c, updateReminderInputSchema);
    const result = await updateReminder(db, userId, taskId, reminderId, input, now());
    return c.json(result, 200);
  });

  router.delete('/tasks/:id/reminders/:reminderId', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const reminderId = parseUuidParam(c.req.param('reminderId'));
    const taskVersion = await parseOptionalDeleteTaskVersion(c);
    const result = await deleteReminder(db, userId, taskId, reminderId, { taskVersion }, now());
    return c.json(result, 200);
  });

  router.post('/tasks/:id/reminders/:reminderId/snooze', async (c) => {
    const userId = requireUserId(c);
    const taskId = parseUuidParam(c.req.param('id'));
    const reminderId = parseUuidParam(c.req.param('reminderId'));
    const input = await parseJsonBody(c, snoozeReminderInputSchema);
    const result = await snoozeReminder(db, userId, taskId, reminderId, input, now());
    return c.json(result, 200);
  });

  return router;
}
