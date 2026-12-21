import { z } from './zod.js';
import { RecurrenceValidationError } from './errors.js';
import type { TaskDateKind } from './reminders.js';
import { taskPrioritySchema, taskResponseSchema, type TaskPriority } from './task-schemas.js';
import {
  isValidIsoPlainDateString,
  parseIsoPlainDate,
  parseIsoPlainTime,
  resolveWallClockValidated,
} from './temporal.js';
import { validateIanaTimeZone } from './time-zone.js';

function strictObjectError(invalidObjectCode: string) {
  return (issue: { readonly code: string }): string =>
    issue.code === 'unrecognized_keys' ? 'unknown_field' : invalidObjectCode;
}

/** Number of civil days covered by the Next 7 Days smart list (`today..today+6`). */
export const NEXT_7_DAYS_COUNT = 7;

/** Default and maximum page sizes for `GET /api/v1/views/completed`. */
export const DEFAULT_COMPLETED_LIMIT = 50;
export const MAX_COMPLETED_LIMIT = 100;

/** Smart-list bucket assigned to an open task at a given instant in the user's profile zone. */
export type SmartListBucket = 'overdue' | 'today' | 'tomorrow' | 'later' | 'none';

export interface SmartListClassification {
  readonly bucket: SmartListBucket;
  readonly civilDay: Temporal.PlainDate | null;
}

/**
 * Task date fields consumed by {@link classifyTaskForSmartList} and {@link compareTasksForSort}.
 * Accepts either Temporal values or canonical ISO strings (matching DB rows and API DTOs).
 */
export interface SmartListTaskDateInput {
  readonly dateKind: TaskDateKind;
  readonly dueDate: Temporal.PlainDate | string | null;
  readonly dueTime: Temporal.PlainTime | string | null;
  readonly timeZone: string | null;
  readonly dueAt?: Temporal.Instant | string | null;
}

export const TASK_SORT_MODES = ['manual', 'date', 'priority'] as const;
export type TaskSortMode = (typeof TASK_SORT_MODES)[number];

export interface SortableTask extends SmartListTaskDateInput {
  readonly id: string;
  readonly sortKey: string;
  readonly priority: TaskPriority;
}

function toPlainDate(value: Temporal.PlainDate | string | null): Temporal.PlainDate {
  if (value === null) {
    throw new RecurrenceValidationError('Due date is required for dated tasks', 'invalid_date');
  }
  return typeof value === 'string' ? parseIsoPlainDate(value) : value;
}

function toPlainTime(value: Temporal.PlainTime | string | null): Temporal.PlainTime {
  if (value === null) {
    throw new RecurrenceValidationError('Due time is required for datetime tasks', 'invalid_time');
  }
  return typeof value === 'string' ? parseIsoPlainTime(value) : value;
}

function toInstant(value: Temporal.Instant | string): Temporal.Instant {
  if (typeof value !== 'string') {
    return value;
  }
  try {
    return Temporal.Instant.from(value);
  } catch {
    throw new RecurrenceValidationError(
      `Invalid due_at instant (expected ISO-8601 UTC instant), got "${value}"`,
      'invalid_due_at',
    );
  }
}

interface ResolvedTaskSchedule {
  readonly civilDay: Temporal.PlainDate | null;
  readonly dueInstant: Temporal.Instant | null;
}

function resolveTaskScheduleInProfileZone(
  task: SmartListTaskDateInput,
  canonicalProfileZone: string,
): ResolvedTaskSchedule {
  if (task.dateKind === 'none') {
    return { civilDay: null, dueInstant: null };
  }
  if (task.dateKind === 'allday') {
    return { civilDay: toPlainDate(task.dueDate), dueInstant: null };
  }
  if (task.timeZone === null) {
    const dueZdt = resolveWallClockValidated(
      toPlainDate(task.dueDate),
      toPlainTime(task.dueTime),
      canonicalProfileZone,
    );
    return { civilDay: dueZdt.toPlainDate(), dueInstant: dueZdt.toInstant() };
  }
  const canonicalTaskZone = validateIanaTimeZone(task.timeZone);
  const dueInstant =
    task.dueAt !== undefined && task.dueAt !== null
      ? toInstant(task.dueAt)
      : resolveWallClockValidated(
          toPlainDate(task.dueDate),
          toPlainTime(task.dueTime),
          canonicalTaskZone,
        ).toInstant();
  const civilDay = dueInstant.toZonedDateTimeISO(canonicalProfileZone).toPlainDate();
  return { civilDay, dueInstant };
}

