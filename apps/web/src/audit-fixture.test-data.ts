import type { SubtaskDto, TaskDto } from '@brinketask/core';
const listId = '0193b5a0-0000-7000-8000-000000000001';
const taskId = '0193b5a0-0000-7000-8000-000000000002';
const eventId = '0193b5a0-0000-7000-8000-000000000003';
const profileId = '0193b5a0-0000-7000-8000-000000000005';
export const auditInstant = '2026-01-02T12:00:00Z';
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
  createdBy: profileId,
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
  dueDate: '2026-01-02',
  dueTime: '14:30:00',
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
  priority: 3,
  tagIds: [tag.id],
  rrule: 'FREQ=WEEKLY;BYDAY=TH',
  repeatFrom: 'due',
  seriesStart: dated.dueDate,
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
const second = {
  ...dated,
  id: '0193b5a0-0000-7000-8000-000000000010',
  sortKey: 'a1',
  title: 'Second draft',
  dueDate: '2026-01-02',
};
const tomorrow = {
  ...dated,
  id: '0193b5a0-0000-7000-8000-000000000011',
  sortKey: 'a2',
  title: 'Tomorrow draft',
  dueDate: '2026-01-03',
};
const outline = { ...child, subtasks: [], parent: { id: parent.id, title: parent.title } };
// At the audit instant the all-day task and 14:30 subtask are due today.
// List totals count top-level rows. Smart views and tags also include matching subtasks.
export function auditResponse(path: string, state = 'ready'): Response {
  const empty = state === 'empty';
  const inboxRows = empty ? [] : [parent, second, tomorrow];
  const overdueRows = empty ? [] : [parent];
  const todayRows = empty ? [] : [second, outline];
  const tomorrowRows = empty ? [] : [tomorrow];
  const taggedRows = inboxRows.filter((row) => row.tagIds.includes(tag.id));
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
      smart: {
        today: overdueRows.length + todayRows.length,
        tomorrow: tomorrowRows.length,
        next7: todayRows.length + tomorrowRows.length,
        inbox: inboxRows.length,
      },
      lists: { [listId]: inboxRows.length, [eventId]: 0 },
      tags: { [tag.id]: taggedRows.length },
    });
  if (path.endsWith('/lists')) return Response.json({ lists: [inbox, list] });
  if (path.endsWith('/folders')) return Response.json({ folders: [] });
  if (path.endsWith('/tags')) return Response.json({ tags: [tag] });
  if (path.includes('/views/today'))
    return Response.json({
      today: todayRows,
      overdue: overdueRows,
    });
  if (path.includes('/views/tomorrow')) return Response.json({ tasks: tomorrowRows });
  if (path.includes('/views/next7'))
    return Response.json({
      days: Array.from({ length: 7 }, (_, i) => ({
        date: '2026-01-0' + (i + 2),
        tasks: i === 0 ? todayRows : i === 1 ? tomorrowRows : [],
      })),
    });
  if (path.endsWith('/search')) {
    const ref = { id: inbox.id, name: inbox.name };
    return Response.json({
      items: [
        { ...parent, list: ref },
        {
          ...dated,
          list: ref,
          id: '0193b5a0-0000-7000-8000-000000000012',
          title: 'Proofread draft',
          status: 'completed',
          completedAt: stamp,
          completedBy: profileId,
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
          taskId: '0193b5a0-0000-7000-8000-000000000012',
          listId,
          listName: 'Inbox',
          listColor: null,
          parentId: null,
          parent: null,
          title: 'Proofread draft',
          priority: 0,
          isRecurring: false,
          occurrenceDate: null,
          occurrenceTime: null,
          completedAt: stamp,
          completedBy: profileId,
          tagIds: [],
        },
      ],
      nextCursor: null,
    });
  if (path.endsWith('/push/config')) return Response.json({ configured: true, publicKey: 'audit' });
  if (path.endsWith('/push/subscriptions')) return Response.json({ subscriptions: [] });
  if (path === '/api/v1/tags/' + tag.id + '/tasks') return Response.json({ tasks: taggedRows });
  if (path === '/api/v1/lists/' + list.id + '/tasks') return Response.json({ tasks: [] });
  if (path === '/api/v1/lists/' + inbox.id + '/tasks')
    return state === 'error'
      ? Response.json({ error: 'failed' }, { status: 503 })
      : Response.json({
          tasks: inboxRows,
        });
  throw new Error('Unexpected audit request ' + path);
}
