import { z } from './zod.js';
import { versionSchema } from './me.js';
import { MAX_REMINDERS_PER_TASK } from './reminders.js';
import {
  allDayReminderInputSchema,
  dateKindSchema,
  isoPlainDateSchema,
  isoPlainTimeSchema,
  offsetReminderInputSchema,
  regionTimeZoneSchema,
  remindersListInputSchema,
  repeatFromSchema,
  taskDateInputSchema,
  taskRecurrenceInputSchema,
} from './schemas.js';
import { isValidFractionalKey } from './sort-key.js';

function strictObjectError(invalidObjectCode: string) {
  return (issue: { readonly code: string }): string =>
    issue.code === 'unrecognized_keys' ? 'unknown_field' : invalidObjectCode;
}

/** Any valid UUID string (used for lookups, references, and path parameters), normalized to lowercase. Emits `'invalid_uuid'`. */
export const uuidSchema = z.uuid({ error: 'invalid_uuid' }).transform((v) => v.toLowerCase());

/** UUIDv7 string for client-generated primary keys on create, normalized to lowercase. Emits `'invalid_uuid'`. */
export const uuidv7Schema = z.uuidv7({ error: 'invalid_uuid' }).transform((v) => v.toLowerCase());

/** Task priority: 0 = none, 1 = low, 3 = medium, 5 = high (DATA-MODEL.md). */
export const taskPrioritySchema = z.union(
  [z.literal(0), z.literal(1), z.literal(3), z.literal(5)],
  { error: 'invalid_priority' },
);
export type TaskPriority = z.infer<typeof taskPrioritySchema>;

/** Task status: `'open'` or `'completed'`. */
export const taskStatusSchema = z.enum(['open', 'completed'], { error: 'invalid_status' });
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/** Fractional-indexing sort key (valid fractional key, max 256 bytes, ASCII C-sortable). */
export const sortKeySchema = z
  .string({ error: 'invalid_sort_key' })
  .min(1, { error: 'invalid_sort_key' })
  .max(256, { error: 'invalid_sort_key' })
  .refine(isValidFractionalKey, { error: 'invalid_sort_key' });

export { versionSchema };

export const MAX_TASK_TITLE_LENGTH = 500;
export const MAX_TASK_DESCRIPTION_LENGTH = 50_000;
export const MAX_CHECKLIST_TEXT_LENGTH = 500;
export const MAX_CHECKLIST_ITEMS_ON_CREATE = 200;
export const MAX_TAGS_PER_TASK = 50;

/** Deduplicated list of tag UUIDs (lowercased before duplicate detection). */
export const tagIdsInputSchema = z
  .array(uuidSchema, { error: 'invalid_tag_ids' })
  .max(MAX_TAGS_PER_TASK, { error: 'too_many_tags' })
  .refine((ids) => new Set(ids).size === ids.length, { error: 'duplicate_tag_ids' });

export const taskTitleSchema = z
  .string({ error: 'invalid_title' })
  .trim()
  .min(1, { error: 'invalid_title' })
  .max(MAX_TASK_TITLE_LENGTH, { error: 'title_too_long' });

export const taskDescriptionSchema = z
  .string({ error: 'invalid_description' })
  .max(MAX_TASK_DESCRIPTION_LENGTH, { error: 'description_too_long' });

export const checklistItemTextSchema = z
  .string({ error: 'invalid_checklist_text' })
  .trim()
  .min(1, { error: 'invalid_checklist_text' })
  .max(MAX_CHECKLIST_TEXT_LENGTH, { error: 'checklist_text_too_long' });

// --- Checklist inputs ---------------------------------------------------------------------------

const inlineChecklistItemInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    text: checklistItemTextSchema,
    checked: z.boolean({ error: 'invalid_checked' }).optional().default(false),
    sortKey: sortKeySchema.optional(),
  },
  { error: strictObjectError('invalid_checklist_item') },
);

export const createChecklistItemInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    text: checklistItemTextSchema,
    checked: z.boolean({ error: 'invalid_checked' }).optional().default(false),
    sortKey: sortKeySchema.optional(),
    taskVersion: versionSchema.optional(),
  },
  { error: strictObjectError('invalid_checklist_item') },
);
export type CreateChecklistItemInput = z.infer<typeof createChecklistItemInputSchema>;

export const updateChecklistItemInputSchema = z
  .strictObject(
    {
      version: versionSchema,
      taskVersion: versionSchema.optional(),
      text: checklistItemTextSchema.optional(),
      checked: z.boolean({ error: 'invalid_checked' }).optional(),
      sortKey: sortKeySchema.optional(),
    },
    { error: strictObjectError('invalid_checklist_item') },
  )
  .refine((v) => v.text !== undefined || v.checked !== undefined || v.sortKey !== undefined, {
    error: 'empty_patch',
  });