/**
 * Returns the current civil date (`today`) in `profileZone` at the injected instant `now`.
 */
export function getProfileToday(profileZone: string, now: Temporal.Instant): Temporal.PlainDate {
  const canonicalProfileZone = validateIanaTimeZone(profileZone);
  return now.toZonedDateTimeISO(canonicalProfileZone).toPlainDate();
}

/**
 * Returns the 7 civil dates (`today..today+6`) that form the Next 7 Days smart list.
 */
export function getNext7DaysDates(today: Temporal.PlainDate): readonly Temporal.PlainDate[] {
  const dates: Temporal.PlainDate[] = [];
  for (let offset = 0; offset < NEXT_7_DAYS_COUNT; offset += 1) {
    dates.push(offset === 0 ? today : today.add({ days: offset }));
  }
  return dates;
}

/**
 * Checks whether a classified task's `civilDay` falls within `[today, today + 6]` inclusive.
 */
export function isCivilDayInNext7Days(
  civilDay: Temporal.PlainDate | null,
  today: Temporal.PlainDate,
): boolean {
  if (civilDay === null) return false;
  const end = today.add({ days: NEXT_7_DAYS_COUNT - 1 });
  return (
    Temporal.PlainDate.compare(civilDay, today) >= 0 &&
    Temporal.PlainDate.compare(civilDay, end) <= 0
  );
}

/**
 * Pure smart-list classification per SPEC-MVP §5.3:
 * - Civil days (`today`, `tomorrow`, `civilDay`) are always evaluated in `profileZone`.
 * - Floating datetimes (`timeZone === null`) interpret `(dueDate, dueTime)` in `profileZone`
 *   with `disambiguation: 'compatible'` (DST gap shifts forward; overlap picks first instant).
 * - Pinned datetimes (`timeZone !== null`) convert their resolved instant (`dueAt`, or resolved
 *   in `task.timeZone` if `dueAt` is omitted) into `profileZone` before deriving `civilDay`.
 * - All-day tasks are `'overdue'` when `dueDate < today`.
 * - Timed tasks are `'overdue'` when `dueInstant < now` (strictly past), even if `civilDay` is
 *   still `today`.
 */
