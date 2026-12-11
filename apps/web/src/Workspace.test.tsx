import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { App } from './App';
import { initI18n } from './i18n';
import { followSystemColorScheme } from './theme';
import type { TaskDto } from '@brinketask/core';

const listId = '0193b5a0-0000-7000-8000-000000000001';
const taskId = '0193b5a0-0000-7000-8000-000000000002';
const eventId = '0193b5a0-0000-7000-8000-000000000003';
const stamp = '2026-01-01T00:00:00Z';
const task: TaskDto = {
  id: taskId,
  listId,
  parentId: null,
  createdBy: listId,
  title: 'Review draft',
  description: '',
  priority: 0,
  status: 'open',
  completedAt: null,
  completedBy: null,
  sortKey: 'a0',
  dateKind: 'none',
  dueDate: null,
  dueTime: null,
  timeZone: null,
  dueAt: null,
  rrule: null,
  repeatFrom: null,
  seriesStart: null,
  occurrenceCount: 0,
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  checklist: [],
  reminders: [],
  subtasks: [],
};
const event = {
  id: eventId,
  taskId,
  kind: 'completed',
  occurrenceDate: null,
  occurrenceTime: null,
  completedAt: stamp,
  completedBy: listId,
  revertsId: null,
};
const taskPath = '/api/v1/tasks/' + taskId;
const mutations =
  vi.fn<
    (path: string, method: string, body: Record<string, unknown>) => Response | Promise<Response>
  >();