export type UpdateChecklistItemInput = z.infer<typeof updateChecklistItemInputSchema>;

export const reorderChecklistInputSchema = z.strictObject(
  {
    itemIds: z
      .array(uuidSchema, { error: 'invalid_item_ids' })
      .min(1, { error: 'invalid_item_ids' })
      .refine((ids) => new Set(ids).size === ids.length, { error: 'duplicate_item_ids' }),
    taskVersion: versionSchema.optional(),
  },
  { error: strictObjectError('invalid_reorder_input') },
);
export type ReorderChecklistInput = z.infer<typeof reorderChecklistInputSchema>;

// --- Reminder CRUD inputs -----------------------------------------------------------------------

const inlineOffsetReminderInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    kind: offsetReminderInputSchema.shape.kind,
    offsetMinutes: offsetReminderInputSchema.shape.offsetMinutes,
  },
  { error: strictObjectError('invalid_reminder') },
);

const inlineAllDayReminderInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    kind: allDayReminderInputSchema.shape.kind,
    daysBefore: allDayReminderInputSchema.shape.daysBefore,
    atTime: allDayReminderInputSchema.shape.atTime,
  },
  { error: strictObjectError('invalid_reminder') },
);

const inlineReminderInputSchema = z.discriminatedUnion(
  'kind',
  [inlineOffsetReminderInputSchema, inlineAllDayReminderInputSchema],
  { error: 'invalid_reminder_kind' },
);

const createOffsetReminderInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    kind: offsetReminderInputSchema.shape.kind,
    offsetMinutes: offsetReminderInputSchema.shape.offsetMinutes,
    taskVersion: versionSchema.optional(),
  },
  { error: strictObjectError('invalid_reminder') },
);

const createAllDayReminderInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    kind: allDayReminderInputSchema.shape.kind,
    daysBefore: allDayReminderInputSchema.shape.daysBefore,
    atTime: allDayReminderInputSchema.shape.atTime,
    taskVersion: versionSchema.optional(),
  },
  { error: strictObjectError('invalid_reminder') },
);

export const createReminderInputSchema = z.discriminatedUnion(
  'kind',
  [createOffsetReminderInputSchema, createAllDayReminderInputSchema],
  { error: 'invalid_reminder_kind' },
);
export type CreateReminderInput = z.infer<typeof createReminderInputSchema>;

const updateOffsetReminderInputSchema = z.strictObject(
  {
    version: versionSchema,
    kind: offsetReminderInputSchema.shape.kind,
    offsetMinutes: offsetReminderInputSchema.shape.offsetMinutes,
  },
  { error: strictObjectError('invalid_reminder') },
);

const updateAllDayReminderInputSchema = z.strictObject(
  {
    version: versionSchema,
    kind: allDayReminderInputSchema.shape.kind,
    daysBefore: allDayReminderInputSchema.shape.daysBefore,
    atTime: allDayReminderInputSchema.shape.atTime,
  },
  { error: strictObjectError('invalid_reminder') },
);

export const updateReminderInputSchema = z.discriminatedUnion(
  'kind',
  [updateOffsetReminderInputSchema, updateAllDayReminderInputSchema],
  { error: 'invalid_reminder_kind' },
);
export type UpdateReminderInput = z.infer<typeof updateReminderInputSchema>;

// --- Task inputs --------------------------------------------------------------------------------

const createTaskRawSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    listId: uuidSchema.optional(),
    parentId: uuidSchema.nullable().optional().default(null),
    title: taskTitleSchema,
    description: taskDescriptionSchema.optional().default(''),
    priority: taskPrioritySchema.optional().default(0),
    sortKey: sortKeySchema.optional(),
    dateKind: dateKindSchema.optional().default('none'),
    dueDate: isoPlainDateSchema.nullable().optional().default(null),
    dueTime: isoPlainTimeSchema.nullable().optional().default(null),
    timeZone: regionTimeZoneSchema.nullable().optional().default(null),
    rrule: z.string({ error: 'invalid_rrule' }).nullable().optional().default(null),
    repeatFrom: repeatFromSchema.nullable().optional().default(null),
    checklist: z
      .array(inlineChecklistItemInputSchema, { error: 'invalid_checklist' })
      .max(MAX_CHECKLIST_ITEMS_ON_CREATE, { error: 'too_many_checklist_items' })
      .optional(),
    reminders: z
      .array(inlineReminderInputSchema, { error: 'invalid_reminders' })
      .max(MAX_REMINDERS_PER_TASK, { error: 'too_many_reminders' })
      .optional(),
    tagIds: tagIdsInputSchema.optional(),
  },
  { error: strictObjectError('invalid_task_input') },
);

