import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nextProvider } from 'react-i18next';
import { reorderPlan } from './task-order';
import { App } from './App';
import { TaskActions } from './TaskActions';
import { initI18n } from './i18n';
import { relativeDue } from './view-format';
import { emptyReport } from './notification-report.test-data';
import { followSystemColorScheme } from './theme';
import * as push from './push';
import { useSchedule } from './useSchedule';
import { type Me, type TaskDto } from '@brinketask/core';

const listId = '0193b5a0-0000-7000-8000-000000000001';
const taskId = '0193b5a0-0000-7000-8000-000000000002';
const eventId = '0193b5a0-0000-7000-8000-000000000003';
const profileId = '0193b5a0-0000-7000-8000-000000000005';
const stamp = '2026-01-01T00:00:00Z';
const profile: Me = {
  id: profileId,
  email: null,
  displayName: null,
  timeZone: 'UTC',
  locale: 'en',
  weekStart: 1,
  dateFormat: 'dd/MM/yyyy',
  timeFormat24h: true,
  defaultAlldayReminderTime: '06:00',
  theme: 'system',
  version: 1,
};
const inbox = {
  id: listId,
  name: 'Inbox',
  kind: 'inbox',
  folderId: null,
  color: null,
  sortKey: 'a0',
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
};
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
  tagIds: [],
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
  withOrganization = false,
  readOverride?: (path: string) => Response | Promise<Response> | undefined,
) {
  const reads: string[] = [];
  vi.stubGlobal('fetch', async (path: string, options: RequestInit) => {
    if (options.method && options.method !== 'GET')
      return mutations(
        path,
        options.method,
        JSON.parse(options.body as string) as Record<string, unknown>,
      );
    if (path === '/api/v1/counts')
      return (
        readOverride?.(path) ??
        Response.json({
          smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
          lists: {},
          tags: {},
        })
      );
    reads.push(path);
    const override = readOverride?.(path);
    if (override) return override;
    if (path === '/api/v1/me') return Response.json(profile);
    if (path === '/api/v1/folders')
      return Response.json({
        folders: withOrganization
          ? [
              {
                id: listId,
                name: 'Projects',
                sortKey: 'a0',
                version: 1,
                createdAt: stamp,
                updatedAt: stamp,
              },
            ]
          : [],
      });
    if (path === '/api/v1/tags')
      return Promise.resolve(
        Response.json({
          tags: withOrganization
            ? [
                {
                  id: eventId,
                  name: 'Planning',
                  color: null,
                  version: 1,
                  createdAt: stamp,
                  updatedAt: stamp,
                },
              ]
            : [],
        }),
      );
    if (path === '/api/v1/lists')
      return Response.json({
        lists: [
          inbox,
          ...(withOrganization
            ? [
                {
                  id: eventId,
                  name: 'Roadmap',
                  kind: 'normal',
                  folderId: listId,
                  color: null,
                  sortKey: 'a1',
                  version: 1,
                  createdAt: stamp,
                  updatedAt: stamp,
                },
              ]
            : []),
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
  if (location.pathname.startsWith('/tasks/')) {
    const found = rows.length > 0;
    if (found) expect(await screen.findByLabelText('Title')).toHaveValue(task.title);
    else await screen.findByText('Task not found.');
    expect(reads).toEqual([
      '/api/v1/me',
      '/api/v1/lists',
      '/api/v1/folders',
      '/api/v1/tags',
      taskPath,
      ...(found ? ['/api/v1/lists/' + listId + '/tasks'] : []),
    ]);
    return reads;
  }
  await screen.findByText(rows.length === 1 ? '1 open task' : `${rows.length} open tasks`);
  expect(reads).toEqual([
    '/api/v1/me',
    '/api/v1/lists',
    '/api/v1/folders',
    '/api/v1/tags',
    '/api/v1/lists/' + listId + '/tasks',
  ]);
  return reads;
}
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
    },
  );
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.spyOn(Temporal.Now, 'instant').mockReturnValue(Temporal.Instant.from(stamp));
  vi.spyOn(Date, 'now').mockReturnValue(1767225600000);
  mutations.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  history.replaceState(null, '', '/');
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

it('creates from resolved chips in the profile zone and preserves unknown shortcuts', async () => {
  vi.spyOn(Temporal.Now, 'instant').mockReturnValue(Temporal.Instant.from('2026-12-13T23:30Z'));
  await workspace([], undefined, true, (path) =>
    path.endsWith('/lists')
      ? Response.json({
          lists: [inbox, { ...inbox, kind: 'normal', id: profileId, name: 'Roadmap' }],
        })
      : path.endsWith('/me')
        ? Response.json({
            id: profileId,
            displayName: null,
            email: null,
            timeZone: 'Europe/Madrid',
            locale: 'en',
            weekStart: 1,
            dateFormat: 'dd/MM/yyyy',
            timeFormat24h: true,
            defaultAlldayReminderTime: '06:00',
            theme: 'system',
            version: 1,
          })
        : undefined,
  );
  const input = screen.getByLabelText('Add a task…');
  fireEvent.change(input, {
    target: { value: 'Meet #planning ^roadmap !high today 9am #unknown ^missing' },
  });
  for (const name of [
    'Remove tag Planning',
    'Remove list Roadmap',
    'Remove priority High',
    new RegExp('Remove due date 14/12/2026.*09:00'),
  ]) {
    expect(screen.getByRole('button', { name })).toBeVisible();
  }
  mutations
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  fireEvent.submit(input.closest('form')!);
  await screen.findByText('The request failed. Please try again.');
  fireEvent.submit(input.closest('form')!);
  await waitFor(() => expect(input).toHaveValue(''));
  expect(mutations.mock.calls).toHaveLength(2);
  expect(mutations.mock.calls[0]).toEqual(mutations.mock.calls[1]);
  expect(mutations.mock.calls.slice(1)).toEqual([
    [
      '/api/v1/tasks',
      'POST',
      {
        id: expect.any(String) as unknown,
        listId: profileId,
        title: 'Meet #unknown ^missing',
        tagIds: [eventId],
        priority: 5,
        dateKind: 'datetime',
        dueDate: '2026-12-14',
        dueTime: '09:00',
        timeZone: null,
      },
    ],
  ]);
  expect(screen.queryByText('Meet #unknown ^missing')).toBeNull();
});

it('restores dismissed text and scopes date dismissals to each input revision', async () => {
  vi.spyOn(Temporal.Now, 'instant').mockReturnValue(Temporal.Instant.from('2026-12-14T12:00Z'));
  await workspace([]);
  const input = screen.getByLabelText('Add a task…');
  const form = input.closest('form')!;
  fireEvent.change(input, { target: { value: 'Meet monday' } });
  fireEvent.click(screen.getByRole('button', { name: 'Remove due date 21/12/2026' }));
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'Meet monday after lunch' } });
  expect(screen.queryByRole('button', { name: /Remove due date/ })).toBeNull();
  mutations.mockRejectedValueOnce(new Error('offline'));
  fireEvent.submit(form);
  await screen.findByText('The request failed. Please try again.');
  expect(mutations.mock.calls[0]?.[2]).toEqual({
    id: expect.any(String) as unknown,
    listId,
    title: 'Meet monday after lunch',
  });
  fireEvent.change(input, { target: { value: 'Meet friday' } });
  expect(screen.getByRole('button', { name: 'Remove due date 18/12/2026' })).toBeVisible();
  mutations.mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  fireEvent.submit(form);
  await waitFor(() => expect(input).toHaveValue(''));
  expect(mutations.mock.calls[1]?.[2]).toEqual({
    id: expect.any(String) as unknown,
    listId,
    title: 'Meet',
    dateKind: 'allday',
    dueDate: '2026-12-18',
  });
});