export function classifyTaskForSmartList(
  task: SmartListTaskDateInput,
  profileZone: string,
  now: Temporal.Instant,
): SmartListClassification {
  const canonicalProfileZone = validateIanaTimeZone(profileZone);
  if (task.dateKind === 'none') {
    return { bucket: 'none', civilDay: null };
  }

  const today = now.toZonedDateTimeISO(canonicalProfileZone).toPlainDate();
  const tomorrow = today.add({ days: 1 });
  const { civilDay, dueInstant } = resolveTaskScheduleInProfileZone(task, canonicalProfileZone);

  if (task.dateKind === 'allday') {
    const cmp = Temporal.PlainDate.compare(civilDay!, today);
    if (cmp < 0) return { bucket: 'overdue', civilDay };
    if (cmp === 0) return { bucket: 'today', civilDay };
    if (civilDay!.equals(tomorrow)) return { bucket: 'tomorrow', civilDay };
    return { bucket: 'later', civilDay };
  }

  if (Temporal.Instant.compare(dueInstant!, now) < 0) {
    return { bucket: 'overdue', civilDay };
  }
  if (Temporal.PlainDate.compare(civilDay!, today) <= 0) {
    return { bucket: 'today', civilDay };
  }
  if (civilDay!.equals(tomorrow)) {
    return { bucket: 'tomorrow', civilDay };
  }
  return { bucket: 'later', civilDay };
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareManualTieBreak(
  a: { readonly sortKey: string; readonly id: string },
  b: { readonly sortKey: string; readonly id: string },
): number {
  const sortKeyCmp = compareAscii(a.sortKey, b.sortKey);
  if (sortKeyCmp !== 0) return sortKeyCmp;
  return compareAscii(a.id, b.id);
}

function compareResolvedDateEntries(
  a: { readonly item: SortableTask; readonly schedule: ResolvedTaskSchedule },
  b: { readonly item: SortableTask; readonly schedule: ResolvedTaskSchedule },
): number {
  const aDay = a.schedule.civilDay;
  const bDay = b.schedule.civilDay;
  if (aDay === null && bDay === null) return compareManualTieBreak(a.item, b.item);
  if (aDay === null) return 1;
  if (bDay === null) return -1;

  const dayCmp = Temporal.PlainDate.compare(aDay, bDay);
  if (dayCmp !== 0) return dayCmp;

  // Within the same civil day, all-day tasks sort before timed tasks, then timed tasks by instant.
  const aInst = a.schedule.dueInstant;
  const bInst = b.schedule.dueInstant;
  if (aInst === null && bInst === null) return compareManualTieBreak(a.item, b.item);
  if (aInst === null) return -1;
  if (bInst === null) return 1;

  const instCmp = Temporal.Instant.compare(aInst, bInst);
  if (instCmp !== 0) return instCmp;

  return compareManualTieBreak(a.item, b.item);
}

/**
 * Deterministic comparator for task list endpoints (`manual`, `date`, `priority`):
 * - `manual`: `sortKey ASC` (ASCII byte-wise / `COLLATE "C"`), then `id ASC`.
 * - `priority`: `priority DESC` (`5 > 3 > 1 > 0`), then `sortKey ASC`, then `id ASC`.
 * - `date`: dated tasks before undated (`NULLS LAST`); ordered by profile-zone `civilDay ASC`,
 *   all-day tasks before timed tasks on the same day, timed tasks by `dueInstant ASC`, then
 *   `sortKey ASC`, then `id ASC`.
 */
export function compareTasksForSort(
  a: SortableTask,
  b: SortableTask,
  mode: TaskSortMode,
  profileZone?: string,
): number {
  if (mode === 'manual') {
    return compareManualTieBreak(a, b);
  }
  if (mode === 'priority') {
    const prioDiff = b.priority - a.priority;
    if (prioDiff !== 0) return prioDiff;
    return compareManualTieBreak(a, b);
  }
  const canonicalProfileZone = validateIanaTimeZone(profileZone ?? '');
  return compareResolvedDateEntries(
    { item: a, schedule: resolveTaskScheduleInProfileZone(a, canonicalProfileZone) },
    { item: b, schedule: resolveTaskScheduleInProfileZone(b, canonicalProfileZone) },
  );
}

/**
 * Returns a new array sorted according to `mode`, precomputing Temporal schedules once per item
 * when `mode === 'date'`.
 */
export function sortTasksForView<T extends SortableTask>(
  items: readonly T[],
  mode: TaskSortMode,
  profileZone?: string,
): T[] {
  if (mode === 'manual') {
    return [...items].sort(compareManualTieBreak);
  }
  if (mode === 'priority') {
    return [...items].sort((a, b) => {
      const prioDiff = b.priority - a.priority;
      return prioDiff !== 0 ? prioDiff : compareManualTieBreak(a, b);
    });
  }
  const canonicalProfileZone = validateIanaTimeZone(profileZone ?? '');
  return items
    .map((item) => ({
      item,
      schedule: resolveTaskScheduleInProfileZone(item, canonicalProfileZone),
    }))
    .sort(compareResolvedDateEntries)
    .map((entry) => entry.item);
}

// --- Shared Zod schemas (query + strict response DTOs) ------------------------------------------

export const taskSortModeSchema = z.enum(TASK_SORT_MODES, { error: 'invalid_sort' });

export const taskParentRefSchema = z.strictObject(
  {
    id: z.uuid(),
    title: z.string(),
  },
  { error: strictObjectError('invalid_parent_ref') },
);
export type TaskParentRefDto = z.infer<typeof taskParentRefSchema>;

export const viewTaskResponseSchema = z.strictObject(
  {
    ...taskResponseSchema.shape,
    parent: taskParentRefSchema.nullable(),
  },
  { error: strictObjectError('invalid_view_task') },
);
export type ViewTaskDto = z.infer<typeof viewTaskResponseSchema>;

export const todayViewResponseSchema = z.strictObject(
  {
    overdue: z.array(viewTaskResponseSchema),
    today: z.array(viewTaskResponseSchema),
  },
  { error: strictObjectError('invalid_today_view') },
);
export type TodayViewResponse = z.infer<typeof todayViewResponseSchema>;

export const tomorrowViewResponseSchema = z.strictObject(
  {
    tasks: z.array(viewTaskResponseSchema),
  },
  { error: strictObjectError('invalid_tomorrow_view') },
);
export type TomorrowViewResponse = z.infer<typeof tomorrowViewResponseSchema>;

export const next7DayGroupResponseSchema = z.strictObject(
  {
    date: z
      .string({ error: 'invalid_date' })
      .refine(isValidIsoPlainDateString, { error: 'invalid_date' }),
    tasks: z.array(viewTaskResponseSchema),
  },
  { error: strictObjectError('invalid_next7_day') },
);
export type Next7DayGroupDto = z.infer<typeof next7DayGroupResponseSchema>;

export const next7ViewResponseSchema = z.strictObject(
  {
    days: z.array(next7DayGroupResponseSchema).length(NEXT_7_DAYS_COUNT),
  },
  { error: strictObjectError('invalid_next7_view') },
);
export type Next7ViewResponse = z.infer<typeof next7ViewResponseSchema>;

export const tagTasksResponseSchema = z.strictObject(
  {
    tasks: z.array(viewTaskResponseSchema),
  },
  { error: strictObjectError('invalid_tag_tasks') },
);
export type TagTasksResponse = z.infer<typeof tagTasksResponseSchema>;

export const completedItemResponseSchema = z.strictObject(
  {
    id: z.uuid(),
    completionId: z.uuid().nullable(),
    taskId: z.uuid(),
    listId: z.uuid(),
    listName: z.string(),
    listColor: z.string().nullable(),
    parentId: z.uuid().nullable(),
    parent: taskParentRefSchema.nullable(),
    title: z.string(),
    priority: taskPrioritySchema,
    isRecurring: z.boolean(),
    occurrenceDate: z.string().nullable(),
    occurrenceTime: z.string().nullable(),
    completedAt: z.string(),
    completedBy: z.uuid().nullable(),
    tagIds: z.array(z.uuid()),
  },
  { error: strictObjectError('invalid_completed_item') },
);
export type CompletedItemDto = z.infer<typeof completedItemResponseSchema>;

export const completedViewResponseSchema = z.strictObject(
  {
    items: z.array(completedItemResponseSchema),
    nextCursor: z.string().nullable(),
  },
  { error: strictObjectError('invalid_completed_view') },
);
export type CompletedViewResponse = z.infer<typeof completedViewResponseSchema>;

const nonNegativeCountSchema = z.number().int().min(0);

export const smartCountsSchema = z.strictObject(
  {
    today: nonNegativeCountSchema,
    tomorrow: nonNegativeCountSchema,
    next7: nonNegativeCountSchema,
    inbox: nonNegativeCountSchema,
  },
  { error: strictObjectError('invalid_smart_counts') },
);
export type SmartCountsDto = z.infer<typeof smartCountsSchema>;

export const countsResponseSchema = z.strictObject(
  {
    smart: smartCountsSchema,
    lists: z.record(z.uuid(), nonNegativeCountSchema),
    tags: z.record(z.uuid(), nonNegativeCountSchema),
  },
  { error: strictObjectError('invalid_counts_response') },
);
export type CountsResponse = z.infer<typeof countsResponseSchema>;