async function workspace(
  rows: TaskDto[] = [task],
  refresh = () => Response.json({ ...task, title: 'Updated draft', version: 2 }),
) {
  const reads: string[] = [];
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (options.method && options.method !== 'GET')
      return mutations(
        path,
        options.method,
        JSON.parse(options.body as string) as Record<string, unknown>,
      );
    reads.push(path);
    if (path === '/api/v1/me')
      return Response.json({
        id: listId,
        email: null,
        displayName: null,
        timeZone: 'UTC',
        locale: 'en',
      });
    if (path === '/api/v1/lists')
      return Response.json({
        lists: [
          {
            id: listId,
            name: 'Inbox',
            kind: 'inbox',
            folderId: null,
            color: null,
            sortKey: 'a0',
            version: 1,
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      });
    if (path === '/api/v1/lists/' + listId + '/tasks') return Response.json({ tasks: rows });
    if (path === taskPath) return refresh();
    throw new Error('Unexpected request');
  });
  render(
    <I18nextProvider i18n={await initI18n()}>
      <App />
    </I18nextProvider>,
  );
  await screen.findByText(rows.length === 1 ? '1 open task' : `${rows.length} open tasks`);
  expect(reads).toEqual(['/api/v1/me', '/api/v1/lists', '/api/v1/lists/' + listId + '/tasks']);
  return reads;
}
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.spyOn(Date, 'now').mockReturnValue(1767225600000);
  mutations.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it('adds exactly one row for two submissions of the same draft', async () => {
  await workspace([]);
  mutations.mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  const input = screen.getByLabelText('Add a task…');
  fireEvent.change(input, { target: { value: 'New draft' } });
  const form = input.closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await screen.findByRole('button', { name: 'New draft' });
  const id = mutations.mock.calls[0]![2].id;
  expect(id).toMatch(/^019b76da-a800-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/tasks', 'POST', { id, listId, title: 'New draft' }],
  ]);
});
it('submits one UUIDv7 create and reuses the body after an uncertain result', async () => {
  await workspace([]);
  mutations
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  const input = screen.getByLabelText('Add a task…');
  fireEvent.change(input, { target: { value: 'New draft' } });
  const form = input.closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await screen.findByText('The request failed. Please try again.');
  expect(mutations).toHaveBeenCalledTimes(1);
  fireEvent.submit(form);
  await screen.findByRole('button', { name: 'New draft' });
  const id = mutations.mock.calls[0]![2].id;
  expect(id).toMatch(/^019b76da-a800-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const body = { title: 'New draft', listId, id };
  expect(mutations.mock.calls).toEqual(Array(2).fill(['/api/v1/tasks', 'POST', body]));
});
it.each([
  [409, 'id_conflict', 'This task ID is already in use.'],
  [400, 'invalid_title', 'Enter a task title.'],
  [400, 'unknown_field', 'Check the task fields'],
  [404, 'not_found', 'This item is no longer available.'],
] as const)(
  'uses a fresh UUIDv7 after a definitive %s %s rejection',
  async (status, error, message) => {
    await workspace([]);
    mutations
      .mockReturnValueOnce(Response.json({ error }, { status }))
      .mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
    const input = screen.getByLabelText('Add a task…');
    fireEvent.change(input, { target: { value: 'New draft' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
    fireEvent.submit(input.closest('form')!);
    await screen.findByText('New draft');
    const ids = mutations.mock.calls.map(([, , body]) => body.id);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toMatch(/^019b76da-a800-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(ids[1]).not.toBe(ids[0]);
    expect(mutations.mock.calls).toEqual(
      ids.map((id) => ['/api/v1/tasks', 'POST', { id, title: 'New draft', listId }]),
    );
  },
);

it('completes and undoes once using the returned completion id', async () => {
  await workspace();
  mutations
    .mockReturnValueOnce(
      Response.json({
        task: { ...task, status: 'completed', version: 2 },
        completion: event,
        seriesEnded: false,
      }),
    )
    .mockReturnValueOnce(
      Response.json({ task: { ...task, version: 3 }, reversion: { ...event, kind: 'reverted' } }),
    );
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(screen.getByRole('checkbox')).toBeEnabled());
  expect(mutations.mock.calls).toEqual([
    [taskPath + '/complete', 'POST', { version: 1 }],
    [taskPath + '/undo', 'POST', { completionId: eventId }],
  ]);
});
const other = { ...task, id: '0193b5a0-0000-7000-8000-000000000004', title: 'Second draft' };

it.each([
  [[task, other], 'Complete Second draft'],
  [[other, task], 'Complete Second draft'],
  [[task], 'Add a task…'],
] as const)(
  'moves focus to the next checkbox, previous checkbox or quick-add',
  async (rows, label) => {
    await workspace([...rows]);
    mutations.mockReturnValueOnce(
      Response.json({
        task: { ...task, status: 'completed', version: 2 },
        completion: event,
        seriesEnded: false,
      }),
    );
    const checkbox = screen.getByLabelText('Complete Review draft');
    checkbox.focus();
    fireEvent.click(checkbox);
    await screen.findByText('Task completed');
    expect(screen.getByLabelText(label)).toHaveFocus();
  },
);

it('pauses the ten-second Undo countdown while hovered or focused', async () => {
  await workspace();
  vi.useFakeTimers();
  try {
    mutations.mockReturnValueOnce(
      Response.json({
        task: { ...task, status: 'completed', version: 2 },
        completion: event,
        seriesEnded: false,
      }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox'));
      await vi.advanceTimersByTimeAsync(0);
    });
    const undo = screen.getByText('Undo');
    const notice = undo.closest('.notice')!;
    await act(() => vi.advanceTimersByTimeAsync(9000));
    fireEvent.mouseEnter(notice);
    await act(() => vi.advanceTimersByTimeAsync(11000));
    expect(undo).toBeInTheDocument();
    undo.focus();
    fireEvent.mouseLeave(notice);
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(undo).toHaveFocus();
    undo.blur();
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(undo).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(undo).not.toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it('preserves an unrelated draft when another task completes', async () => {
  await workspace([task, other]);
  fireEvent.click(screen.getByText(task.title));
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Unsaved title' } });
  mutations.mockReturnValueOnce(
    Response.json({
      task: { ...other, status: 'completed', version: 2 },
      completion: { ...event, taskId: other.id },
      seriesEnded: false,
    }),
  );
  fireEvent.click(screen.getByLabelText('Complete Second draft'));
  await screen.findByText('Task completed');
  expect(screen.getByLabelText('Title')).toHaveValue('Unsaved title');
});

it('keeps the newly selected draft when an earlier delete finishes', async () => {
  await workspace([task, other]);
  fireEvent.click(screen.getByText(task.title));
  const pending = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByText('Delete task'));
  fireEvent.click(screen.getByText(other.title));
  pending.resolve(Response.json({ id: taskId, version: 2, deletedAt: stamp }));
  await screen.findByText('Task deleted');
  expect(screen.getByLabelText('Title')).toHaveValue(other.title);
});

it('scopes Escape to details and returns focus to the most recently opened row', async () => {
  await workspace([task, other]);
  fireEvent.click(screen.getByText(task.title));
  const panel = screen.getByLabelText('Task details');
  const secondRow = screen.getByRole('button', { name: other.title });
  secondRow.focus();
  fireEvent.keyDown(secondRow, { key: 'Escape' });
  expect(panel).toBeInTheDocument();
  fireEvent.click(secondRow);
  expect(screen.getByLabelText('Task details')).toBe(panel);
  const title = screen.getByLabelText('Title');
  title.focus();
  fireEvent.keyDown(title, { key: 'Escape' });
  expect(panel).not.toBeInTheDocument();
  expect(secondRow).toHaveFocus();
});

it('keeps details open while a recurring task advances', async () => {
  const recurring = { ...task, rrule: 'FREQ=DAILY' };
  await workspace([recurring]);
  fireEvent.click(screen.getByText(task.title));
  const panel = screen.getByLabelText('Task details');
  const pending = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByLabelText('Complete Review draft'));
  expect(panel).toBeInTheDocument();
  pending.resolve(
    Response.json({ task: { ...recurring, version: 2 }, completion: event, seriesEnded: false }),
  );
  await screen.findByText('Task completed');
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
});

it('restores an optimistically hidden row on failure', async () => {
  await workspace();
  const pending = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(pending.promise);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.queryByText(task.title)).toBeNull();
  pending.resolve(Response.json({ error: 'failed' }, { status: 500 }));
  await screen.findByRole('button', { name: task.title });
  expect(mutations.mock.calls).toEqual([[taskPath + '/complete', 'POST', { version: 1 }]]);
});
it('refreshes a conflicted edit and displays the authoritative version', async () => {
  const reads = await workspace();
  mutations.mockReturnValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }));
  fireEvent.click(screen.getByRole('button', { name: task.title }));
  const panel = screen.getByLabelText('Task details');
  screen.getByLabelText('Title').focus();
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My draft' } });
  fireEvent.click(screen.getByText('Save changes'));
  expect(await screen.findByDisplayValue('Updated draft')).toHaveFocus();
  expect(screen.getByLabelText('Task details')).toBe(panel);
  expect(screen.getByRole('alert')).toHaveTextContent('This task changed');
  expect(reads.slice(3)).toEqual([taskPath]);
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'PATCH', { version: 1, title: 'My draft', description: '', priority: 0 }],
  ]);
});
it('removes the selected task when its conflict refresh returns not found', async () => {
  const reads = await workspace([task], () =>
    Response.json({ error: 'not_found' }, { status: 404 }),
  );
  mutations.mockReturnValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }));
  fireEvent.click(screen.getByText(task.title));
  fireEvent.click(screen.getByText('Save changes'));
  await screen.findByText('This item is no longer available.');
  expect(reads.slice(3)).toEqual([taskPath]);
  expect(screen.queryByLabelText('Task details')).toBeNull();
  expect(screen.queryByText(task.title)).toBeNull();
});