it('rejects a token-only title and allocates a fresh retry ID when only priority changes', async () => {
  await workspace([]);
  const input = screen.getByLabelText('Add a task…');
  const form = input.closest('form')!;
  fireEvent.change(input, { target: { value: '!high' } });
  fireEvent.submit(form);
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a task title.');
  expect(mutations).not.toHaveBeenCalled();
  mutations
    .mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  fireEvent.change(input, { target: { value: 'Meet !high' } });
  fireEvent.submit(form);
  await screen.findByText('The request failed. Please try again.');
  fireEvent.change(input, { target: { value: 'Meet !low' } });
  fireEvent.submit(form);
  await waitFor(() => expect(input).toHaveValue(''));
  const bodies = mutations.mock.calls.map(([, , body]) => body);
  expect(bodies).toEqual(
    [5, 1].map((priority) => ({
      id: expect.any(String) as unknown,
      title: 'Meet',
      listId,
      priority,
    })),
  );
  expect(bodies[0]?.id).not.toBe(bodies[1]?.id);
});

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
  expect(reads.slice(5)).toEqual([taskPath]);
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
  expect(reads.slice(5)).toEqual([taskPath]);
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
  clickButton('Dark');
  document.documentElement.classList.remove('dark');
  const stop = followSystemColorScheme();
  expect(document.documentElement).toHaveClass('dark');
  stop();
  document.documentElement.classList.remove('dark');
});
const dated: TaskDto = { ...task, dateKind: 'allday', dueDate: '2026-01-01' };
const repeating: TaskDto = {
  ...dated,
  rrule: 'FREQ=DAILY',
  repeatFrom: 'due',
  seriesStart: dated.dueDate,
};
const reminder: TaskDto['reminders'][number] = {
  id: eventId,
  taskId,
  version: 1,
  createdAt: stamp,
  updatedAt: stamp,
  triggerType: 'time',
  kind: 'allday',
  offsetMinutes: null,
  daysBefore: 1,
  atTime: '06:00',
};
const basePatch = { version: 1, title: task.title, priority: 0, description: '' };
async function openEditor(row = dated) {
  const reads = await workspace([row]);
  fireEvent.click(screen.getByRole('button', { name: new RegExp('^' + task.title) }));
  return reads;
}
function changeField(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name, { exact: true }), { target: { value } });
}
function clickButton(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}
async function expectPatch(fields: Record<string, unknown>) {
  mutations.mockReturnValueOnce(Response.json({ ...dated, version: 2 }));
  clickButton('Save changes');
  await waitFor(() =>
    expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { ...basePatch, ...fields }]]),
  );
}
it.each([
  ['daily', 'FREQ=DAILY', 'Every day'],
  [
    'weekdays',
    'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
    'Every week on Monday, Tuesday, Wednesday, Thursday, and Friday',
  ],
  ['weekly', 'FREQ=WEEKLY;BYDAY=TH,FR', 'Every week on Thursday and Friday'],
  [
    'monthly_on_day',
    'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYMONTHDAY=1',
    'Every month on the 1st',
  ],
  [
    'monthly_on_weekday',
    'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=MONTHLY;BYDAY=-1TH',
    'Every month on the last Thursday',
  ],
  ['yearly', 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY', 'Every year on January 1'],
  ['custom', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', 'Every 2 weeks on Friday'],
])('saves the %s preset', async (preset, rrule, summary) => {
  await openEditor();
  changeField('Repeat', preset);
  if (preset === 'custom') {
    changeField('Frequency', 'WEEKLY');
    changeField('Interval', '2');
  }
  if (preset === 'weekly' || preset === 'custom') clickButton('Fri');
  if (preset === 'monthly_on_weekday') {
    expect(screen.getByRole('option', { name: '1st' })).toHaveValue('1');
    expect(screen.getByRole('option', { name: 'Last' })).toHaveValue('-1');
    changeField('Position', '-1');
  }
  if (preset === 'weekdays')
    expect(screen.queryByRole('option', { name: 'Completion' })).toBeNull();
  if (preset === 'daily')
    expect(
      screen.getByText('Upcoming dates: 01/01/2026, 02/01/2026, and 03/01/2026'),
    ).toBeVisible();
  expect(screen.getByText(summary, { exact: true })).toBeVisible();
  await expectPatch({ rrule, repeatFrom: 'due' });
});
it.each([
  ['count', 'Number of occurrences', '4', 'COUNT=4'],
  ['until', 'End date', '2026-02-01', 'UNTIL=20260201'],
])('saves %s and repeat basis', async (end, label, value, suffix) => {
  await openEditor();
  changeField('Repeat', 'daily');
  changeField('Ends', end);
  changeField(label, value);
  changeField('Repeat from', 'completion');
  expect(
    screen.getByText(
      end === 'count' ? 'Every day for 4 occurrences' : 'Every day until 01/02/2026',
    ),
  ).toBeVisible();
  await expectPatch({ rrule: 'FREQ=DAILY;' + suffix, repeatFrom: 'completion' });
});
it('redefines reminders atomically when the date kind changes', async () => {
  await openEditor({ ...dated, reminders: [reminder] });
  changeField('Date type', 'datetime');
  changeField('Due time', '09:00');
  expect(screen.getByText('Set reminders again for the new date type.')).toBeVisible();
  for (let i = 0; i < 5; i++) clickButton('Add reminder');
  expect(screen.getByRole('button', { name: 'Add reminder' })).toBeDisabled();
  for (let i = 0; i < 4; i++)
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove reminder' })[0]!);
  changeField('Amount before (0 = at time)', '2');
  changeField('Unit', 'hours');
  await expectPatch({
    dateKind: 'datetime',
    dueTime: '09:00',
    reminders: [{ kind: 'offset', offsetMinutes: 120 }],
  });
});
it('saves the default all-day reminder', async () => {
  await openEditor();
  clickButton('Add reminder');
  await expectPatch({ reminders: [{ kind: 'allday', daysBefore: 0, atTime: '06:00' }] });
});
it.each(['Yes', 'No', 'Cancel'])('handles the %s subtask choice', async (answer) => {
  await workspace([{ ...task, subtasks: [{ ...other, parentId: task.id }] }, other]);
  const trigger = screen.getByRole('checkbox', { name: 'Complete Review draft' });
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Complete subtasks too?' });
  expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  expect(screen.getByRole('button', { name: 'No' })).toHaveAttribute('data-variant', 'outline');
  mutations.mockReturnValueOnce(
    Response.json({
      task: { ...task, status: 'completed', version: 2 },
      completion: event,
      seriesEnded: false,
    }),
  );
  clickButton(answer);
  if (answer === 'Cancel') {
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(mutations.mock.calls).toEqual([]);
  } else {
    await screen.findByText('Task completed');
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/complete', 'POST', { version: 1, completeSubtasks: answer === 'Yes' }],
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByLabelText('Complete Second draft')),
    );
  }
});
it.each(['complete', 'skip'])(
  'submits only the recurring version for %s and supports undo',
  async (action) => {
    await openEditor({ ...repeating, subtasks: [{ ...other, parentId: task.id }] });
    mutations
      .mockReturnValueOnce(
        Response.json({
          task: { ...repeating, version: 2 },
          completion: { ...event, kind: action === 'skip' ? 'skipped' : 'completed' },
          seriesEnded: false,
        }),
      )
      .mockReturnValueOnce(
        Response.json({ task: repeating, reversion: { ...event, kind: 'reverted' } }),
      );
    if (action === 'skip') clickButton('Skip occurrence');
    else fireEvent.click(screen.getByLabelText('Complete Review draft'));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(mutations.mock.calls).toEqual([
        [taskPath + '/' + action, 'POST', { version: 1 }],
        [taskPath + '/undo', 'POST', { completionId: eventId }],
      ]),
    );
  },
);
it('retains focus while snoozing and offers the next firing at its returned time', async () => {
  let now = Temporal.Instant.from(stamp);
  vi.spyOn(Temporal.Now, 'instant').mockImplementation(() => now);
  await openEditor({ ...dated, reminders: [reminder] });
  const pending = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(pending.promise);
  const button = screen.getByRole('button', { name: 'Snooze 10 min' });
  button.focus();
  fireEvent.click(button);
  expect(button).toHaveFocus();
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const next = now.add({ minutes: 10 });
    await act(async () => {
      pending.resolve(
        Response.json({
          status: 'snoozed',
          jobId: listId,
          snoozedFromJobId: eventId,
          fireAt: next.toString(),
        }),
      );
      await pending.promise;
    });
    expect(screen.queryByRole('button', { name: 'Snooze 10 min' })).toBeNull();
    clickButton('Close details');
    fireEvent.click(screen.getByText(task.title));
    expect(screen.queryByRole('button', { name: 'Snooze 10 min' })).toBeNull();
    now = next;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600000);
    });
    expect(screen.getByRole('button', { name: 'Snooze 10 min' })).toBeVisible();
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/reminders/' + eventId + '/snooze', 'POST', { preset: '10m' }],
    ]);
  } finally {
    vi.useRealTimers();
  }
});
it.each([
  ['10m', 'Snooze 10 min', 200, 'snoozed', 'Reminder snoozed'],
  ['1h', 'Snooze 1 h', 200, 'already_handled', 'This reminder has already been handled.'],
  ['1h', 'Snooze 1 h', 409, 'already_handled', 'This reminder has already been handled.'],
  ['tomorrow', 'Snooze until tomorrow', 409, 'not_fired', 'This reminder is still scheduled.'],
  ['10m', 'Snooze 10 min', 409, 'stale_occurrence', 'This task has moved to another occurrence.'],
] as const)(
  'handles snooze %s with outcome %s %s %s',
  async (preset, label, status, outcome, message) => {
    vi.spyOn(Temporal.Now, 'instant').mockReturnValue(Temporal.Instant.from(stamp));
    await openEditor({ ...dated, reminders: [reminder] });
    mutations.mockReturnValueOnce(
      Response.json(
        status === 200
          ? {
              status: outcome,
              jobId: eventId,
              snoozedFromJobId: taskId,
              fireAt: '2026-01-01T00:10:00Z',
            }
          : { error: outcome },
        { status },
      ),
    );
    clickButton(label);
    expect((await screen.findByText(message)).closest('[role=status]')).toBeTruthy();
    if (status === 200) expect(screen.queryByRole('button', { name: label })).toBeNull();
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/reminders/' + eventId + '/snooze', 'POST', { preset }],
    ]);
  },
);
it.each(['schedule', 'prompt', 'skip'])('refreshes once after a conflicted %s', async (action) => {
  const row =
    action === 'prompt'
      ? { ...dated, subtasks: [{ ...other, parentId: taskId }] }
      : { ...repeating, reminders: [reminder] };
  const reads = await openEditor(row);
  mutations.mockReturnValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }));
  let path = taskPath,
    method = 'POST',
    body: Record<string, unknown> = { version: 1 };
  if (action === 'schedule') {
    changeField('Repeat', 'weekdays');
    clickButton('Save changes');
    method = 'PATCH';
    body = { ...basePatch, rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', repeatFrom: 'due' };
  }
  if (action === 'prompt') {
    fireEvent.click(screen.getByLabelText('Complete Review draft'));
    clickButton('Yes');
    path += '/complete';
    body.completeSubtasks = true;
  }
  if (action === 'skip') {
    clickButton('Skip occurrence');
    path += '/skip';
  }
  await screen.findByText('This task changed elsewhere. Review the latest version and try again.');
  expect(reads.slice(5)).toEqual([taskPath]);
  expect(mutations.mock.calls).toEqual([[path, method, body]]);
});
it.each([
  ['incompatible_reminder_kind', 'Redefine reminders for the selected date type.'],
  ['too_many_reminders', 'Choose at most five reminders.'],
  ['recurrence_exhausted', 'Choose a recurrence with an occurrence on or after the due date.'],
])('announces %s on a rejected schedule', async (error, message) => {
  await openEditor();
  changeField('Repeat', 'daily');
  mutations.mockReturnValueOnce(Response.json({ error }, { status: 400 }));
  clickButton('Save changes');
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(message));
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'PATCH', { ...basePatch, rrule: 'FREQ=DAILY', repeatFrom: 'due' }],
  ]);
});
it('announces an exhausted draft before sending it', async () => {
  await openEditor();
  changeField('Repeat', 'daily');
  changeField('Ends', 'until');
  changeField('End date', '2025-12-01');
  clickButton('Save changes');
  expect(
    screen.getByText('Choose a recurrence with an occurrence on or after the due date.')
      .parentElement,
  ).toBe(screen.getByRole('group', { name: 'Recurrence' }));
  expect(mutations.mock.calls).toEqual([]);
});
it('reveals snooze when its scheduled instant arrives', async () => {
  let instant = Temporal.Instant.from('2025-12-31T05:59:59Z');
  vi.spyOn(Temporal.Now, 'instant').mockImplementation(() => instant);
  await workspace([{ ...dated, reminders: [reminder] }]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    fireEvent.click(screen.getByText(task.title));
    expect(screen.queryByText('Snooze 10 min')).toBeNull();
    instant = instant.add({ seconds: 1 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText('Snooze 10 min')).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
it('changes the end of a stored pattern without dropping its selectors', async () => {
  const rule = 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=4';
  await openEditor({ ...repeating, rrule: rule });
  expect(screen.getByLabelText('Number of occurrences')).toHaveValue(4);
  expect(
    screen.getByText('Every year on the 4th Thursday in November for 4 occurrences'),
  ).toBeVisible();
  changeField('Number of occurrences', '6');
  expect(screen.getByText('Changing the rule or repeat basis restarts this series.')).toBeVisible();
  await expectPatch({ rrule: 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH;COUNT=6', repeatFrom: 'due' });
});
it('limits custom weekday selection and interval bounds to the frequency', async () => {
  await openEditor();
  changeField('Repeat', 'custom');
  expect(screen.queryByText('Days of the week')).toBeNull();
  changeField('Frequency', 'WEEKLY');
  clickButton('Fri');
  changeField('Frequency', 'MONTHLY');
  expect(screen.queryByText('Days of the week')).toBeNull();
  changeField('Frequency', 'WEEKLY');
  expect(screen.getByRole('button', { name: 'Fri' })).toHaveAttribute('aria-pressed', 'false');
  clickButton('Mon');
  changeField('Frequency', 'YEARLY');
  expect(screen.queryByText('Days of the week')).toBeNull();
  expect(screen.getByLabelText('Interval')).toHaveAttribute('max', '200');
  await expectPatch({ rrule: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY', repeatFrom: 'due' });
});
it('saves a valid sparse series with only two dates inside the horizon', async () => {
  await openEditor();
  changeField('Repeat', 'custom');
  changeField('Frequency', 'YEARLY');
  changeField('Interval', '150');
  const preview = screen.getByText(/Upcoming dates:/);
  expect(preview).toHaveTextContent('01/01/2026');
  expect(preview).toHaveTextContent('01/01/2176');
  expect(preview).not.toHaveTextContent('2326');
  await expectPatch({
    rrule: 'RSCALE=GREGORIAN;SKIP=BACKWARD;FREQ=YEARLY;INTERVAL=150',
    repeatFrom: 'due',
  });
});
it('previews completion-based months from each constrained civil day', async () => {
  await openEditor({
    ...repeating,
    dueDate: '2026-01-31',
    seriesStart: '2026-01-31',
    rrule: 'FREQ=MONTHLY',
    repeatFrom: 'completion',
  });
  const preview = screen.getByText(/Upcoming dates:/);
  for (const date of ['31/01/2026', '28/02/2026', '28/03/2026'])
    expect(preview).toHaveTextContent(date);
});
it.each([
  ['FREQ=DAILY;UNTIL=20251231', 0],
  ['FREQ=DAILY;COUNT=1', 1],
] as const)('omits the current due date after the bound of %s', async (rrule, occurrenceCount) => {
  await openEditor({ ...repeating, rrule, occurrenceCount });
  expect(screen.queryByText(new RegExp('Upcoming dates:.*01/01/2026'))).toBeNull();
  await expectPatch({});
});
it('explains the civil end date limit inline', async () => {
  await openEditor();
  changeField('Repeat', 'daily');
  changeField('Ends', 'until');
  changeField('End date', '2201-01-01');
  expect(screen.getByText('Choose an end date in or before 2200.')).toBeVisible();
  clickButton('Save changes');
  expect(mutations.mock.calls).toEqual([]);
});
it('explains an out-of-range interval inline and clears it after correction', async () => {
  await openEditor();
  changeField('Repeat', 'custom');
  changeField('Frequency', 'YEARLY');
  changeField('Interval', '201');
  const message = screen.getByText('Interval must be a whole number from 1 to 200.');
  expect(screen.getByRole('group', { name: 'Recurrence' })).toContainElement(message);
  clickButton('Save changes');
  expect(mutations.mock.calls).toEqual([]);
  changeField('Interval', '200');
  expect(message).toBeEmptyDOMElement();
});
it('keeps the row and detail focus throughout a skip and guards busy actions', async () => {
  await openEditor({ ...repeating, reminders: [reminder] });
  const result = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(result.promise);
  const skip = screen.getByRole('button', { name: 'Skip occurrence' });
  skip.focus();
  fireEvent.click(skip);
  expect(screen.getByText('1 open task')).toBeVisible();
  expect(skip).toHaveFocus();
  for (const button of [skip, screen.getByRole('button', { name: 'Snooze 1 h' })]) {
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
  }
  result.resolve(
    Response.json({
      task: { ...repeating, version: 2 },
      completion: { ...event, kind: 'skipped' },
      seriesEnded: false,
    }),
  );
  await screen.findByText('Occurrence skipped');
  expect(skip).toHaveFocus();
  expect(mutations.mock.calls).toEqual([[taskPath + '/skip', 'POST', { version: 1 }]]);
});
it.each([200, 404, 503])(
  'refreshes the parent after a snooze 404 and handles GET %i',
  async (status) => {
    const reads = await workspace([{ ...dated, reminders: [reminder] }], () =>
      Response.json(
        status === 200
          ? { ...dated, title: 'Updated draft', version: 2 }
          : { error: status === 404 ? 'not_found' : 'failed' },
        { status },
      ),
    );
    fireEvent.click(screen.getByText(task.title));
    mutations.mockReturnValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
    clickButton('Snooze 10 min');
    if (status === 200) {
      expect(
        (await screen.findByText('This reminder has changed.')).closest('[role=status]'),
      ).toBeTruthy();
      expect(screen.getByLabelText('Title')).toHaveValue('Updated draft');
      expect(screen.queryByText('Snooze 10 min')).toBeNull();
    } else if (status === 404) {
      await screen.findByText('This item is no longer available.');
      expect(screen.getByText('0 open tasks')).toBeVisible();
      expect(screen.queryByLabelText('Title')).toBeNull();
    } else {
      await screen.findByText('The request failed. Please try again.');
      expect(screen.getByLabelText('Title')).toHaveValue(task.title);
    }
    expect(reads.slice(5)).toEqual([taskPath]);
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/reminders/' + eventId + '/snooze', 'POST', { preset: '10m' }],
    ]);
  },
);
it.each([
  ['yearly', 'YEARLY'],
  ['custom', 'MONTHLY'],
  ['custom', 'YEARLY'],
])('serializes a plain completion interval for %s %s', async (preset, frequency) => {
  await openEditor();
  changeField('Repeat', preset);
  if (preset === 'custom') {
    changeField('Frequency', frequency);
    changeField('Interval', '2');
  }
  changeField('Ends', 'count');
  changeField('Number of occurrences', '4');
  changeField('Repeat from', 'completion');
  await expectPatch({
    rrule: 'FREQ=' + frequency + (preset === 'custom' ? ';INTERVAL=2' : '') + ';COUNT=4',
    repeatFrom: 'completion',
  });
});
it('announces only effective recurrence restarts in a persistent status region', async () => {
  await openEditor({ ...repeating, rrule: 'FREQ=WEEKLY;BYDAY=MO' });
  changeField('Repeat', 'daily');
  const warning = /Changing the rule or repeat basis/;
  const region = screen.getByText(warning).closest('[role=status]');
  expect(region).toBeTruthy();
  changeField('Repeat from', 'completion');
  changeField('Repeat', 'none');
  expect(region).toBeEmptyDOMElement();
  changeField('Repeat', 'custom');
  changeField('Interval', '0');
  expect(region).toBeEmptyDOMElement();
  changeField('Repeat', 'stored');
  expect(region).toBeEmptyDOMElement();
  expect(region).toBeInTheDocument();
  await expectPatch({});
});
it('announces date removal and reminder replacement in the same status region', async () => {
  await openEditor(dated);
  changeField('Date type', 'none');
  const region = screen.getByText(/Saving without a date/).closest('[role=status]');
  expect(region).toBeTruthy();
  changeField('Date type', 'datetime');
  expect(region).toHaveTextContent('Set reminders again for the new date type.');
  changeField('Date type', 'allday');
  expect(region).toBeEmptyDOMElement();
  expect(region).toBeInTheDocument();
});
it.each([false, true])(
  'restores reminder values and edit state after switching date type (edited %s)',
  async (edited) => {
    await openEditor({ ...dated, reminders: [reminder] });
    if (edited) changeField('Days before (0 = on the day)', '3');
    changeField('Date type', 'datetime');
    expect(screen.queryByText('Reminder 1')).toBeNull();
    changeField('Date type', 'allday');
    expect(screen.getByLabelText('Days before (0 = on the day)')).toHaveValue(edited ? 3 : 1);
    await expectPatch(
      edited ? { reminders: [{ kind: 'allday', daysBefore: 3, atTime: '06:00' }] } : {},
    );
  },
);
it.each([
  ['2026-03-10', 'TU', '2'],
  ['2026-03-31', 'TU', '-1'],
])(
  'derives weekly and monthly weekday defaults from the draft date %s',
  async (date, weekday, nth) => {
    await openEditor();
    changeField('Due date', date);
    changeField('Repeat', 'weekly');
    expect(screen.getByRole('button', { name: 'Tue' })).toHaveAttribute('aria-pressed', 'true');
    changeField('Repeat', 'monthly_on_weekday');
    expect(screen.getByLabelText('Weekday')).toHaveValue(weekday);
    expect(screen.getByLabelText('Position')).toHaveValue(nth);
  },
);
it.each([
  [1440, 1, 'days'],
  [120, 2, 'hours'],
  [90, 90, 'minutes'],
  [0, 0, 'minutes'],
] as const)(
  'loads a %i-minute offset in the largest exact unit',
  async (offsetMinutes, amount, unit) => {
    await openEditor({
      ...dated,
      dateKind: 'datetime',
      dueTime: '12:00',
      reminders: [{ ...reminder, kind: 'offset', daysBefore: null, atTime: null, offsetMinutes }],
    });
    expect(screen.getByLabelText('Amount before (0 = at time)')).toHaveValue(amount);
    expect(screen.getByLabelText('Unit')).toHaveValue(unit);
    await expectPatch({});
  },
);
it.each([
  [null, 'Europe/Madrid'],
  ['Europe/Madrid', ''],
] as const)('updates a timed task zone from %s to %s', async (timeZone, next) => {
  await openEditor({ ...dated, dateKind: 'datetime', dueTime: '09:00', timeZone });
  changeField('Time zone', next);
  await expectPatch({ timeZone: next || null });
});
it('warns and clears recurrence and reminders together when removing the due date', async () => {
  await openEditor({ ...repeating, reminders: [reminder] });
  changeField('Date type', 'none');
  expect(
    screen.getByText('Saving without a date removes all reminders and recurrence.'),
  ).toBeVisible();
  expect(screen.queryByRole('group', { name: 'Recurrence' })).toBeNull();
  await expectPatch({ dateKind: 'none', rrule: null, repeatFrom: null, reminders: [] });
});
it('hides recurrence for a dated subtask while keeping reminders editable', async () => {
  await openEditor({ ...dated, parentId: other.id });
  expect(screen.queryByRole('group', { name: 'Recurrence' })).toBeNull();
  expect(screen.queryByLabelText('Repeat')).toBeNull();
  expect(screen.getByRole('group', { name: 'Reminders' })).toBeVisible();
});

it('keeps a linked task selected when a refresh moves it out of the open list', async () => {
  history.replaceState(null, '', '/tasks/' + taskId);
  const listPath = '/api/v1/lists/' + listId + '/tasks';
  let completed = false;
  const reads = await workspace(
    [task],
    () =>
      Response.json(
        completed ? { ...task, status: 'completed', title: 'Finished draft', version: 2 } : task,
      ),
    false,
    (path) => (completed && path === listPath ? Response.json({ tasks: [] }) : undefined),
  );
  const start = reads.length;
  completed = true;
  showTab();
  await screen.findByText('0 open tasks');
  expect(screen.getByLabelText('Title')).toHaveValue('Finished draft');
  expect(reads.slice(start)).toEqual([listPath, taskPath]);
});
it('shows a neutral result when a linked task is inaccessible', async () => {
  history.replaceState(null, '', '/tasks/' + taskId);
  const reads = await workspace([], () => Response.json({ error: 'not_found' }, { status: 404 }));
  expect(screen.getByRole('heading', { level: 1, name: 'Task not found.' })).toBeVisible();
  expect(document.querySelectorAll('[aria-current]')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('button', { name: 'Settings', current: 'page' })).toBeVisible();
  expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
  expect(reads).toEqual([
    '/api/v1/me',
    '/api/v1/lists',
    '/api/v1/folders',
    '/api/v1/tags',
    taskPath,
  ]);
});

it.each(['move', 'conflict', 'add tag', 'remove tag', 'unchanged tags'])(
  'sends one exact organization task patch for %s',
  async (operation) => {
    const tagged = operation === 'remove tag' || operation === 'unchanged tags';
    const current = { ...task, tagIds: tagged ? [eventId] : [] };
    const reads = await workspace([current], () => Response.json(current), true);
    fireEvent.click(screen.getByText(task.title));
    if (['move', 'conflict'].includes(operation)) {
      mutations.mockReturnValueOnce(
        operation === 'move'
          ? Response.json({ ...current, listId: eventId })
          : Response.json({ error: 'version_conflict' }, { status: 409 }),
      );
      const move = screen.getByRole('button', { name: 'Move' });
      expect(move).toBeDisabled();
      expect(screen.getByRole('group', { name: 'Projects' })).toContainElement(
        screen.getByRole('option', { name: 'Roadmap' }),
      );
      changeField('Move to list', eventId);
      expect(reads.slice(5)).toEqual([]);
      expect(mutations).toHaveBeenCalledTimes(0);
      fireEvent.click(move);
      if (operation === 'move')
        await waitFor(() => expect(screen.getByRole('heading', { name: 'Inbox' })).toHaveFocus());
      else {
        expect(await screen.findByRole('alert')).toHaveTextContent('This task changed');
        expect(reads.slice(5)).toEqual([taskPath]);
        expect(screen.getByLabelText('Title')).toHaveValue(task.title);
      }
      expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { version: 1, listId: eventId }]]);
    } else {
      if (operation !== 'unchanged tags') fireEvent.click(screen.getByLabelText('Planning'));
      mutations.mockReturnValueOnce(Response.json({ ...current, version: 2 }));
      fireEvent.click(screen.getByText('Save changes'));
      await screen.findByText('Changes saved');
      expect(mutations.mock.calls).toEqual([
        [
          taskPath,
          'PATCH',
          {
            version: 1,
            title: task.title,
            description: '',
            priority: 0,
            ...(operation !== 'unchanged tags' && { tagIds: tagged ? [] : [eventId] }),
          },
        ],
      ]);
    }
  },
);

it('keeps ordinary close focus when a move response leaves the task in this list', async () => {
  await workspace([task], undefined, true);
  clickButton(task.title);
  changeField('Move to list', eventId);
  mutations.mockReturnValueOnce(Response.json(task));
  fireEvent.click(screen.getByRole('button', { name: 'Move' }));
  await screen.findByText('Changes saved');
  screen.getByLabelText('Title').focus();
  clickButton('Close details');
  expect(screen.getByRole('button', { name: task.title })).toHaveFocus();
  expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { version: 1, listId: eventId }]]);
});

