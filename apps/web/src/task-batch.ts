import { computeReminderFireAt, type TaskDto, type UpdateTaskInput } from '@brinketask/core';
import type { Notice } from './Notices';
import * as api from './api/tasks';
type Undo = () => Promise<unknown>;
export type Operation = (row: TaskDto) => Promise<Undo>;
type Patch = Omit<UpdateTaskInput, 'version'>;

async function collectBatch<T>(work: (() => Promise<T>)[]) {
  const values: T[] = [];
  let failed = 0;
  let conflict = false;
  // Serialize parent/child mutations and keep processing independent conflicts.
  for (const apply of work) {
    try {
      values.push(await apply());
    } catch (error) {
      if (error instanceof api.ApiError && error.kind === 'unauthenticated') throw error;
      conflict ||= error instanceof api.ApiError && error.kind === 'version_conflict';
      failed++;
    }
  }
  return { values, failed, conflict };
}

export function edit(make: (row: TaskDto) => [Patch, Patch]): Operation {
  return async (row) => {
    const [change, restore] = make(row);
    const saved = await api.patch(row.id, { ...change, version: row.version });
    return () => api.patch(row.id, { ...restore, version: saved.version });
  };
}

export function runTaskBatch(
  operation: Operation,
  targets: TaskDto[],
  {
    run,
    changed,
    notify,
    t,
  }: {
    run: (action: () => Promise<void>, id?: string) => Promise<void>;
    changed: () => void;
    notify: (notice: Notice) => void;
    t: import('i18next').TFunction;
  },
  selectionSize = targets.length,
) {
  void run(async () => {
    const result = await collectBatch(targets.map((task) => () => operation(task)));
    changed();
    const summary = (success: number, failed: number, conflict: boolean, undo = false) =>
      t(selectionSize === 1 ? 'menu.single' : 'menu.summary', {
        success,
        failed,
        undo: String(undo),
      }) + (conflict ? ' ' + t('errors.version_conflict') : '');
    notify({
      text: summary(result.values.length, result.failed, result.conflict),
      error: !!result.failed,
      duration: 10000,
      ...(result.values.length && {
        undo: () =>
          void run(async () => {
            const undone = await collectBatch(result.values.slice().reverse());
            changed();
            notify({
              text: summary(undone.values.length, undone.failed, undone.conflict, true),
              error: !!undone.failed,
              duration: 5000,
            });
          }),
      }),
    });
  });
}

export function setDueDay(value: string) {
  return edit((task) => [
    { dueDate: value, dateKind: task.dateKind === 'none' ? 'allday' : task.dateKind },
    { dueDate: task.dueDate, dateKind: task.dateKind },
  ]);
}

export function moveToToday(today: Temporal.PlainDate, profileZone: string) {
  return edit((task) => {
    const change: Patch = {
      dateKind: 'allday',
      dueDate: today.toString(),
      dueTime: null,
      timeZone: null,
    };
    const restore: Patch = {
      dateKind: task.dateKind,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      timeZone: task.timeZone,
    };
    if (task.dateKind === 'datetime' && task.reminders.length) {
      // All-day tasks require wall-clock reminders. Keep each reminder's local time
      // and number of civil days before the due day, including for pinned tasks.
      const occurrence = {
        dateKind: 'datetime' as const,
        dueDate: Temporal.PlainDate.from(task.dueDate!),
        dueTime: Temporal.PlainTime.from(task.dueTime!),
        timeZone: task.timeZone,
      };
      const context = { userTimeZone: profileZone };
      const dueDay = computeReminderFireAt(
        occurrence,
        { kind: 'offset', offsetMinutes: 0 },
        context,
      )
        .toZonedDateTimeISO(profileZone)
        .toPlainDate();
      const offsets = task.reminders.map((r) => ({
        kind: 'offset' as const,
        offsetMinutes: r.offsetMinutes!,
      }));
      change.reminders = offsets.map((offset) => {
        const local = computeReminderFireAt(occurrence, offset, context).toZonedDateTimeISO(
          profileZone,
        );
        return {
          kind: 'allday',
          daysBefore: local.toPlainDate().until(dueDay).days,
          atTime: local.toPlainTime().toString(),
        };
      });
      restore.reminders = offsets;
    }
    return [change, restore];
  });
}