export const createTaskInputSchema = createTaskRawSchema.transform((raw, ctx) => {
  if (raw.listId === undefined && raw.parentId === null) {
    ctx.addIssue({ code: 'custom', path: ['listId'], message: 'list_id_required' });
    return z.NEVER;
  }

  if (raw.checklist) {
    const seen = new Set<string>();
    for (const item of raw.checklist) {
      if (item.id !== undefined) {
        if (seen.has(item.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['checklist'],
            message: 'duplicate_checklist_item_ids',
          });
          return z.NEVER;
        }
        seen.add(item.id);
      }
    }
  }

  if (raw.reminders) {
    const seen = new Set<string>();
    for (const r of raw.reminders) {
      if (r.id !== undefined) {
        if (seen.has(r.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['reminders'],
            message: 'duplicate_reminder_ids',
          });
          return z.NEVER;
        }
        seen.add(r.id);
      }
    }
  }

  const dateParsed = taskDateInputSchema.safeParse({
    dateKind: raw.dateKind,
    dueDate: raw.dueDate,
    dueTime: raw.dueTime,
    timeZone: raw.timeZone,
  });
  if (!dateParsed.success) {
    for (const issue of dateParsed.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    return z.NEVER;
  }

  let canonicalRRule: string | null = null;
  let repeatFrom: 'due' | 'completion' | null = null;
  if (raw.rrule !== null || raw.repeatFrom !== null) {
    if (raw.parentId !== null) {
      ctx.addIssue({ code: 'custom', path: ['rrule'], message: 'subtask_cannot_recur' });
      return z.NEVER;
    }
    if (dateParsed.data.dateKind === 'none') {
      ctx.addIssue({ code: 'custom', path: ['rrule'], message: 'recurrence_requires_date' });
      return z.NEVER;
    }
    if (raw.rrule === null || raw.repeatFrom === null) {
      ctx.addIssue({ code: 'custom', path: ['rrule'], message: 'invalid_recurrence' });
      return z.NEVER;
    }
    const recParsed = taskRecurrenceInputSchema.safeParse({
      rrule: raw.rrule,
      repeatFrom: raw.repeatFrom,
    });
    if (!recParsed.success) {
      for (const issue of recParsed.error.issues) {
        ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
      }
      return z.NEVER;
    }
    canonicalRRule = recParsed.data.rrule;
    repeatFrom = recParsed.data.repeatFrom;
  }

  return {
    id: raw.id,
    listId: raw.listId,
    parentId: raw.parentId,
    title: raw.title,
    description: raw.description,
    priority: raw.priority,
    sortKey: raw.sortKey,
    dateKind: dateParsed.data.dateKind,
    dueDate: dateParsed.data.dueDate,
    dueTime: dateParsed.data.dueTime,
    timeZone: dateParsed.data.timeZone,
    rrule: canonicalRRule,
    repeatFrom,
    checklist: raw.checklist,
    reminders: raw.reminders,
    tagIds: raw.tagIds,
  };
});
export type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

export const updateTaskInputSchema = z.strictObject(
  {
    version: versionSchema,
    title: taskTitleSchema.optional(),
    description: taskDescriptionSchema.optional(),
    priority: taskPrioritySchema.optional(),
    listId: uuidSchema.optional(),
    sortKey: sortKeySchema.optional(),
    dateKind: dateKindSchema.optional(),
    dueDate: isoPlainDateSchema.nullable().optional(),
    dueTime: isoPlainTimeSchema.nullable().optional(),
    timeZone: regionTimeZoneSchema.nullable().optional(),
    rrule: z.string({ error: 'invalid_rrule' }).nullable().optional(),
    repeatFrom: repeatFromSchema.nullable().optional(),
    reminders: remindersListInputSchema.optional(),
    tagIds: tagIdsInputSchema.optional(),
  },
  { error: strictObjectError('invalid_task_patch') },
);
export type UpdateTaskInput = z.infer<typeof updateTaskInputSchema>;

export const completeTaskInputSchema = z.strictObject(
  {
    version: versionSchema,
    completeSubtasks: z.boolean({ error: 'invalid_complete_subtasks' }).optional(),
  },
  { error: strictObjectError('invalid_complete_input') },
);
export type CompleteTaskInput = z.infer<typeof completeTaskInputSchema>;

export const skipTaskInputSchema = z.strictObject(
  {
    version: versionSchema,
  },
  { error: strictObjectError('invalid_skip_input') },
);
export type SkipTaskInput = z.infer<typeof skipTaskInputSchema>;

/** Maximum age of a completion that the server accepts for Undo. */
export const UNDO_WINDOW_SECONDS = 60;