it('refreshes the selected task after deleting its tag before the next edit', async () => {
  const rows = [{ ...task, tagIds: [eventId] }];
  const tagPath = '/api/v1/tags';
  let deleted = false;
  const reads = await workspace(rows, undefined, true, (path) =>
    deleted && path === tagPath ? Response.json({ tags: [] }) : undefined,
  );
  clickButton(task.title);
  expect(screen.getByLabelText('Planning')).toBeChecked();
  const options = screen.getByLabelText('Options for Planning');
  fireEvent.click(options);
  fireEvent.click(within(options.closest('details')!).getByRole('button', { name: 'Delete' }));
  mutations.mockImplementationOnce(() => {
    deleted = true;
    rows[0] = { ...task, version: 2, tagIds: [] };
    return Response.json({ id: eventId, version: 2, deletedAt: stamp });
  });
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByLabelText('Planning')).toBeNull();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute(
      'aria-disabled',
      'false',
    ),
  );
  changeField('Title', 'Revised');
  mutations.mockImplementationOnce((_path, _method, body) =>
    body.version === 2
      ? Response.json({ ...rows[0], title: 'Revised', version: 3 })
      : Response.json({ error: 'version_conflict' }, { status: 409 }),
  );
  clickButton('Save changes');
  await screen.findByRole('button', { name: 'Revised' });
  expect(reads.slice(5).sort()).toEqual([
    '/api/v1/folders',
    '/api/v1/lists',
    '/api/v1/lists/' + listId + '/tasks',
    tagPath,
  ]);
  expect(mutations.mock.calls).toEqual([
    [tagPath + '/' + eventId, 'DELETE', { version: 1 }],
    [taskPath, 'PATCH', { ...basePatch, title: 'Revised', version: 2 }],
  ]);
});

it.each(['move', 'tag'])(
  'reloads organization choices when the %s target disappears',
  async (operation) => {
    let missing = false;
    const reads = await workspace(
      [task],
      () => Response.json(task),
      true,
      (path) => {
        if (!missing) return;
        if (path === '/api/v1/tags' && operation === 'tag') return Response.json({ tags: [] });
        if (path === '/api/v1/lists' && operation === 'move')
          return Response.json({
            lists: [
              {
                id: listId,
                kind: 'inbox',
                name: 'Inbox',
                folderId: null,
                color: null,
                sortKey: 'a0',
                version: 1,
                createdAt: stamp,
                updatedAt: stamp,
              },
            ],
          });
      },
    );
    clickButton(task.title);
    missing = true;
    mutations.mockReturnValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
    if (operation === 'move') {
      changeField('Move to list', eventId);
      fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    } else {
      fireEvent.click(screen.getByLabelText('Planning'));
      clickButton('Save changes');
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That list or tag no longer exists.',
    );
    expect(screen.getByLabelText('Title')).toHaveValue(task.title);
    expect(screen.queryByText(operation === 'move' ? 'Roadmap' : 'Planning')).toBeNull();
    expect(reads.slice(5)).toEqual([taskPath, '/api/v1/lists', '/api/v1/folders', '/api/v1/tags']);
    expect(mutations.mock.calls).toEqual([
      [
        taskPath,
        'PATCH',
        operation === 'move'
          ? { version: 1, listId: eventId }
          : { ...basePatch, tagIds: [eventId] },
      ],
    ]);
  },
);

it('preserves uncached tag IDs when adding a visible tag', async () => {
  const unknown = '0193b5a0-0000-7000-8000-000000000004';
  const reads = await workspace([{ ...task, tagIds: [unknown] }], undefined, true);
  clickButton(task.title);
  fireEvent.click(screen.getByLabelText('Planning'));
  mutations.mockReturnValueOnce(Response.json({ ...task, tagIds: [eventId, unknown], version: 2 }));
  clickButton('Save changes');
  await screen.findByText('Changes saved');
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'PATCH', { ...basePatch, tagIds: [eventId, unknown] }],
  ]);
  expect(reads.slice(5)).toEqual([]);
});

it('keeps the shadcn tag checkbox selection when the detail moves to the mobile sheet', async () => {
  const media = new EventTarget() as MediaQueryList & { matches: boolean };
  Object.assign(media, { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  const reads = await workspace([task], undefined, true);
  clickButton(task.title);
  const checkbox = () => screen.getByRole('checkbox', { name: 'Planning' });
  expect(checkbox()).toHaveAttribute('data-slot', 'checkbox');
  fireEvent.click(checkbox());
  act(() => {
    media.matches = true;
    media.dispatchEvent(new Event('change'));
  });
  expect(screen.getByRole('dialog')).toContainElement(checkbox());
  expect(checkbox()).toBeChecked();
  mutations.mockReturnValueOnce(Response.json({ ...task, tagIds: [eventId], version: 2 }));
  clickButton('Save changes');
  await screen.findByText('Changes saved');
  expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { ...basePatch, tagIds: [eventId] }]]);
  expect(reads.slice(5)).toEqual([]);
});

it('loads scoped smart sections, restores the view sort and refreshes only on visible or worker actions', async () => {
  const otherProfileSort = 'brinketask.sort.' + eventId + '.today';
  localStorage.setItem(otherProfileSort, 'priority');
  const worker = document.createDocumentFragment();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const today = '/api/v1/views/today?sort=';
  const tomorrow = '/api/v1/views/tomorrow?sort=date';
  const next7 = '/api/v1/views/next7?sort=date';
  const tag = '/api/v1/tags/' + eventId + '/tasks?sort=date';
  const child = { ...task, parentId: eventId, parent: { id: eventId, title: 'Project draft' } };
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: '2026-01-0' + (i + 1),
    tasks: i === 1 ? [child] : [],
  }));
  try {
    const reads = await workspace([], undefined, true, (path) => {
      if (path.startsWith(today)) return Response.json({ today: [], overdue: [child] });
      if (path === next7) return Response.json({ days });
      if (path === tomorrow || path === tag) return Response.json({ tasks: [child] });
    });
    const start = reads.length;
    const go = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
    go('Today');
    const overdue = await screen.findByRole('heading', { name: /^Overdue/ });
    expect(within(overdue.closest('section')!).getByText('Subtask of Project draft')).toBeVisible();
    expect(screen.getAllByRole('heading', { name: /^Today/ })).toHaveLength(2);
    expect(screen.getByLabelText('Sort by')).toHaveValue('date');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'priority' } });
    await screen.findByText('Subtask of Project draft');
    go('Next 7 Days');
    await screen.findByRole('heading', { name: /^Friday, 02\/01\/2026/ });
    expect(screen.getAllByText('Nothing planned')).toHaveLength(6);
    expect(within(screen.getByRole('main')).getAllByRole('status')).toHaveLength(1);
    go('Tomorrow');
    await screen.findByText('Subtask of Project draft');
    go('Planning');
    await screen.findByText('Subtask of Project draft');
    go('Today');
    await screen.findByText('Subtask of Project draft');
    expect(screen.getByLabelText('Sort by')).toHaveValue('priority');
    expect(localStorage.getItem('brinketask.sort.' + profileId + '.today')).toBe('priority');
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(worker, new MessageEvent('message', { data: 'other' }));
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('Subtask of Project draft');
    fireEvent(worker, new MessageEvent('message', { data: 'notification-action' }));
    await screen.findByText('Subtask of Project draft');
    expect(reads.slice(start)).toEqual([
      today + 'date',
      today + 'priority',
      next7,
      tomorrow,
      tag,
      today + 'priority',
      today + 'priority',
      today + 'priority',
    ]);
  } finally {
    Reflect.deleteProperty(navigator, 'serviceWorker');
  }
});

it('refreshes only unpaged completion history and restarts after invalid_cursor', async () => {
  const path = '/api/v1/views/completed';
  const entry = {
    id: eventId,
    completionId: eventId,
    taskId,
    listId,
    listName: 'Inbox',
    listColor: null,
    parentId: null,
    parent: null,
    title: 'First entry',
    priority: 0,
    isRecurring: true,
    occurrenceDate: '2026-01-01',
    occurrenceTime: null,
    completedAt: '2026-01-01T23:30:00Z',
    completedBy: listId,
    tagIds: [],
  };
  const refresh = Promise.withResolvers<Response>();
  let refreshing = false;
  const reads = await workspace([], undefined, false, (url) => {
    if (url === '/api/v1/me') return madridProfile();
    if (url === path)
      return refreshing ? refresh.promise : Response.json({ items: [entry], nextCursor: 'page+2' });
    if (url === path + '?cursor=page%2B2')
      return Response.json({
        items: [{ ...entry, id: taskId, title: 'Older entry' }],
        nextCursor: 'expired',
      });
    if (url === path + '?cursor=expired')
      return Response.json({ error: 'invalid_cursor' }, { status: 400 });
  });
  const start = reads.length;
  fireEvent.click(screen.getByRole('button', { name: 'Completed' }));
  const first = await screen.findByRole('button', { name: 'First entry' });
  expect(screen.getByText('02/01/2026, 00:30')).toHaveAttribute('datetime', entry.completedAt);
  first.focus();
  refreshing = true;
  showTab();
  try {
    expect(first).toHaveFocus();
  } finally {
    await respond(
      refresh,
      Response.json({ items: [{ ...entry, title: 'Updated entry' }], nextCursor: 'page+2' }),
    );
    refreshing = false;
  }
  expect(first).toHaveTextContent('Updated entry');
  expect(first).toHaveFocus();
  expect(screen.queryByLabelText('Sort by')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  const older = await screen.findByRole('button', { name: 'Older entry' });
  older.focus();
  showTab();
  expect(older).toHaveFocus();
  expect(reads.slice(start)).toEqual([path, path, path + '?cursor=page%2B2']);
  expect(screen.getAllByText('Recurring')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByText('Completion history changed. Showing the first page.');
  expect(screen.queryByText('Older entry')).toBeNull();
  expect(reads.slice(start)).toEqual([
    path,
    path,
    path + '?cursor=page%2B2',
    path + '?cursor=expired',
    path,
  ]);
});
it('announces the next recurring occurrence in profile time and undoes that completion', async () => {
  const recurring = {
    ...task,
    rrule: 'FREQ=DAILY',
    repeatFrom: 'due' as const,
    dateKind: 'datetime' as const,
    dueDate: '2026-01-01',
    dueTime: '09:00',
    seriesStart: '2026-01-01',
  };
  await workspace([recurring]);
  mutations
    .mockReturnValueOnce(
      Response.json({
        task: { ...recurring, dueDate: '2026-01-02', version: 2 },
        completion: event,
        seriesEnded: false,
      }),
    )
    .mockReturnValueOnce(
      Response.json({
        task: recurring,
        reversion: { ...event, kind: 'reverted', revertsId: eventId },
      }),
    );
  fireEvent.click(screen.getByRole('checkbox', { name: 'Complete Review draft' }));
  const next = await screen.findByText(new RegExp('Next: 02/01/2026.*09:00'));
  const notice = within(next.closest('[role=status]')!);
  expect(notice.getByRole('button', { name: 'Dismiss' })).toBeEnabled();
  fireEvent.click(notice.getByRole('button', { name: 'Undo' }));
  await waitFor(() =>
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/complete', 'POST', { version: 1 }],
      [taskPath + '/undo', 'POST', { completionId: eventId }],
    ]),
  );
});

async function respond(pending: PromiseWithResolvers<Response>, response: Response) {
  await act(async () => {
    pending.resolve(response);
    await pending.promise;
  });
}

const todayPath = '/api/v1/views/today?sort=date';

function showTab() {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
}

function todayRows(...tasks: TaskDto[]) {
  return Response.json({ overdue: [], today: tasks.map((row) => ({ ...row, parent: null })) });
}

it('keeps focus on the neighbour while Today refreshes after completion', async () => {
  const refresh = Promise.withResolvers<Response>();
  const load = vi
    .fn<() => Response | Promise<Response>>()
    .mockReturnValueOnce(todayRows(task, other))
    .mockReturnValueOnce(refresh.promise);
  const reads = await workspace([], undefined, false, (path) =>
    path === todayPath ? load() : undefined,
  );
  clickButton('Today');
  const checkbox = await screen.findByLabelText('Complete Review draft');
  mutations.mockReturnValueOnce(
    Response.json({
      task: { ...task, status: 'completed', version: 2 },
      completion: event,
      seriesEnded: false,
    }),
  );
  checkbox.focus();
  fireEvent.click(checkbox);
  const neighbour = screen.getByLabelText('Complete Second draft');
  try {
    await screen.findByText('Task completed');
    expect(neighbour).toHaveFocus();
    expect(neighbour.closest('ul')).toHaveAttribute('aria-busy', 'true');
    expect(checkbox).not.toBeInTheDocument();
  } finally {
    await respond(refresh, todayRows(other));
  }
  expect(neighbour).toHaveFocus();
  expect(neighbour.closest('ul')).toHaveAttribute('aria-busy', 'false');
  expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled();
  expect(reads.slice(5)).toEqual([todayPath, todayPath]);
});

it('keeps a focused list checkbox on a visibility refresh', async () => {
  const path = '/api/v1/lists/' + listId + '/tasks';
  let refresh = false;
  const reads = await workspace([task], undefined, false, (url) =>
    refresh && url === path ? Response.json({ tasks: [task, other] }) : undefined,
  );
  const checkbox = screen.getByLabelText('Complete Review draft');
  checkbox.focus();
  refresh = true;
  showTab();
  await screen.findByText(other.title);
  expect(checkbox).toHaveFocus();
  expect(reads.slice(5)).toEqual([path]);
});

it('returns focus to the moved task when closing details in Today', async () => {
  const moved = { ...task, listId: eventId, version: 2 };
  let saved = false;
  const reads = await workspace([], undefined, true, (url) =>
    url === todayPath ? todayRows(saved ? moved : task, other) : undefined,
  );
  clickButton('Today');
  fireEvent.click(await screen.findByText(task.title));
  mutations.mockImplementationOnce(() => {
    saved = true;
    return Response.json(moved);
  });
  changeField('Move to list', eventId);
  clickButton('Move');
  await screen.findByText('Changes saved');
  const row = (await screen.findByText(task.title)).closest('button')!;
  await waitFor(() => expect(row).toHaveTextContent('Roadmap'));
  screen.getByLabelText('Title').focus();
  clickButton('Close details');
  expect(row).toHaveFocus();
  expect(reads.slice(5)).toEqual([todayPath, todayPath]);
});

it('clears selection when the task leaves Today and later returns', async () => {
  let present = true;
  const reads = await workspace([], undefined, false, (path) =>
    path === todayPath ? todayRows(...(present ? [task] : [])) : undefined,
  );
  clickButton('Today');
  fireEvent.click(await screen.findByText(task.title));
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
  present = false;
  showTab();
  await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
  present = true;
  showTab();
  await screen.findByText(task.title);
  expect(screen.queryByLabelText('Title')).toBeNull();
  expect(reads.slice(5)).toEqual([todayPath, todayPath, todayPath]);
});

