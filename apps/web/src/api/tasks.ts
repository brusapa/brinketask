import {
  countsResponseSchema,
  listsResponseSchema,
  tasksResponseSchema,
  taskResponseSchema,
  completeTaskResponseSchema,
  undoTaskResponseSchema,
  deleteTaskResponseSchema,
  snoozeReminderResponseSchema,
  type CreateTaskInput,
  type TaskDto,
  type SnoozePreset,
  type TaskSortMode,
  type UpdateTaskInput,
} from '@brinketask/core';

export type ErrorKind =
  | 'version_conflict'
  | 'unauthenticated'
  | 'not_found'
  | 'validation'
  | 'id_conflict'
  | 'invalid_title'
  | 'title_too_long'
  | 'description_too_long'
  | 'invalid_priority'
  | 'invalid_date'
  | 'cannot_restore'
  | 'cannot_undo'
  | 'already_handled'
  | 'not_fired'
  | 'stale_occurrence'
  | 'incompatible_reminder_kind'
  | 'too_many_reminders'
  | 'recurrence_exhausted'
  | 'invalid_rrule'
  | 'failed';
export class ApiError extends Error {
  constructor(
    readonly kind: ErrorKind,
    readonly status: number,
    readonly code: string = kind,
  ) {
    super(code);
  }
}

export function isDefinitiveCreateFailure(error: unknown) {
  return (
    error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408
  );
}

export async function request<T>(
  path: string,
  schema: { parse(value: unknown): T },
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
) {
  const response = await fetch('/api/v1' + path, {
    method,
    ...(signal && { signal }),
    credentials: 'same-origin',
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    const { status } = response;
    const payload: unknown = await response.json().catch(() => null);
    const code =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof payload.error === 'string'
        ? payload.error
        : undefined;
    if (status === 401) throw new ApiError('unauthenticated', status, code);
    if (status === 404) throw new ApiError('not_found', status, code);
    if (
      status === 409 &&
      (code === 'id_conflict' ||
        code === 'version_conflict' ||
        code === 'already_handled' ||
        code === 'not_fired' ||
        code === 'stale_occurrence' ||
        code === 'cannot_restore' ||
        code === 'cannot_undo')
    )
      throw new ApiError(code, status);
    if (status === 400) {
      switch (code) {
        case 'incompatible_reminder_kind':
        case 'too_many_reminders':
          throw new ApiError(code, status);
        case 'invalid_rrule_for_completion_mode':
        case 'invalid_recurrence':
          throw new ApiError('invalid_rrule', status);
        case 'recurrence_exhausted':
        case 'invalid_rrule':
        case 'invalid_title':
        case 'title_too_long':
        case 'description_too_long':
        case 'invalid_priority':
        case 'invalid_date':
          throw new ApiError(code, status);
        default:
          throw new ApiError('validation', status, code);
      }
    }
    throw new ApiError('failed', status, code);
  }
  return schema.parse(await response.json());
}
export const lists = () => request('/lists', listsResponseSchema);
export const counts = (signal?: AbortSignal) =>
  request('/counts', countsResponseSchema, 'GET', undefined, signal);
export const tasks = (id: string, sort: TaskSortMode = 'manual') =>
  request(
    '/lists/' + id + '/tasks' + (sort === 'manual' ? '' : '?sort=' + sort),
    tasksResponseSchema,
  );
const path = (id: string) => '/tasks/' + id;
export const get = (id: string) => request(path(id), taskResponseSchema);
export type CreateDraft = { title: string; listId: string } & Partial<
  Pick<CreateTaskInput, 'tagIds' | 'priority' | 'dateKind' | 'dueDate' | 'dueTime' | 'timeZone'>
>;
export const create = (
  body: (CreateDraft | { parentId: string; title: string }) & { id: string },
) => request('/tasks', taskResponseSchema, 'POST', body);
export const patch = (id: string, body: UpdateTaskInput) =>
  request(path(id), taskResponseSchema, 'PATCH', body);
export const remove = (id: string, version: number) =>
  request(path(id), deleteTaskResponseSchema, 'DELETE', { version });
export const restore = (id: string, version: number) =>
  request(path(id) + '/restore', taskResponseSchema, 'POST', { version });
export const complete = (id: string, version: number, completeSubtasks?: boolean) =>
  request(path(id) + '/complete', completeTaskResponseSchema, 'POST', {
    version,
    completeSubtasks,
  });
export const skip = (id: string, version: number) =>
  request(path(id) + '/skip', completeTaskResponseSchema, 'POST', { version });
export const snooze = (id: string, reminderId: string, preset: SnoozePreset) =>
  request(path(id) + '/reminders/' + reminderId + '/snooze', snoozeReminderResponseSchema, 'POST', {
    preset,
  });
export const undo = (id: string, completionId: string) =>
  request(path(id) + '/undo', undoTaskResponseSchema, 'POST', { completionId });

// UUIDv7 uses 48 timestamp bits followed by the version, variant and random bits.
export function newTaskId() {
  const random = crypto.randomUUID();
  const time = Date.now().toString(16).padStart(12, '0');
  return time.slice(0, 8) + '-' + time.slice(8) + '-7' + random.slice(15);
}

export const reopen = (id: string, version: number) =>
  request(path(id) + '/reopen', taskResponseSchema, 'POST', { version });

export async function checklist(
  task: TaskDto,
  suffix: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body: Record<string, unknown>,
) {
  await request(path(task.id) + '/checklist' + suffix, { parse: () => undefined }, method, {
    ...body,
    taskVersion: task.version,
  });
}

export const duplicate = (id: string, copyId: string) =>
  request(path(id) + '/duplicate', taskResponseSchema, 'POST', { id: copyId });
