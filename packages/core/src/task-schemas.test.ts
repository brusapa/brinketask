import { describe, expect, it } from 'vitest';
import {
  completeTaskInputSchema,
  createChecklistItemInputSchema,
  createReminderInputSchema,
  createTaskInputSchema,
  reorderChecklistInputSchema,
  restoreTaskInputSchema,
  skipTaskInputSchema,
  undoTaskInputSchema,
  updateChecklistItemInputSchema,
  updateReminderInputSchema,
  updateTaskInputSchema,
} from './task-schemas.js';

const LIST_ID = '01950000-0000-7000-8000-000000000001';
const TASK_ID = '01950000-0000-7000-8000-000000000002';
const ITEM_ID = '01950000-0000-7000-8000-000000000003';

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
});