it('refetches Today after cannot_undo and keeps the advanced occurrence out of the view', async () => {
  const recurring = {
    ...dated,
    rrule: 'FREQ=DAILY',
    repeatFrom: 'due' as const,
    seriesStart: dated.dueDate,
  };
  const advanced = { ...recurring, dueDate: '2026-01-02', version: 2 };
  let completed = false;
  const reads = await workspace([], undefined, false, (path) =>
    path === todayPath ? todayRows(...(completed ? [other] : [recurring, other])) : undefined,
  );
  clickButton('Today');
  fireEvent.click(await screen.findByText(task.title));
  mutations
    .mockImplementationOnce(() => {
      completed = true;
      return Response.json({ task: advanced, completion: event, seriesEnded: false });
    })
    .mockReturnValueOnce(Response.json({ error: 'cannot_undo' }, { status: 409 }));
  fireEvent.click(screen.getByLabelText('Complete Review draft'));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await waitFor(() => expect(undo).toBeEnabled());
  expect(screen.queryByLabelText('Title')).toBeNull();
  fireEvent.click(undo);
  await waitFor(() => expect(reads.slice(5)).toEqual([todayPath, todayPath, todayPath]));
  await waitFor(() =>
    expect(screen.getByLabelText('Complete Second draft')).toHaveAttribute(
      'aria-disabled',
      'false',
    ),
  );
  expect(screen.queryByText(task.title)).toBeNull();
  expect(screen.queryByLabelText('Title')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('This completion can no longer be undone.');
  expect(mutations.mock.calls).toEqual([
    [taskPath + '/complete', 'POST', { version: 1 }],
    [taskPath + '/undo', 'POST', { completionId: eventId }],
  ]);
});

it.each([
  [
    409,
    'version_conflict',
    'This task changed elsewhere. Review the latest version and try again.',
  ],
  [404, 'not_found', 'This item is no longer available.'],
] as const)(
  'keeps the %s %s alert after Today finishes refreshing',
  async (status, error, message) => {
    const load = vi
      .fn<() => Response>()
      .mockReturnValueOnce(todayRows(task))
      .mockReturnValueOnce(todayRows(other));
    const reads = await workspace([], undefined, false, (path) =>
      path === todayPath ? load() : undefined,
    );
    clickButton('Today');
    mutations.mockReturnValueOnce(Response.json({ error }, { status }));
    fireEvent.click(await screen.findByLabelText('Complete Review draft'));
    await screen.findByLabelText('Complete Second draft');
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(reads.slice(5)).toEqual(
      status === 409 ? [todayPath, taskPath, todayPath] : [todayPath, todayPath],
    );
    expect(mutations.mock.calls).toEqual([[taskPath + '/complete', 'POST', { version: 1 }]]);
  },
);

it('shows loading during a sort retry and clears the previous load error on success', async () => {
  const path = '/api/v1/views/today?sort=priority';
  const refresh = Promise.withResolvers<Response>();
  const reads = await workspace([], undefined, false, (url) => {
    if (url === todayPath) return Response.json({}, { status: 500 });
    if (url === path) return refresh.promise;
  });
  clickButton('Today');
  await screen.findByText('The request failed. Please try again.');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  changeField('Sort by', 'priority');
  try {
    expect(screen.getByText('Connecting to the server…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  } finally {
    await respond(refresh, todayRows(task));
  }
  expect(screen.getByLabelText('Complete Review draft')).toBeVisible();
  expect(screen.queryByText('The request failed. Please try again.')).toBeNull();
  expect(reads.slice(5)).toEqual([todayPath, path]);
});

function deleteFromSidebar(name: string) {
  const options = screen.getByLabelText('Options for ' + name);
  fireEvent.click(options);
  fireEvent.click(within(options.closest('details')!).getByRole('button', { name: 'Delete' }));
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
}

it.each(['deleted', 'already missing'])(
  'reloads Today when a sidebar list is %s',
  async (outcome) => {
    let deleted = false;
    const reads = await workspace([], undefined, true, (url) => {
      if (url === todayPath)
        return todayRows(...(deleted ? [other] : [{ ...task, listId: eventId }, other]));
      if (url === '/api/v1/lists' && deleted) return Response.json({ lists: [inbox] });
    });
    clickButton('Today');
    await screen.findByText(task.title);
    mutations.mockImplementationOnce(() => {
      deleted = true;
      return outcome === 'deleted'
        ? Response.json({ id: eventId, version: 2, deletedAt: stamp })
        : Response.json({ error: 'not_found' }, { status: 404 });
    });
    deleteFromSidebar('Roadmap');
    await waitFor(() => expect(screen.queryByText(task.title)).toBeNull());
    expect(screen.getByText(other.title)).toBeVisible();
    expect(reads.slice(5)).toEqual([
      todayPath,
      '/api/v1/lists',
      '/api/v1/folders',
      '/api/v1/tags',
      todayPath,
    ]);
    expect(mutations.mock.calls).toEqual([['/api/v1/lists/' + eventId, 'DELETE', { version: 1 }]]);
  },
);

it('switches away from a deleted tag without reading its tasks again', async () => {
  const path = '/api/v1/tags/' + eventId + '/tasks?sort=date';
  const tags = Promise.withResolvers<Response>();
  let deleted = false;
  const reads = await workspace([], undefined, true, (url) => {
    if (url === path) return Response.json({ tasks: [{ ...task, parent: null }] });
    if (url === '/api/v1/tags' && deleted) return tags.promise;
  });
  clickButton('Planning');
  await screen.findByText(task.title);
  mutations.mockImplementationOnce(() => {
    deleted = true;
    return Response.json({ id: eventId, version: 2, deletedAt: stamp });
  });
  deleteFromSidebar('Planning');
  try {
    await waitFor(() =>
      expect(reads.slice(5)).toEqual([path, '/api/v1/lists', '/api/v1/folders', '/api/v1/tags']),
    );
  } finally {
    await respond(tags, Response.json({ tags: [] }));
  }
  expect(await screen.findByRole('heading', { name: 'Inbox' })).toBeVisible();
  await screen.findByText('0 open tasks');
  expect(screen.queryByRole('button', { name: 'Planning' })).toBeNull();
  expect(reads.slice(5)).toEqual([
    path,
    '/api/v1/lists',
    '/api/v1/folders',
    '/api/v1/tags',
    '/api/v1/lists/' + listId + '/tasks',
  ]);
  expect(mutations.mock.calls).toEqual([['/api/v1/tags/' + eventId, 'DELETE', { version: 1 }]]);
});

it('reloads organization and falls back to Inbox when a tag view returns not_found', async () => {
  const path = '/api/v1/tags/' + eventId + '/tasks?sort=date';
  let missing = false;
  const reads = await workspace([], undefined, true, (url) => {
    if (url === path) {
      missing = true;
      return Response.json({ error: 'not_found' }, { status: 404 });
    }
    if (url === '/api/v1/tags' && missing) return Response.json({ tags: [] });
  });
  clickButton('Planning');
  await screen.findByRole('heading', { name: 'Inbox' });
  await screen.findByText('0 open tasks');
  expect(screen.queryByRole('button', { name: 'Planning' })).toBeNull();
  expect(reads.slice(5)).toEqual([
    path,
    '/api/v1/lists',
    '/api/v1/folders',
    '/api/v1/tags',
    '/api/v1/lists/' + listId + '/tasks',
  ]);
});

function madridProfile() {
  return Response.json({
    id: listId,
    email: null,
    displayName: null,
    timeZone: 'Europe/Madrid',
    locale: 'en-GB',
    weekStart: 1,
    dateFormat: 'dd/MM/yyyy',
    timeFormat24h: true,
    defaultAlldayReminderTime: '06:00',
    theme: 'system',
    version: 1,
  });
}

it('formats pinned and floating times and all-day dates for the profile in Today', async () => {
  const pinned: TaskDto = {
    ...dated,
    dateKind: 'datetime',
    dueTime: '23:30:00',
    timeZone: 'UTC',
    dueAt: '2026-01-01T23:30:00Z',
  };
  const floating = { ...pinned, id: other.id, title: other.title, timeZone: null, dueAt: null };
  await workspace([], undefined, false, (url) => {
    if (url === '/api/v1/me') return madridProfile();
    if (url === todayPath)
      return todayRows(pinned, floating, { ...dated, title: 'All day', id: eventId });
  });
  clickButton('Today');
  expect(await screen.findByText('Tomorrow, 00:30')).toHaveAttribute('datetime', pinned.dueAt);
  expect(screen.getByText('Today, 23:30')).toHaveAttribute('datetime', '2026-01-01T23:30:00');
  expect(screen.getByText('Today', { selector: 'time' })).toHaveAttribute('datetime', '2026-01-01');
});

it('opens search with slash outside editing fields and restores focus on Escape', async () => {
  await workspace();
  const origin = screen.getByRole('button', { name: task.title });
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey']) {
    fireEvent.keyDown(origin, { key: '/', [modifier]: true });
    expect(screen.queryByRole('searchbox')).toBeNull();
  }
  for (const element of ['input', 'textarea', 'div']) {
    const field = document.createElement(element);
    if (element === 'div') field.setAttribute('contenteditable', 'true');
    document.body.append(field);
    const target = element === 'div' ? field.appendChild(document.createElement('span')) : field;
    fireEvent.keyDown(target, { key: '/' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    field.remove();
  }
  origin.focus();
  fireEvent.keyDown(origin, { key: '/', shiftKey: true });
  const input = screen.getByRole('searchbox');
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: 'draft' } });
  fireEvent.keyDown(input, { key: 'Escape' });
  await waitFor(() => expect(origin).toHaveFocus());
  fireEvent.keyDown(origin, { key: '/' });
  expect(screen.getByRole('searchbox')).toHaveValue('');
});

it('leaves slash to the open completion dialog', async () => {
  await workspace([{ ...task, subtasks: [{ ...other, parentId: task.id }] }]);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Complete Review draft' }));
  const prompt = screen.getByRole('dialog', { name: 'Complete subtasks too?' });
  const cancel = within(prompt).getByRole('button', { name: 'Cancel' });
  cancel.focus();
  fireEvent.keyDown(cancel, { key: '/' });
  expect(screen.queryByRole('searchbox')).toBeNull();
  expect(cancel).toHaveFocus();
});

it('refreshes search after completing and undoing a result', async () => {
  const searchPath = '/api/v1/search?q=draft';
  let current = task;
  const reads = await workspace([task], undefined, false, (path) =>
    path === searchPath
      ? Response.json({
          items: [{ ...current, list: { id: listId, name: inbox.name }, parent: null }],
          nextCursor: null,
        })
      : undefined,
  );
  mutations
    .mockImplementationOnce(() => {
      current = { ...task, status: 'completed', version: 2 };
      return Response.json({ task: current, completion: event, seriesEnded: false });
    })
    .mockImplementationOnce(() => {
      current = { ...task, version: 3 };
      return Response.json({ task: current, reversion: { ...event, kind: 'reverted' } });
    });
  fireEvent.click(screen.getByRole('textbox', { name: 'Search tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'draft' } });
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Complete Review draft' }));
  expect(await screen.findByRole('checkbox', { checked: true })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  expect(await screen.findByRole('checkbox', { checked: false })).toBeEnabled();
  expect(reads.filter((path) => path === searchPath)).toHaveLength(3);
  expect(mutations.mock.calls).toEqual([
    [taskPath + '/complete', 'POST', { version: 1 }],
    [taskPath + '/undo', 'POST', { completionId: eventId }],
  ]);
});

it.each([400, 409])('restores preferences after a rejected save (%i)', async (status) => {
  const latest = { ...profile, dateFormat: 'MM/dd/yyyy', version: 3 };
  const reads = await workspace(undefined, undefined, false, (path) =>
    path === '/api/v1/me' && mutations.mock.calls.length ? Response.json(latest) : undefined,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  const format = screen.getByLabelText('Date format');
  expect(format).toHaveValue('dd/MM/yyyy');
  let respond!: (r: Response) => void;
  mutations.mockReturnValueOnce(
    new Promise((resolve) => {
      respond = resolve;
    }),
  );
  fireEvent.change(format, { target: { value: 'yyyy-MM-dd' } });
  expect(format).toHaveValue('yyyy-MM-dd');
  expect(mutations).toHaveBeenCalledWith('/api/v1/me', 'PATCH', {
    dateFormat: 'yyyy-MM-dd',
    version: 1,
  });
  respond(
    Response.json(
      { error: status === 409 ? 'version_conflict' : 'invalid_date_format' },
      { status },
    ),
  );
  await screen.findByText(status === 409 ? /changed elsewhere/ : /value is invalid/);
  const card = screen.getByRole('group', { name: 'Preferences' });
  expect(within(card).getByRole('alert')).toBeVisible();
  expect(format).toHaveValue(status === 409 ? latest.dateFormat : profile.dateFormat);
  clickButton('Dismiss');
  expect(within(card).queryByRole('alert')).toBeNull();
  expect(reads.filter((p) => p === '/api/v1/me')).toHaveLength(status === 409 ? 2 : 1);
  if (status === 409) {
    mutations.mockReturnValueOnce(Response.json({ ...latest, theme: 'dark', version: 4 }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Appearance' }), {
      target: { value: 'dark' },
    });
    await waitFor(() => expect(card).toHaveAttribute('aria-busy', 'false'));
    expect(mutations.mock.calls[1]).toEqual(['/api/v1/me', 'PATCH', { version: 3, theme: 'dark' }]);
  }
});

it('refreshes the open report for the selected range after a time-zone save commits', async () => {
  vi.spyOn(Temporal.Now, 'plainDateISO').mockReturnValue(Temporal.PlainDate.from('2026-03-29'));
  const updated = { ...profile, timeZone: 'Asia/Tokyo', version: 2 };
  const patch = Promise.withResolvers<Response>();
  const committedReport = Promise.withResolvers<Response>();
  const reportPath = '/api/v1/notifications/report?';
  const week = {
    ...emptyReport,
    range: { ...emptyReport.range, from: '2026-03-23', days: 7, timeZone: profile.timeZone },
    daily: emptyReport.daily.slice(-7),
  };
  let committed = false;
  const reads = await workspace(undefined, undefined, false, (path) => {
    if (!path.startsWith(reportPath)) return;
    if (committed) return committedReport.promise;
    return Response.json(
      path.includes('from=2026-03-23')
        ? week
        : {
            ...emptyReport,
            range: { ...emptyReport.range, timeZone: profile.timeZone },
          },
    );
  });
  mutations.mockReturnValueOnce(patch.promise);
  clickButton('Settings');
  const disclosure = screen.getByRole('button', { name: 'Report' });
  const panel = document.getElementById(disclosure.getAttribute('aria-controls')!)!;
  expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  expect(panel).not.toBeVisible();
  fireEvent.click(disclosure);
  expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  await within(panel).findByText('16/03/2026 – 29/03/2026 (UTC)');
  changeField('Report range', '7');
  await within(panel).findByText('23/03/2026 – 29/03/2026 (UTC)');

  changeField('Time zone', updated.timeZone);
  clickButton('Save time zone');
  expect(within(panel).getByText('Loading report…')).toBeVisible();
  expect(within(panel).queryByText(/\(UTC\)/)).toBeNull();
  committed = true;
  await act(async () => {
    patch.resolve(Response.json(updated));
    await patch.promise;
  });
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/me', 'PATCH', { timeZone: updated.timeZone, version: 1 }],
  ]);
  expect(within(panel).getByText('Loading report…')).toBeVisible();
  expect(within(panel).getByLabelText('Report range')).toHaveValue('7');
  expect(reads.filter((path) => path.startsWith(reportPath))).toEqual(
    ['2026-03-16', '2026-03-23', '2026-03-23', '2026-03-23'].map(
      (from) => reportPath + 'from=' + from + '&to=2026-03-29',
    ),
  );
  committedReport.resolve(
    Response.json({ ...week, range: { ...week.range, timeZone: updated.timeZone } }),
  );
  expect(await within(panel).findByText('23/03/2026 – 29/03/2026 (Asia/Tokyo)')).toBeVisible();
  fireEvent.click(disclosure);
  expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  expect(panel).not.toBeVisible();
});

it('preserves preference focus and sibling drafts through successive versioned saves', async () => {
  await workspace();
  clickButton('Settings');
  const zone = screen.getByLabelText('Time zone');
  const time = screen.getByLabelText('Default all-day reminder time');
  changeField('Default all-day reminder time', '07:15');
  changeField('Time zone', 'US/Eastern');
  const apply = screen.getByRole('button', { name: 'Save time zone' });
  apply.focus();
  const gate = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(gate.promise);
  fireEvent.click(apply);
  expect(apply).toHaveFocus();
  expect(apply).toBeEnabled();
  expect(zone).toHaveValue('America/New_York');
  expect(time).toHaveValue('07:15');
  fireEvent.click(apply);
  const updated = { ...profile, timeZone: 'America/New_York', version: 2 };
  gate.resolve(Response.json(updated));
  await waitFor(() =>
    expect(screen.getByRole('group', { name: 'Preferences' })).toHaveAttribute(
      'aria-busy',
      'false',
    ),
  );
  expect(apply).toHaveFocus();
  expect(apply).toHaveAttribute('aria-disabled', 'true');
  mutations.mockReturnValueOnce(
    Response.json({ ...updated, defaultAlldayReminderTime: '07:15', version: 3 }),
  );
  time.focus();
  fireEvent.submit(time.closest('form')!);
  await waitFor(() =>
    expect(screen.getByRole('group', { name: 'Preferences' })).toHaveAttribute(
      'aria-busy',
      'false',
    ),
  );
  expect(time).toHaveFocus();
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/me', 'PATCH', { timeZone: 'America/New_York', version: 1 }],
    ['/api/v1/me', 'PATCH', { defaultAlldayReminderTime: '07:15', version: 2 }],
  ]);
});

it('shows invalid time zones inline and keeps the task list usable', async () => {
  await workspace();
  clickButton('Settings');
  changeField('Time zone', 'Mars/Phobos');
  clickButton('Save time zone');
  expect(screen.getByRole('alert')).toHaveTextContent('Choose a valid regional time zone or UTC.');
  expect(mutations).not.toHaveBeenCalled();
  clickButton('Inbox');
  expect(await screen.findByText('1 open task')).toBeVisible();
});

it('switches browser zone, focuses the main heading and refetches tasks after confirmation', async () => {
  const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const other = browser === 'Asia/Tokyo' ? 'UTC' : 'Asia/Tokyo';
  const reads = await workspace(undefined, undefined, false, (path) =>
    path === '/api/v1/me' ? Response.json({ ...profile, timeZone: other }) : undefined,
  );
  const gate = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(gate.promise);
  const start = reads.length;
  clickButton('Switch');
  expect(screen.getByRole('heading', { name: 'Inbox' })).toHaveFocus();
  expect(reads.slice(start)).toEqual([]);
  gate.resolve(Response.json({ ...profile, timeZone: browser, version: 2 }));
  await waitFor(() => expect(reads.slice(start)).toEqual(['/api/v1/lists/' + listId + '/tasks']));
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/me', 'PATCH', { timeZone: browser, version: 1 }],
  ]);
});