it('uses the deletion version for restore and reports expiry', async () => {
  await workspace();
  mutations
    .mockReturnValueOnce(Response.json({ id: taskId, version: 2, deletedAt: stamp }))
    .mockReturnValueOnce(Response.json({ error: 'cannot_restore' }, { status: 409 }));
  fireEvent.click(screen.getByText(task.title));
  fireEvent.click(screen.getByText('Delete task'));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await screen.findByText('This task can no longer be restored.');
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'DELETE', { version: 1 }],
    [taskPath + '/restore', 'POST', { version: 2 }],
  ]);
});
it('announces errors in a persistent alert and supports dismissal or timeout', async () => {
  await workspace();
  const alert = screen.getByRole('alert');
  vi.useFakeTimers();
  try {
    mutations.mockRejectedValue(new Error('offline'));
    const fail = async () =>
      act(async () => {
        fireEvent.click(screen.getByRole('checkbox'));
        await vi.advanceTimersByTimeAsync(0);
      });
    await fail();
    expect(alert).toHaveTextContent('The request failed.');
    fireEvent.click(screen.getByText('Dismiss'));
    expect(alert).toBeEmptyDOMElement();
    await fail();
    await act(() => vi.advanceTimersByTimeAsync(10000));
    expect(alert).toBeEmptyDOMElement();
  } finally {
    vi.useRealTimers();
  }
});

it('returns to sign-in after session expiry', async () => {
  await workspace();
  mutations.mockReturnValueOnce(new Response(null, { status: 401 }));
  fireEvent.click(screen.getByRole('checkbox'));
  await screen.findByRole('link', { name: 'Sign in' });
});
it('persists a manual theme across initialization', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  await workspace();
  fireEvent.change(screen.getByLabelText('Appearance'), { target: { value: 'dark' } });
  document.documentElement.classList.remove('dark');
  const stop = followSystemColorScheme();
  expect(document.documentElement).toHaveClass('dark');
  stop();
  document.documentElement.classList.remove('dark');
});
it('resolves all static and parameterized translation keys used by the shell', async () => {
  const sources = import.meta.glob('./{App,Workspace,TaskList,Detail,Notices}.tsx', {
    query: '?raw',
    import: 'default',
    eager: true,
  });
  const keys = Object.values(sources).flatMap((source) =>
    Array.from(String(source).matchAll(/\bt\('([^']+)'/g), (match) => match[1]!),
  );
  keys.push(
    ...['system', 'dark', 'light'].map((k) => 'shell.' + k),
    ...['0', '1', '3', '5'].map((k) => 'priority.p' + k),
    ...[
      'failed',
      'id_conflict',
      'invalid_title',
      'title_too_long',
      'description_too_long',
      'invalid_priority',
      'invalid_date',
      'validation',
      'not_found',
      'version_conflict',
      'unauthenticated',
      'cannot_restore',
      'cannot_undo',
    ].map((k) => 'errors.' + k),
  );
  expect(Object.keys(sources)).toHaveLength(5);
  const i18n = await initI18n();
  expect(keys.filter((key) => !i18n.exists(key))).toEqual([]);
});
