import { describe, expect, it } from 'vitest';
import {
  completeTaskInputSchema,
  createChecklistItemInputSchema,
  createReminderInputSchema,
  createTaskInputSchema,
  duplicateTaskInputSchema,
  reopenTaskInputSchema,
  reorderChecklistInputSchema,
  restoreTaskInputSchema,
  skipTaskInputSchema,
  undoTaskInputSchema,
  updateChecklistItemInputSchema,
  updateReminderInputSchema,
  updateTaskInputSchema,
  uuidSchema,
  uuidv7Schema,
} from './task-schemas.js';

const LIST_ID = '01950000-0000-7000-8000-000000000001';
const TASK_ID = '01950000-0000-7000-8000-000000000002';
const ITEM_ID = '01950000-0000-7000-8000-000000000003';
const UUID_V4 = '550e8400-e29b-41d4-a716-446655440000';

describe('task API schemas', () => {
  it('validates minimal createTaskInputSchema and sets defaults', () => {
    const parsed = createTaskInputSchema.parse({ listId: LIST_ID, title: '  Buy milk  ' });
    expect(parsed.title).toBe('Buy milk');
    expect(parsed.description).toBe('');
    expect(parsed.priority).toBe(0);
    expect(parsed.dateKind).toBe('none');
    expect(parsed.dueDate).toBeNull();
    expect(parsed.rrule).toBeNull();
  });

  it('requires listId when parentId is omitted', () => {
    const res = createTaskInputSchema.safeParse({ title: 'Orphan' });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toBe('list_id_required');
    }
  });

  it('allows omitting listId when parentId is provided', () => {
    const parsed = createTaskInputSchema.parse({ parentId: TASK_ID, title: 'Subtask' });
    expect(parsed.parentId).toBe(TASK_ID);
    expect(parsed.listId).toBeUndefined();
  });

  it('rejects rrule on a subtask', () => {
    const res = createTaskInputSchema.safeParse({
      parentId: TASK_ID,
      title: 'Sub',
      dateKind: 'allday',
      dueDate: '2026-06-01',
      rrule: 'FREQ=DAILY',
      repeatFrom: 'due',
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toBe('subtask_cannot_recur');
    }
  });

  it('rejects rrule on a task without date', () => {
    const res = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'No date',
      rrule: 'FREQ=WEEKLY',
      repeatFrom: 'due',
    });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toBe('recurrence_requires_date');
    }
  });

  it('canonicalizes rrule and timeZone on createTaskInputSchema', () => {
    const parsed = createTaskInputSchema.parse({
      listId: LIST_ID,
      title: 'Weekly standup',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      timeZone: 'europe/madrid',
      rrule: 'freq=weekly;byday=mo',
      repeatFrom: 'due',
      reminders: [
        { kind: 'offset', offsetMinutes: 0 },
        { kind: 'offset', offsetMinutes: 30 },
      ],
    });
    expect(parsed.timeZone).toBe('Europe/Madrid');
    expect(parsed.rrule).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(parsed.reminders).toHaveLength(2);
  });

  it('rejects unknown fields with unknown_field across input schemas', () => {
    for (const [schema, payload] of [
      [createTaskInputSchema, { listId: LIST_ID, title: 'x', bogus: 1 }],
      [updateTaskInputSchema, { version: 1, bogus: 1 }],
      [completeTaskInputSchema, { version: 1, extra: true }],
      [skipTaskInputSchema, { version: 1, extra: true }],
      [undoTaskInputSchema, { completionId: TASK_ID, extra: true }],
      [restoreTaskInputSchema, { version: 1, extra: true }],
      [reopenTaskInputSchema, { version: 1, extra: true }],
      [duplicateTaskInputSchema, { extra: true }],
      [createChecklistItemInputSchema, { text: 'a', extra: true }],
      [updateChecklistItemInputSchema, { version: 1, text: 'a', extra: true }],
      [reorderChecklistInputSchema, { itemIds: [ITEM_ID], extra: true }],
      [createReminderInputSchema, { kind: 'offset', offsetMinutes: 10, extra: true }],
      [updateReminderInputSchema, { version: 1, kind: 'offset', offsetMinutes: 10, extra: true }],
    ] as const) {
      const res = schema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('unknown_field');
      }
    }
  });

  it('rejects duplicate itemIds on reorderChecklistInputSchema', () => {
    const res = reorderChecklistInputSchema.safeParse({ itemIds: [ITEM_ID, ITEM_ID] });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toBe('duplicate_item_ids');
    }
  });

  it('rejects empty checklist patch', () => {
    const res = updateChecklistItemInputSchema.safeParse({ version: 1 });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.issues[0]?.message).toBe('empty_patch');
    }
  });

  it('requires UUIDv7 for client-generated create IDs while accepting any UUID for references', () => {
    expect(uuidv7Schema.safeParse(TASK_ID).success).toBe(true);
    expect(uuidv7Schema.safeParse(UUID_V4).success).toBe(false);
    expect(uuidSchema.safeParse(UUID_V4).success).toBe(true);

    // Reject UUIDv4 on client-generated primary keys
    for (const [schema, payload] of [
      [createTaskInputSchema, { id: UUID_V4, listId: LIST_ID, title: 'v4 task' }],
      [
        createTaskInputSchema,
        { listId: LIST_ID, title: 'v4 inline checklist', checklist: [{ id: UUID_V4, text: 'a' }] },
      ],
      [
        createTaskInputSchema,
        {
          listId: LIST_ID,
          title: 'v4 inline reminder',
          dateKind: 'datetime',
          dueDate: '2026-06-01',
          dueTime: '09:00',
          reminders: [{ id: UUID_V4, kind: 'offset', offsetMinutes: 10 }],
        },
      ],
      [createChecklistItemInputSchema, { id: UUID_V4, text: 'a' }],
      [createReminderInputSchema, { id: UUID_V4, kind: 'offset', offsetMinutes: 10 }],
      [createReminderInputSchema, { id: UUID_V4, kind: 'allday', daysBefore: 0 }],
      [duplicateTaskInputSchema, { id: UUID_V4 }],
    ] as const) {
      const res = schema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('invalid_uuid');
      }
    }

    // Accept UUIDv7 on client-generated primary keys
    expect(
      createTaskInputSchema.safeParse({
        id: TASK_ID,
        listId: LIST_ID,
        title: 'v7 task',
        checklist: [{ id: ITEM_ID, text: 'a' }],
      }).success,
    ).toBe(true);
    expect(createChecklistItemInputSchema.safeParse({ id: ITEM_ID, text: 'a' }).success).toBe(true);
    expect(
      createReminderInputSchema.safeParse({ id: ITEM_ID, kind: 'offset', offsetMinutes: 5 })
        .success,
    ).toBe(true);

    // Still accept UUIDv4 for reference/lookup fields
    expect(createTaskInputSchema.safeParse({ listId: UUID_V4, title: 'ref v4 list' }).success).toBe(
      true,
    );
    expect(undoTaskInputSchema.safeParse({ completionId: UUID_V4 }).success).toBe(true);
    expect(reorderChecklistInputSchema.safeParse({ itemIds: [UUID_V4] }).success).toBe(true);
  });

  it('rejects duplicate client IDs inside inline checklist or reminders on createTaskInputSchema', () => {
    const dupChecklist = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'dup checklist',
      checklist: [
        { id: ITEM_ID, text: 'a' },
        { id: ITEM_ID, text: 'b' },
      ],
    });
    expect(dupChecklist.success).toBe(false);
    if (!dupChecklist.success) {
      expect(dupChecklist.error.issues[0]?.message).toBe('duplicate_checklist_item_ids');
    }

    const dupReminders = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'dup reminders',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [
        { id: ITEM_ID, kind: 'offset', offsetMinutes: 0 },
        { id: ITEM_ID, kind: 'offset', offsetMinutes: 10 },
      ],
    });
    expect(dupReminders.success).toBe(false);
    if (!dupReminders.success) {
      expect(dupReminders.error.issues[0]?.message).toBe('duplicate_reminder_ids');
    }
  });

  it('normalizes validated UUIDs to lowercase and rejects mixed-case duplicates', () => {
    const lowerV7 = '01950000-0000-7abc-8def-0000000000a1';
    const upperV7 = lowerV7.toUpperCase();
    const lowerV4 = '550e8400-e29b-41d4-a716-4466554400ab';
    const upperV4 = lowerV4.toUpperCase();

    expect(uuidSchema.parse(upperV4)).toBe(lowerV4);
    expect(uuidv7Schema.parse(upperV7)).toBe(lowerV7);

    const parsedTask = createTaskInputSchema.parse({
      id: upperV7,
      listId: upperV4,
      title: 'Normalized IDs',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      checklist: [{ id: '01950000-0000-7ABC-8DEF-0000000000B2', text: 'item' }],
      reminders: [{ id: '01950000-0000-7ABC-8DEF-0000000000C3', kind: 'offset', offsetMinutes: 5 }],
    });
    expect(parsedTask.id).toBe(lowerV7);
    expect(parsedTask.listId).toBe(lowerV4);
    expect(parsedTask.checklist?.[0]?.id).toBe('01950000-0000-7abc-8def-0000000000b2');
    expect(parsedTask.reminders?.[0]?.id).toBe('01950000-0000-7abc-8def-0000000000c3');

    expect(updateTaskInputSchema.parse({ version: 1, listId: upperV4 }).listId).toBe(lowerV4);
    expect(undoTaskInputSchema.parse({ completionId: upperV4 }).completionId).toBe(lowerV4);

    const dupChecklist = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'mixed-case dup checklist',
      checklist: [
        { id: lowerV7, text: 'a' },
        { id: upperV7, text: 'b' },
      ],
    });
    expect(dupChecklist.success).toBe(false);
    if (!dupChecklist.success) {
      expect(dupChecklist.error.issues[0]?.message).toBe('duplicate_checklist_item_ids');
    }

    const dupReminders = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'mixed-case dup reminders',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [
        { id: lowerV7, kind: 'offset', offsetMinutes: 0 },
        { id: upperV7, kind: 'offset', offsetMinutes: 10 },
      ],
    });
    expect(dupReminders.success).toBe(false);
    if (!dupReminders.success) {
      expect(dupReminders.error.issues[0]?.message).toBe('duplicate_reminder_ids');
    }

    const dupReorder = reorderChecklistInputSchema.safeParse({
      itemIds: [lowerV4, upperV4],
    });
    expect(dupReorder.success).toBe(false);
    if (!dupReorder.success) {
      expect(dupReorder.error.issues[0]?.message).toBe('duplicate_item_ids');
    }
  });

  it('accepts optional taskVersion on nested create/reorder schemas and rejects it inline on createTask', () => {
    expect(
      createChecklistItemInputSchema.parse({ text: 'Check', taskVersion: 3 }).taskVersion,
    ).toBe(3);
    expect(
      reorderChecklistInputSchema.parse({ itemIds: [ITEM_ID], taskVersion: 2 }).taskVersion,
    ).toBe(2);
    expect(
      createReminderInputSchema.parse({ kind: 'offset', offsetMinutes: 10, taskVersion: 4 })
        .taskVersion,
    ).toBe(4);
    expect(
      createReminderInputSchema.parse({
        kind: 'allday',
        daysBefore: 1,
        atTime: '08:00',
        taskVersion: 5,
      }).taskVersion,
    ).toBe(5);

    const invalidCases = [
      createChecklistItemInputSchema.safeParse({ text: 'Check', taskVersion: 0 }),
      reorderChecklistInputSchema.safeParse({ itemIds: [ITEM_ID], taskVersion: -1 }),
      createReminderInputSchema.safeParse({ kind: 'offset', offsetMinutes: 10, taskVersion: 1.5 }),
      createReminderInputSchema.safeParse({ kind: 'allday', daysBefore: 0, taskVersion: '1' }),
    ];
    for (const res of invalidCases) {
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toBe('invalid_version');
      }
    }

    const inlineChecklist = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'Inline checklist with taskVersion',
      checklist: [{ text: 'a', taskVersion: 1 }],
    });
    expect(inlineChecklist.success).toBe(false);
    if (!inlineChecklist.success) {
      expect(inlineChecklist.error.issues[0]?.message).toBe('unknown_field');
    }

    const inlineReminder = createTaskInputSchema.safeParse({
      listId: LIST_ID,
      title: 'Inline reminder with taskVersion',
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '09:00',
      reminders: [{ kind: 'offset', offsetMinutes: 10, taskVersion: 1 }],
    });
    expect(inlineReminder.success).toBe(false);
    if (!inlineReminder.success) {
      expect(inlineReminder.error.issues[0]?.message).toBe('unknown_field');
    }
  });

  it('validates reopenTaskInputSchema and duplicateTaskInputSchema', () => {
    expect(reopenTaskInputSchema.parse({ version: 2 })).toEqual({ version: 2 });
    const badReopen = reopenTaskInputSchema.safeParse({ version: 0 });
    expect(badReopen.success).toBe(false);
    if (!badReopen.success) {
      expect(badReopen.error.issues[0]?.message).toBe('invalid_version');
    }

    expect(duplicateTaskInputSchema.parse({})).toEqual({});
    const upperV7 = '01950000-0000-7ABC-8DEF-0000000000D4';
    expect(duplicateTaskInputSchema.parse({ id: upperV7, title: '  Custom title  ' })).toEqual({
      id: upperV7.toLowerCase(),
      title: 'Custom title',
    });

    const blankTitle = duplicateTaskInputSchema.safeParse({ title: '   ' });
    expect(blankTitle.success).toBe(false);
    if (!blankTitle.success) {
      expect(blankTitle.error.issues[0]?.message).toBe('invalid_title');
    }

    const longTitle = duplicateTaskInputSchema.safeParse({ title: 'a'.repeat(501) });
    expect(longTitle.success).toBe(false);
    if (!longTitle.success) {
      expect(longTitle.error.issues[0]?.message).toBe('title_too_long');
    }
  });
});