it.each([
  ['MM/dd/yyyy', '01/15/2026', '01/04/2026'],
  ['yyyy-MM-dd', '2026-01-15', '2026-01-04'],
])(
  'applies %s, a Sunday week, a 12-hour clock, reminder defaults and the server theme',
  async (dateFormat, label, sunday) => {
    const timed: TaskDto = {
      ...dated,
      dateKind: 'datetime',
      dueDate: '2026-01-15',
      dueTime: '13:45:00',
    };
    const allDay = {
      ...dated,
      id: eventId,
      title: 'All day',
      reminders: [{ ...reminder, taskId: eventId, atTime: null }],
    };
    localStorage.setItem('brinketask.theme', 'light');
    await workspace([timed, allDay], undefined, false, (path) =>
      path === '/api/v1/me'
        ? Response.json({
            ...profile,
            dateFormat,
            weekStart: 7,
            timeFormat24h: false,
            defaultAlldayReminderTime: '07:15',
            theme: 'dark',
          })
        : undefined,
    );
    expect(document.documentElement).toHaveClass('dark');
    expect(localStorage.getItem('brinketask.theme')).toBe('dark');
    expect(screen.getByText(label + ', 01:45 PM')).toHaveAttribute(
      'datetime',
      '2026-01-15T13:45:00',
    );
    changeField('Add a task…', 'Plan next week');
    expect(screen.getByText(sunday)).toBeVisible();
    if (dateFormat === 'MM/dd/yyyy') {
      changeField('Add a task…', 'Plan 02/03/2026');
      expect(screen.getByText('02/03/2026')).toBeVisible();
    }
    fireEvent.click(screen.getByRole('button', { name: /^All day/ }));
    expect(
      screen.getByRole('group', {
        name:
          'Reminder for ' +
          (dateFormat === 'MM/dd/yyyy' ? '12/31/2025' : '2025-12-31') +
          ', 07:15 AM',
      }),
    ).toBeVisible();
    expect(screen.getByLabelText('Reminder time')).toHaveValue('07:15 AM');
    clickButton('Add reminder');
    expect(
      screen.getAllByLabelText('Reminder time').map((field) => (field as HTMLInputElement).value),
    ).toEqual(['07:15 AM', '07:15 AM']);
    clickButton('Choose Due date');
    expect(screen.getByText('Sun').nextElementSibling).toHaveTextContent('Mon');
  },
);

it('keeps a partial due date editable when selecting a repeat preset', async () => {
  await openEditor();
  changeField('Due date', '15/01/202');
  changeField('Repeat', 'monthly_on_day');
  expect(screen.getByLabelText('Due date')).toHaveValue('15/01/202');
  expect(screen.getByLabelText('Due date')).toBeInvalid();
  expect(screen.getByLabelText('Repeat')).toHaveValue('monthly_on_day');
});

it('guards recurrence preset defaults when a draft contains a partial date', () => {
  const { result } = renderHook(() => useSchedule(dated, profile));
  act(() => result.current.update({ date: '15/01/202', preset: 'monthly_on_day' }));
  expect(result.current.draft.date).toBe('15/01/202');
  expect(result.current.result.error).toBe('invalid_rrule');
});

it('enrolls from Add reminder after a grant and confirms subscription', async () => {
  await openEditor();
  vi.spyOn(push, 'supported').mockReturnValue(true);
  const requestPermission = vi.fn().mockResolvedValue('granted');
  vi.stubGlobal('Notification', { permission: 'default', requestPermission });
  vi.spyOn(push, 'config').mockResolvedValue({ configured: true, publicKey: 'fixture' });
  const registration = {} as ServiceWorkerRegistration;
  vi.spyOn(push, 'register').mockResolvedValue(registration);
  const subscribe = vi
    .spyOn(push, 'subscribe')
    .mockResolvedValue({} as Awaited<ReturnType<typeof push.subscribe>>);
  expect(screen.queryByText('Enable notifications')).toBeNull();
  clickButton('Add reminder');
  const enable = await screen.findByRole('button', { name: 'Enable notifications' });
  await waitFor(() => expect(enable).toBeEnabled());
  fireEvent.click(enable);
  const confirmation = await screen.findByText('Device settings saved.');
  expect(confirmation).toHaveAttribute('role', 'status');
  expect(requestPermission).toHaveBeenCalledTimes(1);
  expect(subscribe.mock.calls).toEqual([[profileId, 'fixture', expect.any(String), registration]]);
});

it('keeps focus on the date format select and applies its saved format to rows', async () => {
  await workspace([{ ...dated, dueDate: '2026-01-15' }]);
  clickButton('Settings');
  const select = screen.getByLabelText('Date format');
  select.focus();
  const gate = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(gate.promise);
  changeField('Date format', 'MM/dd/yyyy');
  expect(select).toBeEnabled();
  expect(select).toHaveFocus();
  gate.resolve(Response.json({ ...profile, dateFormat: 'MM/dd/yyyy', version: 2 }));
  await waitFor(() =>
    expect(screen.getByRole('group', { name: 'Preferences' })).toHaveAttribute(
      'aria-busy',
      'false',
    ),
  );
  expect(select).toHaveFocus();
  clickButton('Inbox');
  expect(await screen.findByText('01/15/2026')).toHaveAttribute('datetime', '2026-01-15');
});

it('shows the zone notice in Settings even when browser storage is unavailable', async () => {
  const blocked = () => {
    throw new DOMException('Storage unavailable', 'SecurityError');
  };
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);
  const zone =
    Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Tokyo' ? 'UTC' : 'Asia/Tokyo';
  await workspace(undefined, undefined, false, (path) =>
    path === '/api/v1/me'
      ? Response.json({ ...profile, timeZone: zone, theme: 'dark' })
      : undefined,
  );
  clickButton('Settings');
  const main = within(screen.getByRole('main'));
  expect(main.getByRole('button', { name: 'Switch' })).toBeVisible();
  expect(document.documentElement).toHaveClass('dark');
  fireEvent.click(main.getByRole('button', { name: 'Keep ' + zone }));
  expect(main.getByRole('heading', { name: 'Settings' })).toHaveFocus();
  expect(main.queryByRole('button', { name: 'Switch' })).toBeNull();
});

it('uses a midweek profile week start for Quick Add', async () => {
  await workspace(undefined, undefined, false, (path) =>
    path === '/api/v1/me' ? Response.json({ ...profile, weekStart: 3 }) : undefined,
  );
  changeField('Add a task…', 'Plan next week');
  expect(screen.getByRole('button', { name: 'Remove due date 07/01/2026' })).toBeVisible();
});

it.each([409, 500])(
  'rolls back optimistic checklist order and announces a rejected move (%i)',
  async (status) => {
    const item = {
      id: eventId,
      taskId,
      text: 'First',
      checked: false,
      checkedAt: null,
      sortKey: 'a0',
      version: 4,
      createdAt: stamp,
      updatedAt: stamp,
    };
    const second = { ...item, id: profileId, text: 'Second', sortKey: 'a1' };
    const row = { ...task, checklist: [item, second] };
    const reads = await workspace([row], () =>
      Response.json({ ...row, version: 2, checklist: [{ ...item, text: 'Latest' }, second] }),
    );
    clickButton(task.title);
    let finish!: (response: Response) => void;
    mutations.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.keyDown(screen.getByLabelText('Rename Second'), { key: 'ArrowUp', altKey: true });
    const names = () =>
      screen.getAllByRole('button', { name: /^Rename / }).map((b) => b.textContent);
    expect(names()).toEqual(['Second', 'First']);
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/checklist/reorder', 'POST', { itemIds: [profileId, eventId], taskVersion: 1 }],
    ]);
    finish(Response.json({ error: status === 409 ? 'version_conflict' : 'failed' }, { status }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      status === 409 ? 'changed elsewhere' : 'request failed',
    );
    expect(names()).toEqual([status === 409 ? 'Latest' : 'First', 'Second']);
    expect(reads.filter((r) => r === taskPath)).toHaveLength(status === 409 ? 1 : 0);
  },
);

