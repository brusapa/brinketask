import {
  listsResponseSchema,
  tasksResponseSchema,
  taskResponseSchema,
  completeTaskResponseSchema,
  undoTaskResponseSchema,
  deleteTaskResponseSchema,
  type UpdateTaskInput,
} from '@brinketask/core';

export type ErrorKind =
  | 'version_conflict'
  | 'unauthenticated'
  | 'not_found'
  | 'validation'
  | 'cannot_restore'
  | 'cannot_undo'
  | 'failed';
export class ApiError extends Error {
  constructor(readonly kind: ErrorKind) {
    super(kind);
  }
}

async function request<T>(
  path: string,
  schema: { parse(value: unknown): T },
  method = 'GET',
  body?: unknown,
) {
  const response = await fetch('/api/v1' + path, {
    method,
    credentials: 'same-origin',
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    if (response.status === 401) throw new ApiError('unauthenticated');
    if (response.status === 404) throw new ApiError('not_found');
    if (response.status === 400) throw new ApiError('validation');
    const payload: unknown = await response.json().catch(() => null);
    const code = payload && typeof payload === 'object' && 'error' in payload && payload.error;
    if (code === 'version_conflict' || code === 'cannot_restore' || code === 'cannot_undo')
      throw new ApiError(code);
    throw new ApiError('failed');
  }
  return schema.parse(await response.json());
}
export const lists = () => request('/lists', listsResponseSchema);
export const tasks = (id: string) => request('/lists/' + id + '/tasks', tasksResponseSchema);
const path = (id: string) => '/tasks/' + id;
export const get = (id: string) => request(path(id), taskResponseSchema);
export const create = (body: { id: string; listId: string; title: string }) =>
  request('/tasks', taskResponseSchema, 'POST', body);
export const patch = (id: string, body: UpdateTaskInput) =>
  request(path(id), taskResponseSchema, 'PATCH', body);
export const remove = (id: string, version: number) =>
  request(path(id), deleteTaskResponseSchema, 'DELETE', { version });
export const restore = (id: string, version: number) =>
  request(path(id) + '/restore', taskResponseSchema, 'POST', { version });
export const complete = (id: string, version: number) =>
  request(path(id) + '/complete', completeTaskResponseSchema, 'POST', { version });
export const undo = (id: string, completionId: string) =>
  request(path(id) + '/undo', undoTaskResponseSchema, 'POST', { completionId });

// UUIDv7 uses 48 timestamp bits followed by the version, variant and random bits.
export function newTaskId() {
  const random = crypto.randomUUID();
  const time = Date.now().toString(16).padStart(12, '0');
  return time.slice(0, 8) + '-' + time.slice(8) + '-7' + random.slice(15);
}
