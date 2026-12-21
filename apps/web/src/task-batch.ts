import type { TaskDto, UpdateTaskInput } from '@brinketask/core';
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