it('edits child tasks from the parent, keeps add focus and restores a deleted child', async () => {
  const child = { ...task, id: eventId, parentId: task.id, title: 'Outline' };
  let current = task;
  await workspace([task], () => Response.json(current));
  clickButton(task.title);
  function enter(label: string, value: string) {
    const field = screen.getByRole('textbox', { name: label });
    field.focus();
    fireEvent.change(field, { target: { value } });
    fireEvent.keyDown(field, { key: 'Enter' });
  }
  function next(row: typeof child | undefined, reply: unknown) {
    mutations.mockImplementationOnce(() => {
      current = { ...task, subtasks: row ? [row] : [] };
      return Response.json(reply);
    });
  }
  next(child, child);
  enter('Add subtask', 'Outline');
  await screen.findByText('Added Outline');
  expect(screen.getByLabelText('Add subtask')).toHaveFocus();
  expect(mutations.mock.calls[0]).toEqual([
    '/api/v1/tasks',
    'POST',
    { id: expect.any(String) as unknown, title: 'Outline', parentId: taskId },
  ]);
  const renamed = { ...child, title: 'Proof', version: 2 };
  next(renamed, renamed);
  clickButton('Rename Outline');
  enter('Rename Outline', 'Proof');
  await screen.findByText('Changes saved');
  const childPath = '/api/v1/tasks/' + child.id;
  expect(mutations.mock.calls.at(-1)).toEqual([childPath, 'PATCH', { version: 1, title: 'Proof' }]);
  clickButton('Open Proof');
  expect(screen.getByLabelText('Title')).toHaveValue('Proof');
  clickButton('Back to Review draft');
  const completed = { ...renamed, status: 'completed' as const, version: 3 };
  next(completed, { task: completed, completion: event, seriesEnded: false });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Proof' }));
  await screen.findByText('Task completed');
  expect(screen.getByRole('checkbox', { name: 'Proof' })).toBeChecked();
  const reopened = { ...renamed, version: 4 };
  next(reopened, { task: reopened, reversion: { ...event, kind: 'reverted' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Proof' }));
  await screen.findByText('Changes saved');
  expect(mutations.mock.calls.at(-1)).toEqual([
    childPath + '/undo',
    'POST',
    { completionId: eventId },
  ]);
  next(undefined, { id: child.id, version: 5, deletedAt: stamp });
  clickButton('Delete Proof');
  await screen.findByText('Deleted Proof');
  expect(screen.queryByRole('checkbox', { name: 'Proof' })).toBeNull();
  next(reopened, reopened);
  clickButton('Undo');
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Proof' })).toBeEnabled());
  expect(mutations.mock.calls.at(-1)).toEqual([childPath + '/restore', 'POST', { version: 5 }]);
});

it('versions checklist add, rename, toggle, delete and Undo', async () => {
  let current = task;
  await workspace([task], () => Response.json(current));
  clickButton(task.title);
  const item = {
    id: eventId,
    taskId,
    text: 'Draft',
    checked: false,
    checkedAt: null,
    sortKey: 'a0',
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
  function next(items: TaskDto['checklist']) {
    mutations.mockImplementationOnce(() => {
      current = { ...current, checklist: items, version: current.version + 1 };
      return Response.json({ taskVersion: current.version });
    });
  }
  function enter(label: string, value: string) {
    changeField(label, value);
    fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' });
  }
  next([item]);
  enter('Add checklist item', 'Draft');
  await screen.findByText('Added Draft');
  const path = taskPath + '/checklist';
  expect(mutations.mock.calls[0]).toEqual([
    path,
    'POST',
    { id: expect.any(String) as unknown, text: 'Draft', taskVersion: 1 },
  ]);
  const renamed = { ...item, text: 'Read', version: 2 };
  next([renamed]);
  clickButton('Rename Draft');
  enter('Rename Draft', 'Read');
  await screen.findByText('Changes saved');
  expect(mutations.mock.calls.at(-1)).toEqual([
    path + '/' + eventId,
    'PATCH',
    { version: 1, text: 'Read', taskVersion: 2 },
  ]);
  const checked = { ...renamed, checked: true, version: 3 };
  next([checked]);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Read' }));
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Read' })).toBeEnabled());
  expect(mutations.mock.calls.at(-1)).toEqual([
    path + '/' + eventId,
    'PATCH',
    { version: 2, checked: true, taskVersion: 3 },
  ]);
  fireEvent.click(screen.getByLabelText('Options for Read'));
  next([]);
  clickButton('Delete');
  await screen.findByText('Deleted Read');
  expect(mutations.mock.calls.at(-1)).toEqual([path + '/' + eventId, 'DELETE', { taskVersion: 4 }]);
  next([checked]);
  clickButton('Undo');
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Read' })).toBeChecked());
  expect(mutations.mock.calls.at(-1)).toEqual([
    path,
    'POST',
    {
      id: expect.any(String) as unknown,
      text: 'Read',
      checked: true,
      sortKey: 'a0',
      taskVersion: 5,
    },
  ]);
});

it('reopens a previously completed child with its stored version', async () => {
  const child = {
    ...task,
    id: eventId,
    parentId: task.id,
    title: 'Outline',
    status: 'completed' as const,
    version: 7,
  };
  const parent = { ...task, subtasks: [child] };
  await workspace([parent], () =>
    Response.json({ ...parent, subtasks: [{ ...child, status: 'open', version: 8 }] }),
  );
  clickButton(task.title);
  mutations.mockReturnValueOnce(Response.json({ ...child, status: 'open', version: 8 }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Outline' }));
  await screen.findByText('Changes saved');
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/tasks/' + eventId + '/reopen', 'POST', { version: 7 }],
  ]);
  expect(screen.getByRole('checkbox', { name: 'Outline' })).not.toBeChecked();
});

it('keeps the parent breadcrumb destination open across a Today refresh', async () => {
  const child = { ...other, parentId: task.id, parent: { id: task.id, title: task.title } };
  const parent = { ...task, subtasks: [child] };
  const reads = await workspace([], undefined, false, (path) => {
    if (path === todayPath) return Response.json({ overdue: [], today: [child] });
    if (path === taskPath) return Response.json(parent);
  });
  clickButton('Today');
  fireEvent.click(await screen.findByText(child.title));
  clickButton('Back to ' + task.title);
  await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue(task.title));
  const start = reads.length;
  showTab();
  await waitFor(() => expect(reads.slice(start)).toContain(taskPath));
  await waitFor(() => expect(screen.getByLabelText('Open ' + child.title)).toBeEnabled());
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
});

it('keeps a failed checklist addition editable for retry', async () => {
  await workspace();
  clickButton(task.title);
  mutations.mockReturnValueOnce(Response.json({ error: 'failed' }, { status: 500 }));
  const input = screen.getByLabelText('Add checklist item');
  changeField('Add checklist item', 'Keep this draft');
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByRole('alert');
  expect(input).toHaveValue('Keep this draft');
  expect(screen.queryByRole('checkbox', { name: 'Keep this draft' })).toBeNull();
});

it('refreshes Today after deleting and restoring its dated child from the parent', async () => {
  const child = { ...other, parentId: task.id, dueDate: '2026-01-01', dateKind: 'allday' as const };
  let deleted = false;
  const parent = () => ({ ...task, subtasks: deleted ? [] : [child] });
  await workspace([], undefined, false, (path) => {
    if (path === todayPath) return todayRows(...(deleted ? [] : [child]));
    if (path === taskPath) return Response.json(parent());
  });
  clickButton('Today');
  fireEvent.click(await screen.findByText(child.title));
  clickButton('Back to parent task');
  const remove = await screen.findByRole('button', { name: 'Delete ' + child.title });
  await waitFor(() => expect(remove).toBeEnabled());
  mutations.mockImplementationOnce(() => {
    deleted = true;
    return Response.json({ id: child.id, version: 2, deletedAt: stamp });
  });
  fireEvent.click(remove);
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await waitFor(() => expect(undo).toBeEnabled());
  expect(screen.queryByLabelText('Complete ' + child.title)).toBeNull();
  mutations.mockImplementationOnce(() => {
    deleted = false;
    return Response.json({ ...child, version: 3 });
  });
  fireEvent.click(undo);
  await screen.findByLabelText('Complete ' + child.title);
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
});

it('refreshes the live parent when a subtask mutation reports a missing child', async () => {
  const child = { ...other, parentId: task.id };
  const reads = await workspace([{ ...task, subtasks: [child] }], () => Response.json(task));
  clickButton(task.title);
  mutations.mockReturnValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
  fireEvent.click(screen.getByRole('checkbox', { name: child.title }));
  expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
  expect(screen.getByRole('button', { name: task.title })).toHaveAttribute('aria-current', 'true');
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
  expect(screen.queryByLabelText('Open ' + child.title)).toBeNull();
  expect(reads.slice(5)).toEqual([taskPath]);
});

it('prunes a missing selected subtask from the cached list parent', async () => {
  const child = { ...other, parentId: task.id };
  const missing = () => Response.json({ error: 'not_found' }, { status: 404 });
  await workspace([{ ...task, subtasks: [child] }], undefined, false, (path) =>
    path === '/api/v1/tasks/' + child.id ? missing() : undefined,
  );
  clickButton(task.title);
  clickButton('Open ' + child.title);
  mutations.mockReturnValueOnce(missing());
  clickButton('Save changes');
  expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
  expect(screen.queryByLabelText('Title')).toBeNull();
  clickButton(task.title);
  expect(screen.queryByLabelText('Open ' + child.title)).toBeNull();
});

it('keeps the breadcrumb parent open in Today when Undo reports a deleted child', async () => {
  const child = { ...other, parentId: task.id, parent: { id: task.id, title: task.title } };
  let children = [child];
  await workspace([], undefined, false, (path) => {
    if (path === todayPath) return Response.json({ overdue: [], today: children });
    if (path === taskPath) return Response.json({ ...task, subtasks: children });
  });
  clickButton('Today');
  fireEvent.click(await screen.findByText(child.title));
  clickButton('Back to ' + task.title);
  const remove = await screen.findByRole('button', { name: 'Delete ' + child.title });
  await waitFor(() => expect(remove).toBeEnabled());
  mutations.mockImplementationOnce(() => {
    children = [];
    return Response.json({ id: child.id, version: 2, deletedAt: stamp });
  });
  fireEvent.click(remove);
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await waitFor(() => expect(undo).toBeEnabled());
  mutations.mockReturnValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
  fireEvent.click(undo);
  expect(await screen.findByRole('alert')).toHaveTextContent('no longer available');
  expect(screen.getByLabelText('Title')).toHaveValue(task.title);
  expect(screen.queryByLabelText('Complete ' + child.title)).toBeNull();
  expect(screen.queryByLabelText('Open ' + child.title)).toBeNull();
});

function checklistItem(id: string, text: string, sortKey = 'a0'): TaskDto['checklist'][number] {
  return {
    id,
    taskId,
    text,
    sortKey,
    checked: false,
    checkedAt: null,
    version: 1,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

it('keeps the mobile sheet open when Escape cancels a rename or closes checklist options', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 760px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const child = { ...other, parentId: task.id };
  await workspace([{ ...task, subtasks: [child], checklist: [checklistItem(eventId, 'Outline')] }]);
  clickButton(task.title);
  const sheet = screen.getByRole('dialog');
  for (const name of [child.title, 'Outline']) {
    const label = 'Rename ' + name;
    clickButton(label);
    changeField(label, 'Discard this');
    fireEvent.keyDown(screen.getByRole('textbox', { name: label }), { key: 'Escape' });
    expect(within(sheet).getByRole('button', { name: label })).toHaveFocus();
  }
  const options = within(sheet).getByLabelText('Options for Outline');
  fireEvent.click(options);
  const menu = options.closest('details')!;
  const remove = within(menu).getByRole('button', { name: 'Delete' });
  remove.focus();
  fireEvent.keyDown(remove, { key: 'Escape' });
  expect(menu.open).toBe(false);
  expect(options).toHaveFocus();
  fireEvent.click(options);
  remove.focus();
  within(sheet).getByLabelText('Add checklist item').focus();
  expect(menu.open).toBe(false);
  expect(mutations).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByLabelText('Add checklist item'), { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['subtask', 'checklist item'])(
  'focuses the next, previous or add control after deleting a %s',
  async (kind) => {
    const names = ['First', 'Middle', 'Last'];
    const ids = [eventId, other.id, profileId];
    let parent = {
      ...task,
      subtasks:
        kind === 'subtask'
          ? names.map((title, i) => ({ ...task, id: ids[i]!, parentId: task.id, title }))
          : [],
      checklist:
        kind === 'checklist item'
          ? names.map((text, i) => checklistItem(ids[i]!, text, 'a' + i))
          : [],
    };
    await workspace([parent], () => Response.json(parent));
    clickButton(task.title);
    for (const [name, next] of [
      ['Middle', 'Last'],
      ['Last', 'First'],
      ['First', ''],
    ] as const) {
      mutations.mockImplementationOnce(() => {
        parent = {
          ...parent,
          subtasks: parent.subtasks.filter((r) => r.title !== name),
          checklist: parent.checklist.filter((r) => r.text !== name),
        };
        return Response.json({ id: ids[names.indexOf(name)], version: 2, deletedAt: stamp });
      });
      let remove: HTMLElement;
      if (kind === 'checklist item') {
        const options = screen.getByLabelText('Options for ' + name);
        fireEvent.click(options);
        remove = within(options.closest('details')!).getByRole('button', { name: 'Delete' });
      } else remove = screen.getByRole('button', { name: 'Delete ' + name });
      remove.focus();
      fireEvent.click(remove);
      await screen.findByText('Deleted ' + name);
      expect(
        next ? screen.getByRole('checkbox', { name: next }) : screen.getByLabelText('Add ' + kind),
      ).toHaveFocus();
    }
  },
);

it('appends a restored checklist item when a sibling now occupies its old sort key', async () => {
  const item = checklistItem(eventId, 'Review');
  const sibling = checklistItem(profileId, 'Proofread');
  let parent = { ...task, checklist: [item] };
  await workspace([parent], () => Response.json(parent));
  clickButton(task.title);
  fireEvent.click(screen.getByLabelText('Options for Review'));
  mutations.mockImplementationOnce(() => {
    parent = { ...parent, version: 2, checklist: [] };
    return Response.json({});
  });
  clickButton('Delete');
  await screen.findByText('Deleted Review');
  parent = { ...parent, version: 3, checklist: [sibling] };
  mutations.mockImplementationOnce((_path, _method, body) => {
    parent = {
      ...parent,
      version: 4,
      checklist: [sibling, { ...item, id: String(body.id), sortKey: 'a1' }],
    };
    return Response.json({});
  });
  clickButton('Undo');
  await screen.findByRole('checkbox', { name: 'Review' });
  expect(mutations.mock.calls.at(-1)).toEqual([
    taskPath + '/checklist',
    'POST',
    { id: expect.any(String) as unknown, text: item.text, checked: false, taskVersion: 3 },
  ]);
});

it.each([
  ['Add subtask', 409, 'id_conflict'],
  ['Add checklist item', 409, 'id_conflict'],
  ['Add subtask', 408, 'failed'],
  ['Add checklist item', 500, 'failed'],
] as const)('retries %s with the appropriate create ID after %i', async (label, status, error) => {
  await workspace([task], () => Response.json(task));
  clickButton(task.title);
  const input = screen.getByLabelText(label);
  changeField(label, 'First draft');
  mutations.mockReturnValueOnce(Response.json({ error }, { status }));
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByRole('alert');
  const first = mutations.mock.calls[0]![2].id;
  expect(first).toEqual(expect.any(String));
  expect(input).toHaveValue('First draft');
  mutations.mockReturnValueOnce(Response.json(task));
  fireEvent.keyDown(input, { key: 'Enter' });
  await screen.findByText('Added First draft');
  const retry = mutations.mock.calls[1]![2].id;
  if (status === 409) expect(retry).not.toBe(first);
  else expect(retry).toBe(first);
});

it('reorders by keyboard at both ends and restores the previous order after a failed write', async () => {
  const other = { ...task, id: eventId, title: 'Second', sortKey: 'a1' };
  await workspace([task, other]);
  mutations.mockImplementationOnce((_path, _method, body) =>
    Response.json({ ...other, ...body, version: 2 }),
  );
  const row = screen.getByRole('button', { name: 'Second' });
  fireEvent.keyDown(row, { key: 'ArrowUp', altKey: true });
  await waitFor(() =>
    expect(mutations).toHaveBeenCalledWith('/api/v1/tasks/' + eventId, 'PATCH', {
      version: other.version,
      sortKey: 'Zz',
    }),
  );
  await waitFor(() => expect(document.querySelector('li button[id^="task-"]')).toBe(row));
  await waitFor(() => expect(screen.getByLabelText('Add a task…')).not.toHaveAttribute('readonly'));
  mutations.mockImplementationOnce(() => Response.error());
  fireEvent.keyDown(row, { key: 'ArrowDown', altKey: true });

  await waitFor(() =>
    expect(mutations).toHaveBeenLastCalledWith('/api/v1/tasks/' + eventId, 'PATCH', {
      version: 2,
      sortKey: 'a1',
    }),
  );
  await waitFor(() => expect(document.querySelector('li button[id^="task-"]')).toBe(row));
});

it('moves a selection only to another list and restores both original keys with Undo', async () => {
  const other = { ...task, id: profileId, title: 'Second', sortKey: 'a5' };
  await workspace([task, other], undefined, true);
  const row = screen.getByRole('button', { name: task.title });
  fireEvent.click(row, { ctrlKey: true });
  fireEvent.click(screen.getByRole('button', { name: 'Second' }), { ctrlKey: true });
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(row.closest('li')!, { dataTransfer });
  const target = screen.getByRole('button', { name: 'Roadmap' });
  expect(fireEvent.dragOver(screen.getByRole('button', { name: 'Inbox' }), { dataTransfer })).toBe(
    true,
  );
  expect(fireEvent.dragOver(target, { dataTransfer })).toBe(false);
  mutations.mockImplementation((path, _method, body) =>
    Response.json({
      ...(path.endsWith(taskId) ? task : other),
      ...body,
      version: Number(body.version) + 1,
    }),
  );
  fireEvent.drop(target, { dataTransfer });
  await screen.findByText('Moved to Roadmap');
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByRole('button', { name: 'Second' });
  expect(mutations.mock.calls.map((call) => call[2])).toEqual([
    { version: task.version, listId: eventId },
    { version: other.version, listId: eventId },
    { version: task.version + 1, listId, sortKey: task.sortKey },
    { version: other.version + 1, listId, sortKey: other.sortKey },
  ]);
});

it.each(['n', 'q'])('focuses Quick Add with %s and respects editors and dialogs', async (key) => {
  await workspace();
  const input = screen.getByLabelText('Add a task…');
  fireEvent.keyDown(document.body, { key });
  expect(input).toHaveFocus();
  for (const tag of ['input', 'textarea', 'div']) {
    const editor = document.body.appendChild(document.createElement(tag));
    editor.tabIndex = 0;
    if (tag === 'div') editor.setAttribute('contenteditable', 'true');
    editor.focus();
    fireEvent.keyDown(editor, { key });
    expect(editor).toHaveFocus();
    editor.remove();
  }
  const dialog = document.body.appendChild(document.createElement('div'));
  dialog.setAttribute('role', 'dialog');
  fireEvent.keyDown(document.body, { key });
  expect(input).not.toHaveFocus();
  dialog.remove();
});

it.each(['Inbox', 'Today'])('reorders siblings in detail opened from %s', async (view) => {
  const first = { ...other, parentId: task.id };
  const second = { ...first, id: eventId, title: 'Another child', sortKey: 'a1' };
  const parent = { ...task, subtasks: [first, second] };
  const updated = { ...second, sortKey: 'Zz', version: 2 };
  const fresh = { ...parent, subtasks: [updated, first] };
  await workspace(
    [parent],
    () => Response.json(fresh),
    true,
    (path) =>
      path === todayPath ? todayRows(mutations.mock.calls.length ? fresh : parent) : undefined,
  );
  if (view === 'Today') clickButton('Today');
  fireEvent.click(await screen.findByText(task.title));
  const rename = screen.getByRole('button', { name: 'Rename Another child' });
  const dataTransfer = { setData: vi.fn() };
  const handle = rename.parentElement!.querySelector('[draggable=true]')!;
  expect(handle).toBeInTheDocument();
  fireEvent.dragStart(handle, { dataTransfer });
  expect(
    fireEvent.dragOver(screen.getByRole('button', { name: 'Roadmap' }), { dataTransfer }),
  ).toBe(true);
  fireEvent.dragEnd(handle);
  rename.focus();
  mutations.mockReturnValueOnce(Response.json(updated));
  fireEvent.keyDown(rename, { key: 'ArrowUp', altKey: true });
  await screen.findByText('Moved Another child to position 1');
  await waitFor(() => expect(rename).toHaveFocus());
  expect(screen.getAllByRole('button', { name: /^Rename / })[0]).toBe(rename);
  fireEvent.click(rename);
  expect(
    screen.getByRole('textbox', { name: 'Rename Another child' }).closest('[draggable=true]'),
  ).toBeNull();
  expect(mutations.mock.calls).toEqual([
    ['/api/v1/tasks/' + second.id, 'PATCH', { version: second.version, sortKey: 'Zz' }],
  ]);
});

it('reloads a conflicted row and keeps the authoritative order', async () => {
  const fresh = { ...task, title: 'Changed elsewhere', sortKey: 'a3', version: 2 };
  const reads = await workspace([task, { ...other, sortKey: 'a1' }], () => Response.json(fresh));
  mutations.mockReturnValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }));
  fireEvent.keyDown(screen.getByRole('button', { name: task.title }), {
    key: 'ArrowDown',
    altKey: true,
  });
  await screen.findByText('This task changed elsewhere. Review the latest version and try again.');
  expect(reads.at(-1)).toBe(taskPath);
  expect(
    [...document.querySelectorAll('li button[id^="task-"]')].map((el) =>
      el.getAttribute('aria-label'),
    ),
  ).toEqual([other.title, fresh.title]);
});

it('makes space between tied neighbors without changing their order', () => {
  const rows = [
    { id: 'one', sortKey: 'a0' },
    { id: 'two', sortKey: 'a0' },
    { id: 'three', sortKey: 'a1' },
  ];
  expect(reorderPlan(rows, 2, 1)).toEqual([
    { row: rows[0], sortKey: 'Zy' },
    { row: rows[2], sortKey: 'Zz' },
  ]);
});

async function openRowOptions(title: string) {
  const summary = screen.getByLabelText('Task actions for ' + title);
  fireEvent.click(summary);
  const menu = within(screen.getByRole('menu'));
  await menu.findByRole('menuitem', { name: 'Move down' });
  return { menu, summary };
}

it('keeps focus on row options after Move down and Move up', async () => {
  await workspace([task, { ...other, sortKey: 'a1' }]);
  mutations.mockImplementation((_path, _method, body) =>
    Response.json({ ...task, ...body, version: Number(body.version) + 1 }),
  );
  for (const [action, position] of [
    ['Move down', 2],
    ['Move up', 1],
  ] as const) {
    const { menu, summary } = await openRowOptions(task.title);
    fireEvent.click(menu.getByRole('menuitem', { name: action }));
    await screen.findByText('Moved ' + task.title + ' to position ' + position);
    expect(document.querySelectorAll('li button[id^="task-"]')[position - 1]).toHaveTextContent(
      task.title,
    );
    expect(summary).toHaveFocus();
  }
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'PATCH', { version: 1, sortKey: 'a2' }],
    [taskPath, 'PATCH', { version: 2, sortKey: 'a0' }],
  ]);
});

it.each(['next', 'previous', 'empty', 'smart'])(
  'restores focus after a row menu move (%s)',
  async (mode) => {
    const rows = mode === 'empty' ? [task] : mode === 'previous' ? [other, task] : [task, other];
    const moved = { ...task, listId: eventId, version: 2 };
    await workspace(rows, undefined, true, (path) =>
      path === todayPath ? todayRows(mutations.mock.calls.length ? moved : task, other) : undefined,
    );
    if (mode === 'smart') {
      clickButton('Today');
      await screen.findByText(task.title);
    }
    mutations.mockReturnValueOnce(Response.json(moved));
    const { summary, menu } = await openRowOptions(task.title);
    fireEvent.click(
      menu.queryByRole('menuitem', { name: 'Move selected tasks' }) ??
        menu.getByRole('menuitem', { name: 'Move to list' }),
    );
    fireEvent.click(menu.getByRole('menuitem', { name: 'Roadmap' }));
    await screen.findByText('Moved to Roadmap');
    const target =
      mode === 'smart'
        ? summary
        : mode === 'empty'
          ? screen.getByLabelText('Add a task…')
          : screen.getByRole('button', { name: other.title });
    expect(target).toHaveFocus();
    expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { version: 1, listId: eventId }]]);
  },
);

it('keeps drop feedback when crossing children or leaving a previous target', async () => {
  const third = { ...task, id: profileId, title: 'Third', sortKey: 'a2' };
  await workspace([task, { ...other, sortKey: 'a1' }, third], undefined, true);
  const rows = [...document.querySelectorAll<HTMLLIElement>('.task-list li')];
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(rows[2]!, { dataTransfer });
  const drag = (target: Element, type: string, relatedTarget: Node | null = null) =>
    fireEvent(
      target,
      new MouseEvent(type, { bubbles: true, cancelable: true, clientY: -1, relatedTarget }),
    );
  drag(rows[0]!, 'dragover');
  expect(rows[0]!.style.boxShadow).toContain('var(--primary)');
  drag(rows[0]!, 'dragleave', within(rows[0]!).getByRole('button', { name: task.title }));
  expect(rows[0]!.style.boxShadow).toContain('var(--primary)');
  drag(rows[1]!, 'dragover');
  drag(rows[0]!, 'dragleave', rows[1]);
  expect(rows[1]!.style.boxShadow).toContain('var(--primary)');
  drag(rows[1]!, 'dragleave', document.body);
  expect(rows[1]!.style.boxShadow).toBe('');

  const list = screen.getByRole('button', { name: 'Roadmap' });
  const target = list.parentElement!;
  drag(list, 'dragover');
  expect(target).toHaveClass('ring-2');
  drag(target, 'dragleave', list);
  expect(target).toHaveClass('ring-2');
  drag(screen.getByRole('button', { name: 'Inbox' }), 'dragleave', list);
  expect(target).toHaveClass('ring-2');
  drag(target, 'dragleave', document.body);
  expect(target).not.toHaveClass('ring-2');
});

it('drags the task in the second Today section and omits unavailable subtask options', async () => {
  const child = {
    ...task,
    id: profileId,
    parentId: task.id,
    title: 'Child',
    parent: { id: task.id, title: task.title },
  };
  await workspace([], undefined, true, (path) =>
    path === todayPath
      ? Response.json({
          overdue: [{ ...task, parent: null }],
          today: [{ ...other, parent: null }, child],
        })
      : undefined,
  );
  clickButton('Today');
  const row = (await screen.findByText(other.title)).closest('li')!;
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(row, { dataTransfer });
  expect(dataTransfer.setData.mock.calls).toEqual([['text/plain', other.id]]);
  expect(screen.getByLabelText('Complete Child')).toBeVisible();
  expect(screen.getByLabelText('Task actions for Child')).toBeVisible();
  fireEvent.click(within(row).getByRole('button', { name: new RegExp('^' + other.title) }));
  expect(row.querySelectorAll('[aria-haspopup=menu],summary')).toHaveLength(1);
});

