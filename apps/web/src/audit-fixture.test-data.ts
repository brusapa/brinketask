import type { SubtaskDto, TaskDto } from '@brinketask/core';
const listId = '0193b5a0-0000-7000-8000-000000000001';
const taskId = '0193b5a0-0000-7000-8000-000000000002';
const eventId = '0193b5a0-0000-7000-8000-000000000003';
const profileId = '0193b5a0-0000-7000-8000-000000000005';
const stamp = '2026-01-01T00:00:00Z';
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

const childId = '0193b5a0-0000-7000-8000-000000000006';
const child: SubtaskDto = {
  ...task,
  id: childId,
  parentId: taskId,
  title: 'Review outline',
  priority: 5,
  dateKind: 'datetime',
  dueDate: '2027-02-09',
  dueTime: '09:30:00',
  reminders: [
    {
      id: '0193b5a0-0000-7000-8000-000000000007',
      taskId: childId,
      triggerType: 'time',
      kind: 'offset',
      offsetMinutes: 10,
      daysBefore: null,
      atTime: null,
      createdAt: stamp,
      updatedAt: stamp,
      version: 1,
    },
  ],
};
const firstItem = {
  id: '0193b5a0-0000-7000-8000-000000000008',
  taskId,
  text: 'Send notes',
  checked: true,
  checkedAt: stamp,
  sortKey: 'a0',
  createdAt: stamp,
  updatedAt: stamp,
  version: 1,
};
const list = { ...inbox, id: eventId, name: 'Roadmap', kind: 'normal' };
const tag = { ...list, name: 'Planning' };
const dated = { ...task, dateKind: 'allday', dueDate: '2026-01-01', parent: null };
const parent = {
  ...dated,
  subtasks: [child],
  checklist: [
    firstItem,
    {
      ...firstItem,
      id: '0193b5a0-0000-7000-8000-000000000009',
      text: 'Proofread',
      checked: false,
      checkedAt: null,
      sortKey: 'a1',
    },
  ],
};
export function auditResponse(path: string, state = 'ready'): Response {
  if (path === '/api/v1/me')
    return Response.json({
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
    });
  if (path.endsWith('/counts'))
    return Response.json({
      smart: { today: 2, tomorrow: 1, next7: 1, inbox: 2 },
      lists: { [listId]: 2, [eventId]: 0 },
      tags: { [eventId]: 0 },
    });
  if (path.endsWith('/lists')) return Response.json({ lists: [inbox, list] });
  if (path.endsWith('/folders')) return Response.json({ folders: [] });
  if (path.endsWith('/tags')) return Response.json({ tags: [tag] });
  if (path.includes('/views/today'))
    return Response.json({
      today: [{ ...child, subtasks: [], parent: { id: taskId, title: task.title } }],
      overdue: [parent],
    });
  if (path.includes('/views/tomorrow'))
    return Response.json({ tasks: [{ ...dated, title: 'Tomorrow draft', dueDate: '2026-01-02' }] });
  if (path.includes('/views/next7'))
    return Response.json({
      days: Array.from({ length: 7 }, (_, i) => ({
        date: '2026-01-0' + (i + 1),
        tasks: i === 0 ? [dated] : [],
      })),
    });
  if (path.endsWith('/search')) {
    const ref = { id: list.id, name: list.name };
    return Response.json({
      items: [
        { ...dated, listId: list.id, list: ref },
        {
          ...dated,
          listId: list.id,
          list: ref,
          id: profileId,
          title: 'Proofread draft',
          parentId: taskId,
          parent: { id: taskId, title: task.title },
          status: 'completed',
          completedAt: stamp,
          completedBy: listId,
        },
      ],
      nextCursor: null,
    });
  }
  if (path.includes('/views/completed'))
    return Response.json({
      items: [
        {
          id: eventId,
          completionId: eventId,
          taskId,
          listId,
          listName: 'Inbox',
          listColor: null,
          parentId: null,
          parent: null,
          title: 'Finished draft',
          priority: 0,
          isRecurring: false,
          occurrenceDate: null,
          occurrenceTime: null,
          completedAt: stamp,
          completedBy: listId,
          tagIds: [],
        },
      ],
      nextCursor: null,
    });
  if (path.endsWith('/push/config')) return Response.json({ configured: true, publicKey: 'audit' });
  if (path.endsWith('/push/subscriptions')) return Response.json({ subscriptions: [] });
  if (path.endsWith('/tasks'))
    return state === 'error'
      ? Response.json({ error: 'failed' }, { status: 503 })
      : Response.json({
          tasks:
            state === 'empty' ? [] : [parent, { ...dated, id: profileId, title: 'Second draft' }],
        });
  throw new Error('Unexpected audit request ' + path);
}