export const undoTaskInputSchema = z.strictObject(
  {
    completionId: uuidSchema,
  },
  { error: strictObjectError('invalid_undo_input') },
);
export type UndoTaskInput = z.infer<typeof undoTaskInputSchema>;

export const restoreTaskInputSchema = z.strictObject(
  {
    version: versionSchema,
  },
  { error: strictObjectError('invalid_restore_input') },
);
export type RestoreTaskInput = z.infer<typeof restoreTaskInputSchema>;

export const reopenTaskInputSchema = z.strictObject(
  {
    version: versionSchema,
  },
  { error: strictObjectError('invalid_reopen_input') },
);
export type ReopenTaskInput = z.infer<typeof reopenTaskInputSchema>;

export const duplicateTaskInputSchema = z.strictObject(
  {
    id: uuidv7Schema.optional(),
    title: taskTitleSchema.optional(),
  },
  { error: strictObjectError('invalid_duplicate_input') },
);
export type DuplicateTaskInput = z.infer<typeof duplicateTaskInputSchema>;

// --- Response schemas (DTOs) --------------------------------------------------------------------

export const listResponseSchema = z.object({
  id: z.uuid(),
  folderId: z.uuid().nullable(),
  name: z.string(),
  color: z.string().nullable(),
  kind: z.enum(['normal', 'inbox']),
  sortKey: z.string(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ListDto = z.infer<typeof listResponseSchema>;

export const listsResponseSchema = z.object({
  lists: z.array(listResponseSchema),
});
export type ListsResponse = z.infer<typeof listsResponseSchema>;

export const checklistItemResponseSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  text: z.string(),
  checked: z.boolean(),
  checkedAt: z.string().nullable(),
  sortKey: z.string(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ChecklistItemDto = z.infer<typeof checklistItemResponseSchema>;

export const reminderResponseSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  triggerType: z.enum(['time', 'location', 'wifi']),
  kind: z.enum(['offset', 'allday']),
  offsetMinutes: z.number().int().nullable(),
  daysBefore: z.number().int().nullable(),
  atTime: z.string().nullable(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ReminderDto = z.infer<typeof reminderResponseSchema>;

const taskBaseResponseSchema = z.object({
  id: z.uuid(),
  listId: z.uuid(),
  parentId: z.uuid().nullable(),
  createdBy: z.uuid(),
  title: z.string(),
  description: z.string(),
  priority: taskPrioritySchema,
  status: taskStatusSchema,
  completedAt: z.string().nullable(),
  completedBy: z.uuid().nullable(),
  sortKey: z.string(),
  dateKind: dateKindSchema,
  dueDate: z.string().nullable(),
  dueTime: z.string().nullable(),
  timeZone: z.string().nullable(),
  dueAt: z.string().nullable(),
  rrule: z.string().nullable(),
  repeatFrom: repeatFromSchema.nullable(),
  seriesStart: z.string().nullable(),
  occurrenceCount: z.number().int(),
  version: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  checklist: z.array(checklistItemResponseSchema),
  reminders: z.array(reminderResponseSchema),
  tagIds: z.array(z.uuid()),
});

export const subtaskResponseSchema = taskBaseResponseSchema;
export type SubtaskDto = z.infer<typeof subtaskResponseSchema>;

export const taskResponseSchema = taskBaseResponseSchema.extend({
  subtasks: z.array(subtaskResponseSchema),
});
export type TaskDto = z.infer<typeof taskResponseSchema>;

export const tasksResponseSchema = z.object({
  tasks: z.array(taskResponseSchema),
});
export type TasksResponse = z.infer<typeof tasksResponseSchema>;

export const completionResponseSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  kind: z.enum(['completed', 'skipped', 'reverted', 'reopened']),
  occurrenceDate: z.string().nullable(),
  occurrenceTime: z.string().nullable(),
  completedAt: z.string(),
  completedBy: z.uuid(),
  revertsId: z.uuid().nullable(),
});
export type CompletionDto = z.infer<typeof completionResponseSchema>;

export const completeTaskResponseSchema = z.object({
  task: taskResponseSchema,
  completion: completionResponseSchema,
  seriesEnded: z.boolean(),
  endReason: z.enum(['count', 'until', 'exhausted']).optional(),
});
export type CompleteTaskResponse = z.infer<typeof completeTaskResponseSchema>;

export const undoTaskResponseSchema = z.object({
  task: taskResponseSchema,
  reversion: completionResponseSchema,
});
export type UndoTaskResponse = z.infer<typeof undoTaskResponseSchema>;

export const deleteTaskResponseSchema = z.object({
  id: z.uuid(),
  version: z.number().int(),
  deletedAt: z.string(),
});
export type DeleteTaskResponse = z.infer<typeof deleteTaskResponseSchema>;