it.each([1, 2])('undoes only the %i successful writes in a partial batch move', async (count) => {
  const rows = [
    task,
    { ...other, sortKey: 'a1' },
    { ...task, id: profileId, title: 'Last', sortKey: 'a2' },
  ].slice(0, count + 1);
  let stored = rows;
  await workspace(rows, undefined, true, (path) =>
    path === '/api/v1/lists/' + listId + '/tasks'
      ? Response.json({ tasks: stored.filter((r) => r.listId === listId) })
      : undefined,
  );
  for (const row of rows) {
    const title = screen.getByRole('button', { name: row.title });
    expect(title).not.toHaveAttribute('aria-pressed');
    fireEvent.click(title, { ctrlKey: true });
    expect(title).toHaveAccessibleDescription('Inbox Selected');
  }
  mutations.mockImplementation((path, _method, body) => {
    const row = stored.find((row) => path.endsWith(row.id))!;
    if (row.id === rows[count]!.id)
      return Response.json({ error: 'version_conflict' }, { status: 409 });
    const updated = {
      ...row,
      listId: String(body.listId),
      sortKey: typeof body.sortKey === 'string' ? body.sortKey : 'a9',
      version: row.version + 1,
    };
    stored = stored.map((r) => (r.id === row.id ? updated : r));
    return Response.json(updated);
  });
  const { menu } = await openRowOptions(task.title);
  fireEvent.click(
    menu.queryByRole('menuitem', { name: 'Move selected tasks' }) ??
      menu.getByRole('menuitem', { name: 'Move to list' }),
  );
  fireEvent.click(menu.getByRole('menuitem', { name: 'Roadmap' }));
  await screen.findByText(
    'Moved ' +
      count +
      (count === 1 ? ' task' : ' tasks') +
      ' to Roadmap. The remaining tasks could not be moved.',
  );
  const undo = screen.getByRole('button', { name: 'Undo' });
  await waitFor(() => expect(undo).toBeEnabled());
  expect(screen.getByRole('button', { name: rows[count]!.title })).toHaveFocus();
  fireEvent.click(undo);
  await screen.findByText(rows.length + ' open tasks');
  expect(mutations.mock.calls).toEqual([
    ...rows.map((row) => ['/api/v1/tasks/' + row.id, 'PATCH', { version: 1, listId: eventId }]),
    ...rows
      .slice(0, count)
      .map((row) => [
        '/api/v1/tasks/' + row.id,
        'PATCH',
        { version: 2, listId, sortKey: row.sortKey },
      ]),
  ]);
  expect(
    [...document.querySelectorAll('li button[id^="task-"]')].map((el) =>
      el.getAttribute('aria-label'),
    ),
  ).toEqual(rows.map((row) => row.title));
});

it('reloads after an Undo conflict and still restores the other moved task', async () => {
  const second = { ...other, sortKey: 'a1' };
  const path = '/api/v1/lists/' + listId + '/tasks';
  const restored = { ...second, version: 3 };
  const reads = await workspace([task, second], undefined, true, (url) =>
    url === path && mutations.mock.calls.length ? Response.json({ tasks: [restored] }) : undefined,
  );
  for (const row of [task, second])
    fireEvent.click(screen.getByRole('button', { name: row.title }), { ctrlKey: true });
  mutations
    .mockReturnValueOnce(Response.json({ ...task, listId: eventId, version: 2 }))
    .mockReturnValueOnce(Response.json({ ...second, listId: eventId, version: 2 }))
    .mockReturnValueOnce(Response.json({ error: 'version_conflict' }, { status: 409 }))
    .mockReturnValueOnce(Response.json(restored));
  const { menu } = await openRowOptions(task.title);
  fireEvent.click(
    menu.queryByRole('menuitem', { name: 'Move selected tasks' }) ??
      menu.getByRole('menuitem', { name: 'Move to list' }),
  );
  fireEvent.click(menu.getByRole('menuitem', { name: 'Roadmap' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await screen.findByText('This task changed elsewhere. Review the latest version and try again.');
  expect(reads.slice(5)).toEqual([path]);
  expect(await screen.findByRole('button', { name: second.title })).toBeVisible();
  expect(screen.queryByRole('button', { name: task.title })).toBeNull();
  expect(mutations.mock.calls.slice(2)).toEqual([
    [taskPath, 'PATCH', { version: 2, listId, sortKey: task.sortKey }],
    ['/api/v1/tasks/' + second.id, 'PATCH', { version: 2, listId, sortKey: second.sortKey }],
  ]);
});

it('stops a batch move when the session expires', async () => {
  const rows = [task, other, { ...task, id: profileId, title: 'Last' }];
  const reads = await workspace(rows, undefined, true);
  for (const row of rows)
    fireEvent.click(screen.getByRole('button', { name: row.title }), { ctrlKey: true });
  mutations
    .mockReturnValueOnce(Response.json({ ...task, listId: eventId, version: 2 }))
    .mockReturnValueOnce(Response.json({ error: 'unauthenticated' }, { status: 401 }));
  const { menu } = await openRowOptions(task.title);
  fireEvent.click(
    menu.queryByRole('menuitem', { name: 'Move selected tasks' }) ??
      menu.getByRole('menuitem', { name: 'Move to list' }),
  );
  fireEvent.click(menu.getByRole('menuitem', { name: 'Roadmap' }));
  await screen.findByRole('link', { name: 'Sign in' });
  expect(mutations.mock.calls).toEqual([
    [taskPath, 'PATCH', { version: 1, listId: eventId }],
    ['/api/v1/tasks/' + other.id, 'PATCH', { version: 1, listId: eventId }],
  ]);
  expect(reads.slice(5)).toEqual([]);
});

it('reports Completed Quick Add errors in the view and locks same-tick submissions', async () => {
  await workspace([], undefined, false, (path) =>
    path === '/api/v1/views/completed' ? Response.json({ items: [], nextCursor: null }) : undefined,
  );
  clickButton('Completed');
  const main = within(screen.getByRole('main'));
  const input = main.getByLabelText('Add a task…');
  changeField('Add a task…', 'Review the outline');
  const form = input.closest('form')!;
  const failure = Promise.withResolvers<Response>();
  mutations.mockReturnValueOnce(failure.promise);
  act(() => {
    fireEvent.submit(form);
    fireEvent.submit(form);
  });
  await respond(failure, Response.json({ error: 'invalid_title' }, { status: 400 }));
  await waitFor(() => expect(main.getByRole('alert')).toHaveTextContent('Enter a task title.'));
  expect(input).toHaveValue('Review the outline');
  expect(mutations).toHaveBeenCalledTimes(1);

  mutations.mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  fireEvent.submit(form);
  const confirmation = await main.findByText('Added to Inbox');
  expect(confirmation.closest('[role="status"]')).toBeInTheDocument();
  expect(input).toHaveValue('');
  expect(mutations.mock.calls[1]).toEqual([
    '/api/v1/tasks',
    'POST',
    { id: expect.any(String) as unknown, listId, title: 'Review the outline' },
  ]);
});

it.each([
  ['Review draft', 'Inbox', listId],
  ['Review draft ^Roadmap', 'Roadmap', eventId],
])('confirms the destination of a Today Quick Add for %s', async (draft, list, destination) => {
  await workspace([], undefined, true, (path) => (path === todayPath ? todayRows() : undefined));
  clickButton('Today');
  const input = screen.getByLabelText('Add a task…');
  await waitFor(() => expect(input).not.toHaveAttribute('readonly'));
  changeField('Add a task…', draft);
  mutations.mockImplementationOnce((_path, _method, body) => Response.json({ ...task, ...body }));
  fireEvent.submit(input.closest('form')!);
  expect(
    (await screen.findByText('Added to ' + list)).closest('[role="status"]'),
  ).toBeInTheDocument();
  expect(mutations.mock.calls).toEqual([
    [
      '/api/v1/tasks',
      'POST',
      { id: expect.any(String) as unknown, listId: destination, title: 'Review draft' },
    ],
  ]);
  expect(input).toHaveValue('');
});

it('navigates the task menu and restores focus after a submenu', async () => {
  await workspace();
  const title = await screen.findByRole('button', { name: task.title });
  fireEvent.keyDown(title, { key: 'F10', shiftKey: true });
  const first = screen.getByRole('menuitem', { name: 'Due date' });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first, { key: 'End' });
  expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Home' });
  fireEvent.keyDown(first, { key: 'ArrowRight' });
  expect(screen.getByRole('menuitem', { name: 'Today' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
  expect(screen.getByRole('menuitem', { name: 'Tomorrow' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(title).toHaveFocus();
});

it('ranges across visible rows and undoes successful edits around a conflict', async () => {
  const rows = [
    task,
    { ...task, id: eventId, title: 'Outline' },
    { ...task, id: profileId, title: 'Publish' },
  ];
  await workspace(rows);
  const title = await screen.findByRole('button', { name: task.title });
  const last = screen.getByRole('button', { name: 'Publish' });
  fireEvent.click(title, { metaKey: true });
  expect(fireEvent.mouseDown(last, { shiftKey: true })).toBe(false);
  expect(fireEvent.click(last, { shiftKey: true })).toBe(false);
  expect(screen.getByText('3 selected')).toBeVisible();
  fireEvent.click(last, { ctrlKey: true });
  expect(screen.getByText('2 selected')).toBeVisible();
  fireEvent.keyDown(last, { key: 'Escape' });
  expect(screen.queryByText('2 selected')).toBeNull();
  fireEvent.keyDown(title, { ctrlKey: true, key: 'a' });
  mutations.mockImplementation((path, _method, body) => {
    if (path.endsWith(eventId))
      return Response.json({ error: 'version_conflict' }, { status: 409 });
    return Response.json({
      ...rows.find((r) => path.endsWith(r.id)),
      priority: body.priority,
      version: Number(body.version) + 1,
    });
  });
  fireEvent.click(screen.getByRole('button', { name: 'Selection actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Priority' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'High' }));
  expect(await screen.findByText(/2 succeeded, 1 failed/)).toBeVisible();
  expect(screen.getByRole('heading', { name: 'Inbox' })).toHaveFocus();
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(mutations).toHaveBeenCalledTimes(5));
  expect(mutations.mock.calls.slice(-2).map((c) => c[2])).toEqual(
    Array(2).fill({ priority: 0, version: 2 }),
  );
});

it.each([
  ['Today', '2027-03-14'],
  ['Tomorrow', '2027-03-15'],
  ['Next week', '2027-03-21'],
])('sets %s using the injected instant and the profile week start', async (option, dueDate) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ...task, dueDate, version: 2 }));
  vi.stubGlobal('fetch', fetcher);
  render(
    <I18nextProvider i18n={await initI18n()}>
      <TaskActions
        state={{ rows: [task], anchor: { trigger: document.body, x: 0, y: 0 }, bulk: false }}
        profile={{ ...profile, timeZone: 'America/New_York', weekStart: 7 }}
        clock={() => Temporal.Instant.from('2027-03-15T02:00:00Z')}
        completedView={false}
        lists={[]}
        tags={[]}
        run={(action) => action()}
        close={vi.fn()}
        changed={vi.fn()}
        notify={vi.fn()}
        addChild={vi.fn()}
        complete={vi.fn()}
      />
    </I18nextProvider>,
  );
  fireEvent.click(menuItem('Due date'));
  fireEvent.click(menuItem(option));
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const [path, init] = fetcher.mock.calls[0]!;
  expect([path, init?.method, JSON.parse(init?.body as string)]).toEqual([
    taskPath,
    'PATCH',
    { dueDate, dateKind: 'allday', version: 1 },
  ]);
});

it.each([
  ['Due date', 'No date'],
  ['Priority', 'None'],
  ['Priority', 'Low'],
  ['Priority', 'Medium'],
  ['Priority', 'High'],
  ['Move to list', 'Roadmap'],
  ['Tags', 'Planning'],
])('applies %s / %s through the versioned task endpoint', async (section, option) => {
  await workspace([task], undefined, true);
  mutations.mockReturnValue(Response.json({ ...task, version: 2 }));
  fireEvent.contextMenu(await screen.findByRole('button', { name: task.title }));
  fireEvent.click(screen.getByRole('menuitem', { name: section }));
  fireEvent.click(
    screen.getByRole(section === 'Tags' ? 'menuitemcheckbox' : 'menuitem', { name: option }),
  );
  await waitFor(() => expect(mutations).toHaveBeenCalledOnce());
  const patches: Record<string, object> = {
    'No date': { dateKind: 'none', rrule: null, repeatFrom: null },
    None: { priority: 0 },
    Low: { priority: 1 },
    Medium: { priority: 3 },
    High: { priority: 5 },
    Roadmap: { listId: eventId },
    Planning: { tagIds: [eventId] },
  };
  expect(mutations).toHaveBeenCalledWith(taskPath, 'PATCH', { version: 1, ...patches[option] });
  expect(
    await screen.findByText(section === 'Move to list' ? 'Moved to Roadmap' : 'Task updated.'),
  ).toBeVisible();
});

it('opens the calendar and subtask editor, copies a deep link and duplicates the task', async () => {
  await workspace();
  const title = await screen.findByRole('button', { name: task.title });
  const open = () => fireEvent.contextMenu(title);
  const item = (name: string) => screen.getByRole('menuitem', { name });
  open();
  fireEvent.click(item('Due date'));
  fireEvent.click(item('Pick…'));
  expect(screen.getByRole('button', { name: 'Next month' })).toBeVisible();
  clickButton('Cancel');
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Task actions for ' + task.title })).toHaveFocus(),
  );
  open();
  fireEvent.click(item('Add subtask'));
  await waitFor(() => expect(screen.getByLabelText('Add subtask')).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    open();
    fireEvent.click(item('Copy link'));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(location.origin + '/tasks/' + taskId),
    );
    await screen.findByText('Task link copied');
  } finally {
    Reflect.deleteProperty(navigator, 'clipboard');
  }
  mutations.mockReturnValue(Response.json({ ...task, id: eventId }));
  open();
  fireEvent.click(item('Duplicate'));
  await waitFor(() => expect(mutations).toHaveBeenCalledOnce());
  const [path, method, body] = mutations.mock.calls[0]!;
  expect([path, method]).toEqual([taskPath + '/duplicate', 'POST']);
  expect(body.id).toMatch(/^[a-f0-9-]{36}$/);
});

it.each(['Delete', 'Complete', 'Reopen'])('uses the task context menu to %s', async (action) => {
  await workspace([{ ...task, status: action === 'Reopen' ? 'completed' : 'open' }]);
  const response =
    action === 'Delete'
      ? { id: task.id, version: 2, deletedAt: stamp }
      : action === 'Complete'
        ? {
            task: { ...task, status: 'completed', version: 2 },
            completion: event,
            seriesEnded: false,
          }
        : { ...task, version: 2 };
  mutations.mockReturnValue(Response.json(response));
  fireEvent.keyDown(screen.getByRole('button', { name: task.title }), { key: 'ContextMenu' });
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
  expect(mutations.mock.calls).toEqual([
    [
      taskPath + (action === 'Delete' ? '' : '/' + action.toLowerCase()),
      action === 'Delete' ? 'DELETE' : 'POST',
      { version: 1 },
    ],
  ]);
  if (action !== 'Reopen')
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeVisible();
});

function selectAllActions(title: HTMLElement) {
  fireEvent.keyDown(title, { ctrlKey: true, key: 'a' });
  clickButton('Selection actions');
}

async function undoMenuAction() {
  const button = await screen.findByRole('button', { name: 'Undo' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

const menuItem = (name: string) => screen.getByRole('menuitem', { name });

it.each([true, false])(
  'omits the subtask option for recurring tasks when the answer is %s',
  async (answer) => {
    const parent = { ...task, subtasks: [{ ...task, id: profileId, parentId: task.id }] };
    const recurring = { ...other, rrule: 'FREQ=DAILY', repeatFrom: 'due' as const };
    await workspace([parent, recurring]);
    selectAllActions(screen.getByRole('button', { name: task.title }));
    fireEvent.click(menuItem('Complete'));
    mutations.mockImplementation(() =>
      Response.json({ task, completion: event, seriesEnded: false }),
    );
    clickButton(answer ? 'Yes' : 'No');
    await screen.findByRole('button', { name: 'Undo' });
    expect(mutations.mock.calls).toEqual([
      [taskPath + '/complete', 'POST', { version: 1, completeSubtasks: answer }],
      ['/api/v1/tasks/' + recurring.id + '/complete', 'POST', { version: 1 }],
    ]);
  },
);

it.each(['Delete', 'Yes', 'No'])(
  'handles a selected parent and child in Today for %s and reverses the batch',
  async (answer) => {
    const child = { ...other, parentId: task.id };
    const parent = { ...task, subtasks: [child] };
    await workspace([], undefined, false, (path) =>
      path === todayPath ? todayRows(parent, child) : undefined,
    );
    clickButton('Today');
    selectAllActions(await screen.findByRole('button', { name: /^Review draft/ }));
    const childPath = '/api/v1/tasks/' + child.id;
    mutations.mockImplementation((path, method) => {
      const row = path.startsWith(childPath) ? child : parent;
      if (method === 'DELETE') return Response.json({ id: row.id, version: 2, deletedAt: stamp });
      if (path.endsWith('/restore')) return Response.json(row);
      const completion = { ...event, id: row.id, taskId: row.id };
      if (path.endsWith('/undo'))
        return Response.json({ task: row, reversion: { ...completion, kind: 'reverted' } });
      return Response.json({ task: row, completion, seriesEnded: false });
    });
    fireEvent.click(menuItem(answer === 'Delete' ? 'Delete' : 'Complete'));
    if (answer !== 'Delete') clickButton(answer);
    const writes = answer === 'No' ? 2 : 1;
    await screen.findByText(writes + ' succeeded, 0 failed.');
    await undoMenuAction();
    const expected =
      answer === 'Delete'
        ? [
            [taskPath, 'DELETE', { version: 1 }],
            [taskPath + '/restore', 'POST', { version: 2 }],
          ]
        : [
            ...(answer === 'No'
              ? [[childPath + '/complete', 'POST', { version: 1, completeSubtasks: false }]]
              : []),
            [taskPath + '/complete', 'POST', { version: 1, completeSubtasks: answer === 'Yes' }],
            [taskPath + '/undo', 'POST', { completionId: parent.id }],
            ...(answer === 'No' ? [[childPath + '/undo', 'POST', { completionId: child.id }]] : []),
          ];
    await waitFor(() => expect(mutations.mock.calls).toEqual(expected));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    expect(screen.getByRole('alert')).toBeEmptyDOMElement();
  },
);

async function searchMenuRows(results: TaskDto[], openBackgroundDetail = false) {
  await workspace([task], undefined, false, (path) =>
    path === '/api/v1/search?q=draft'
      ? Response.json({
          items: results.map((row) => ({
            ...row,
            list: { id: listId, name: inbox.name },
            parent: null,
          })),
          nextCursor: null,
        })
      : undefined,
  );
  if (openBackgroundDetail) clickButton(task.title);
  fireEvent.click(screen.getByRole('textbox', { name: 'Search tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'draft' } });
  return screen.findByRole('button', { name: new RegExp('^' + results[0]!.title) });
}

it.each(['Complete open tasks', 'Reopen completed tasks'])(
  'limits %s to matching Search results and undoes it',
  async (action) => {
    const done = { ...other, status: 'completed' as const };
    const title = await searchMenuRows([task, done]);
    selectAllActions(title);
    const reopen = action === 'Reopen completed tasks';
    const base = reopen ? '/api/v1/tasks/' + done.id : taskPath;
    mutations.mockImplementation((path) => {
      if (path.endsWith('/reopen')) return Response.json({ ...done, status: 'open', version: 8 });
      if (path.endsWith('/undo'))
        return Response.json({ task, reversion: { ...event, kind: 'reverted' } });
      return Response.json({ task, completion: event, seriesEnded: false });
    });
    fireEvent.click(menuItem(action));
    await undoMenuAction();
    await waitFor(() =>
      expect(mutations.mock.calls).toEqual([
        [base + (reopen ? '/reopen' : '/complete'), 'POST', { version: 1 }],
        [
          base + (reopen ? '/complete' : '/undo'),
          'POST',
          reopen ? { version: 8 } : { completionId: event.id },
        ],
      ]),
    );
  },
);

it('offers Reopen for completed history and never advances a live series from its history', async () => {
  const rows = [
    { ...task, status: 'completed' as const },
    { ...other, status: 'completed' as const },
    { ...task, id: profileId, title: 'Daily draft', rrule: 'FREQ=DAILY' },
  ];
  await workspace([], undefined, false, (path) => {
    if (path === '/api/v1/views/completed')
      return Response.json({
        items: rows.map((row) => ({
          completedAt: stamp,
          completedBy: listId,
          occurrenceDate: null,
          occurrenceTime: null,
          id: row.id,
          completionId: row.id,
          taskId: row.id,
          title: row.title,
          priority: 0,
          listId,
          listName: 'Inbox',
          listColor: null,
          parentId: null,
          parent: null,
          isRecurring: !!row.rrule,
          tagIds: [],
        })),
        nextCursor: null,
      });
    const row = rows.find((row) => path === '/api/v1/tasks/' + row.id);
    if (row) return Response.json(row);
  });
  clickButton('Completed');
  const daily = await screen.findByRole('button', { name: 'Daily draft' });
  fireEvent.contextMenu(daily);
  await screen.findByRole('menu');
  expect(screen.queryByRole('menuitem', { name: 'Complete' })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  for (const row of rows.slice(0, 2))
    fireEvent.click(screen.getByRole('button', { name: row.title }), { ctrlKey: true });
  expect(screen.getByRole('button', { name: task.title })).toHaveAccessibleDescription('Selected');
  clickButton('Selection actions');
  const reopen = await screen.findByRole('menuitem', { name: 'Reopen' });
  expect(screen.queryByRole('menuitem', { name: 'Complete' })).toBeNull();
  mutations.mockImplementation((path) =>
    path.endsWith('/reopen')
      ? Response.json({ ...task, version: 7 })
      : Response.json({ task, completion: event, seriesEnded: false }),
  );
  fireEvent.click(reopen);
  await undoMenuAction();
  const paths = rows.slice(0, 2).map((row) => '/api/v1/tasks/' + row.id);
  await waitFor(() =>
    expect(mutations.mock.calls).toEqual([
      ...paths.map((path) => [path + '/reopen', 'POST', { version: 1 }]),
      ...paths.reverse().map((path) => [path + '/complete', 'POST', { version: 7 }]),
    ]),
  );
});

it('keeps global shortcuts inside the task menu and disables Move for an Inbox-only user', async () => {
  await workspace();
  const trigger = screen.getByRole('button', { name: 'Task actions for Review draft' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(menuItem('Move to list')).toBeDisabled();
  const first = menuItem('Due date');
  for (const key of ['n', 'q', '/']) {
    fireEvent.keyDown(first, { key });
    expect(first).toHaveFocus();
    expect(screen.queryByRole('dialog')).toBeNull();
  }
  fireEvent.keyDown(first, { key: 'Tab' });
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(trigger).toHaveFocus();
});

it('toggles a Search row from the keyboard and clears selection before dismissing Search', async () => {
  const title = await searchMenuRows([task, other]);
  title.focus();
  for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
    fireEvent.keyDown(title, { key: ' ', ...modifier });
    expect(title).toHaveAccessibleDescription('Selected');
    expect(screen.getByText('1 selected')).toBeVisible();
    fireEvent.keyDown(title, { key: ' ', ...modifier });
    expect(title).not.toHaveAttribute('aria-description');
  }
  for (const fromBar of [false, true]) {
    fireEvent.keyDown(title, { key: ' ', ctrlKey: true });
    const target = fromBar ? screen.getByRole('button', { name: 'Selection actions' }) : title;
    target.focus();
    fireEvent.keyDown(target, { key: 'Escape' });
    expect(screen.queryByText('1 selected')).toBeNull();
    expect(screen.getByRole('searchbox')).toBeVisible();
  }
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('focuses Add subtask inside Search with another detail open in the workspace', async () => {
  const title = await searchMenuRows([other], true);
  fireEvent.contextMenu(title);
  fireEvent.click(menuItem('Add subtask'));
  const search = within(screen.getByRole('dialog', { name: 'Search tasks' }));
  expect(search.getByLabelText('Add subtask')).toHaveFocus();
});

it('cancels the bulk completion prompt without changing the selection', async () => {
  await workspace([{ ...task, subtasks: [{ ...other, parentId: task.id }] }]);
  selectAllActions(screen.getByRole('button', { name: task.title }));
  const trigger = screen.getByRole('button', { name: 'Selection actions' });
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(menuItem('Complete'));
  clickButton('Cancel');
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(trigger).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('1 selected')).toBeVisible();
  expect(mutations).not.toHaveBeenCalled();
});

it.each(['Delete', 'Move to list', 'Complete'])(
  'returns focus to the remaining row after %s',
  async (action) => {
    let stored = [task, other];
    await workspace(stored, undefined, true, (path) =>
      path === '/api/v1/lists/' + listId + '/tasks' ? Response.json({ tasks: stored }) : undefined,
    );
    const updated = { ...task, version: 2, listId: eventId };
    mutations.mockImplementation(() => {
      stored = [other];
      return Response.json(
        action === 'Delete'
          ? { id: task.id, version: 2, deletedAt: stamp }
          : action === 'Complete'
            ? { task: { ...task, status: 'completed' }, completion: event, seriesEnded: false }
            : updated,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Task actions for Review draft' }));
    fireEvent.click(menuItem(action));
    if (action === 'Move to list') fireEvent.click(menuItem('Roadmap'));
    await screen.findByText('1 open task');
    await waitFor(() =>
      expect(
        screen.getByRole(action === 'Complete' ? 'checkbox' : 'button', {
          name: action === 'Complete' ? 'Complete Second draft' : other.title,
        }),
      ).toHaveFocus(),
    );
  },
);

it('moves only tasks outside the drop destination in a mixed Today selection', async () => {
  const resident = { ...other, listId: eventId };
  await workspace([], undefined, true, (path) =>
    path === todayPath ? todayRows(task, resident) : undefined,
  );
  clickButton('Today');
  const title = await screen.findByRole('button', { name: /^Review draft/ });
  fireEvent.keyDown(title, { ctrlKey: true, key: 'a' });
  const dataTransfer = { setData: vi.fn() };
  fireEvent.dragStart(title.closest('li')!, { dataTransfer });
  const dest = screen.getByRole('button', { name: 'Roadmap' });
  fireEvent.dragOver(dest, { dataTransfer });
  expect(dest.parentElement).toHaveClass('ring-2');
  mutations.mockReturnValueOnce(Response.json({ ...task, listId: eventId, version: 2 }));
  fireEvent.drop(dest, { dataTransfer });
  await screen.findByRole('button', { name: 'Undo' });
  expect(mutations.mock.calls).toEqual([[taskPath, 'PATCH', { listId: eventId, version: 1 }]]);
});

it('collapses the overdue section and moves its tasks to the profile day with Undo', async () => {
  const late = { ...dated, dueDate: '2025-12-30', parent: null };
  await workspace([], undefined, false, (path) =>
    path === todayPath ? Response.json({ overdue: [late], today: [] }) : undefined,
  );
  clickButton('Today');
  const toggle = await screen.findByRole('button', { name: /^Overdue/ });
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByLabelText('Complete ' + late.title)).not.toBeVisible();
  fireEvent.click(toggle);
  mutations
    .mockReturnValueOnce(Response.json({ ...late, dueDate: '2026-01-01', version: 2 }))
    .mockReturnValueOnce(Response.json({ ...late, version: 3 }));
  clickButton('Move to Today');
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await waitFor(() => expect(undo).toBeEnabled());
  fireEvent.click(undo);
  await waitFor(() =>
    expect(mutations.mock.calls).toEqual([
      [
        taskPath,
        'PATCH',
        { version: 1, dueDate: '2026-01-01', dateKind: 'allday', dueTime: null, timeZone: null },
      ],
      [
        taskPath,
        'PATCH',
        { version: 2, dueDate: '2025-12-30', dateKind: 'allday', dueTime: null, timeZone: null },
      ],
    ]),
  );
});

it('displays loaded navigation counts and refreshes them after adding an Inbox task', async () => {
  const counts = vi.fn(() => {
    const inboxCount = 1 + mutations.mock.calls.length;
    return Response.json({
      smart: { today: 2, tomorrow: 0, next7: 3, inbox: inboxCount },
      lists: { [listId]: inboxCount, [eventId]: 4 },
      tags: { [eventId]: 5 },
    });
  });
  await workspace([task], undefined, true, (path) =>
    path === '/api/v1/counts' ? counts() : undefined,
  );
  const nav = within(screen.getByRole('navigation', { name: 'My lists' }));
  for (const [name, count] of [
    ['Today', 2],
    ['Tomorrow', 0],
    ['Next 7 Days', 3],
    ['Inbox', 1],
    ['Roadmap', 4],
    ['Planning', 5],
  ] as const) {
    const button = nav.getByRole('button', { name });
    expect(within(button).getByText(String(count))).toBeVisible();
    expect(button).toHaveAccessibleDescription(count === 1 ? '1 open task' : count + ' open tasks');
  }
  for (const name of ['Completed', 'Projects']) {
    const button = nav.getByRole('button', { name });
    expect(button).toHaveTextContent(new RegExp('^' + name + '$'));
    expect(button).not.toHaveAccessibleDescription();
  }
  expect(counts).toHaveBeenCalledTimes(1);
  mutations.mockReturnValueOnce(Response.json(other));
  const input = screen.getByLabelText('Add a task…');
  fireEvent.change(input, { target: { value: other.title } });
  fireEvent.submit(input.closest('form')!);
  await screen.findByRole('button', { name: other.title });
  await waitFor(() =>
    expect(nav.getByRole('button', { name: 'Inbox' })).toHaveAccessibleDescription('2 open tasks'),
  );
  expect(counts).toHaveBeenCalledTimes(2);
});

it('keeps one Appearance control in Settings and skips saving the current theme', async () => {
  await workspace();
  clickButton('System');
  expect(mutations).not.toHaveBeenCalled();
  clickButton('Settings');
  expect(screen.queryByRole('group', { name: 'Appearance' })).toBeNull();
  expect(screen.getByRole('combobox', { name: 'Appearance' })).toBeVisible();
});

it('describes the schedule and metadata of a dated Inbox row even while marked', async () => {
  await workspace([{ ...repeating, reminders: [reminder] }]);
  const button = screen.getByRole('button', { name: task.title });
  expect(button).toHaveAccessibleDescription('Inbox Recurrence Reminders Today');
  fireEvent.click(button, { ctrlKey: true });
  expect(button).toHaveAccessibleDescription('Inbox Recurrence Reminders Today Selected');
});

it('moves prior profile days to all-day Today, skips elapsed times today and restores focus and schedules', async () => {
  const now = Temporal.Instant.from('2026-01-02T12:00Z');
  vi.mocked(Temporal.Now.instant).mockReturnValue(now);
  // Jan 1 in Los Angeles is already Jan 2 in Madrid. Moving this row would be a no-op.
  const elapsed = {
    ...other,
    parent: null,
    dateKind: 'datetime',
    dueDate: '2026-01-01',
    dueTime: '23:30:00',
    timeZone: 'America/Los_Angeles',
    dueAt: '2026-01-02T07:30:00Z',
  };
  const late = {
    ...elapsed,
    id: taskId,
    title: task.title,
    dueDate: '2025-12-31',
    dueAt: '2026-01-01T07:30:00Z',
    reminders: [{ ...reminder, kind: 'offset', offsetMinutes: 10, daysBefore: null, atTime: null }],
  };
  const floating = {
    ...late,
    id: eventId,
    title: 'Floating',
    dueDate: '2026-01-01',
    dueTime: '09:30:00',
    dueAt: null,
    timeZone: null,
    reminders: [],
  };
  const moved = { dateKind: 'allday', dueDate: '2026-01-02', timeZone: null, dueTime: null };
  let saved = false;
  await workspace([], undefined, false, (path) => {
    if (path === '/api/v1/me') return madridProfile();
    if (path === todayPath)
      return Response.json({
        overdue: saved ? [elapsed] : [elapsed, late, floating],
        today: saved
          ? [late, floating].map((row) => ({ ...row, ...moved, dueAt: null, reminders: [] }))
          : [],
      });
  });
  mutations.mockImplementation((path, _method, body) => {
    saved = body.version === 1;
    const row = path.endsWith(taskId) ? late : floating;
    return Response.json({
      ...row,
      ...(saved ? { ...moved, dueAt: null, reminders: [] } : {}),
      version: saved ? 2 : 3,
    });
  });
  clickButton('Today');
  const move = await screen.findByRole('button', { name: 'Move to Today' });
  move.focus();
  fireEvent.click(move);
  await waitFor(() => expect(move).not.toBeInTheDocument());
  expect(screen.getByRole('heading', { name: 'Today', level: 1 })).toHaveFocus();
  expect(screen.getAllByText('Today', { selector: 'time' })).toHaveLength(2);
  expect(mutations.mock.calls).toEqual([
    [
      taskPath,
      'PATCH',
      { ...moved, version: 1, reminders: [{ kind: 'allday', daysBefore: 0, atTime: '08:20:00' }] },
    ],
    ['/api/v1/tasks/' + eventId, 'PATCH', { ...moved, version: 1 }],
  ]);
  clickButton('Undo');
  await screen.findByRole('button', { name: 'Move to Today' });
  expect(mutations.mock.calls.slice(2)).toEqual([
    [
      '/api/v1/tasks/' + eventId,
      'PATCH',
      {
        version: 2,
        dateKind: 'datetime',
        dueDate: floating.dueDate,
        dueTime: floating.dueTime,
        timeZone: null,
      },
    ],
    [
      taskPath,
      'PATCH',
      {
        version: 2,
        dateKind: 'datetime',
        dueDate: late.dueDate,
        dueTime: late.dueTime,
        timeZone: late.timeZone,
        reminders: [{ kind: 'offset', offsetMinutes: 10 }],
      },
    ],
  ]);
});

it('formats relative due labels and overdue flags in the profile zone', async () => {
  const { t } = await initI18n();
  const now = Temporal.Instant.from('2026-01-02T12:00Z');
  for (const [dueDate, label, overdue] of [
    ['2025-12-31', '31/12/2025', true],
    ['2026-01-01', 'Yesterday', true],
    ['2026-01-02', 'Today', false],
    ['2026-01-03', 'Tomorrow', false],
    ['2026-01-05', 'Mon', false],
    ['2026-01-10', '10/01/2026', false],
  ] as const) {
    expect(relativeDue({ ...dated, dueDate }, profile, t, now)).toEqual({ label, overdue });
  }
  expect(
    relativeDue(
      {
        ...dated,
        dateKind: 'datetime',
        dueTime: '23:30:00',
        timeZone: 'America/Los_Angeles',
        dueAt: '2026-01-02T07:30:00Z',
      },
      profile,
      t,
      now,
    ),
  ).toEqual({ label: 'Today, 07:30', overdue: true });
});

it('refreshes the heading and due label after local midnight while the list stays open', async () => {
  await workspace([dated]);
  const button = screen.getByRole('button', { name: task.title });
  expect(button).toHaveAccessibleDescription('Inbox Today');
  vi.mocked(Temporal.Now.instant).mockReturnValue(Temporal.Instant.from('2026-01-02T00:00Z'));
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByText('Friday, 02/01/2026')).toBeVisible();
  expect(button).toHaveAccessibleDescription('Inbox Yesterday');
});
