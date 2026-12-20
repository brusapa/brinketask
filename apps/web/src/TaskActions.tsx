import { useState } from 'react';
import { Flag } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ListDto, Me, TagDto, TaskDto, UpdateTaskInput } from '@brinketask/core';
import { canMoveToList } from './task-order';
import { ActionMenu, type MenuAnchor, type MenuItem } from './ActionMenu';
import { CalendarField } from './CalendarField';
import { firstWeekday } from './view-format';
import { Dialog, DialogContent, DialogTitle } from './components/ui/dialog';
import { Button } from './components/ui/button';
import type { Notice } from './Notices';
import * as api from './api/tasks';

type Undo = () => Promise<unknown>;
type Operation = (row: TaskDto) => Promise<Undo>;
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

function edit(make: (row: TaskDto) => [Patch, Patch]): Operation {
  return async (row) => {
    const [change, restore] = make(row);
    const saved = await api.patch(row.id, { ...change, version: row.version });
    return () => api.patch(row.id, { ...restore, version: saved.version });
  };
}

export type TaskMenuState = { rows: TaskDto[]; anchor: MenuAnchor; bulk: boolean };
export function TaskActions({
  state,
  completedView,
  clock = Temporal.Now.instant,
  close,
  lists,
  tags,
  profile,
  run,
  changed,
  notify,
  addChild,
  complete,
}: {
  state: TaskMenuState;
  completedView: boolean;
  clock?: () => Temporal.Instant;
  close: () => void;
  lists: ListDto[];
  tags: TagDto[];
  profile: Me;
  run: (action: () => Promise<void>, id?: string) => Promise<void>;
  changed: () => void;
  notify: (notice: Notice) => void;
  addChild: (row: TaskDto) => void;
  complete: (row: TaskDto) => void;
}) {
  const { t } = useTranslation();
  const { rows, anchor, bulk } = state;
  const row = rows[0]!;
  const [dialog, setDialog] = useState<'date' | 'complete'>();
  const [picked, pick] = useState(row.dueDate ?? '');
  const openRows = rows.filter((task) => task.status === 'open' && !completedView);
  const completedRows = rows.filter((task) => task.status === 'completed');
  function batch(operation: Operation, targets = rows) {
    close();
    void run(async () => {
      const result = await collectBatch(targets.map((task) => () => operation(task)));
      changed();
      const summary = (success: number, failed: number, conflict: boolean, undo = false) =>
        t(rows.length === 1 ? 'menu.single' : 'menu.summary', {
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
  function date(value: string | null) {
    batch(
      edit((task) => {
        if (value)
          return [
            { dueDate: value, dateKind: task.dateKind === 'none' ? 'allday' : task.dateKind },
            { dueDate: task.dueDate, dateKind: task.dateKind },
          ];
        return [
          { dateKind: 'none', rrule: null, repeatFrom: null },
          {
            dateKind: task.dateKind,
            dueDate: task.dueDate,
            dueTime: task.dueTime?.slice(0, 5) ?? null,
            timeZone: task.timeZone,
            rrule: task.rrule,
            repeatFrom: task.repeatFrom,
            reminders: task.reminders.map((r) =>
              r.kind === 'offset'
                ? { kind: 'offset', offsetMinutes: r.offsetMinutes! }
                : {
                    kind: 'allday',
                    daysBefore: r.daysBefore!,
                    atTime: r.atTime?.slice(0, 5) ?? null,
                  },
            ),
          },
        ];
      }),
    );
  }
  function completeBatch(children?: boolean) {
    const cascading = new Set(
      openRows.filter((task) => children && !task.rrule).map((task) => task.id),
    );
    // Complete children first so the parent's Undo snapshot includes their final versions.
    const targets = [
      ...openRows.filter((task) => task.parentId && !cascading.has(task.parentId)),
      ...openRows.filter((task) => !task.parentId),
    ];
    batch(async (task) => {
      const result = await api.complete(task.id, task.version, task.rrule ? undefined : children);
      return () => api.undo(task.id, result.completion.id);
    }, targets);
  }
  const today = clock().toZonedDateTimeISO(profile.timeZone).toPlainDate();
  const nextWeek = today.add({
    days: (firstWeekday(profile.weekStart) - today.dayOfWeek + 7) % 7 || 7,
  });
  const selectedIds = new Set(rows.map((task) => task.id));
  const items: MenuItem[] = [
    {
      key: 'date',
      label: t('views.date'),
      children: [
        { label: t('views.today'), action: () => date(today.toString()) },
        { label: t('views.tomorrow'), action: () => date(today.add({ days: 1 }).toString()) },
        {
          label: t('menu.nextWeek'),
          action: () => date(nextWeek.toString()),
        },
        { label: t('menu.noDate'), action: () => date(null) },
        { label: t('menu.pick'), keepOpen: true, action: () => setDialog('date') },
      ],
    },
    {
      key: 'priority',
      label: t('detail.priority'),
      children: ([0, 1, 3, 5] as const).map((priority) => ({
        label: t(`priority.p${priority}`),
        icon: (
          <Flag
            aria-hidden="true"
            size={16}
            className={
              'mr-2 inline ' +
              {
                0: 'text-muted-foreground',
                1: 'text-primary',
                3: 'text-amber-600',
                5: 'text-destructive',
              }[priority]
            }
          />
        ),
        action: () => batch(edit((task) => [{ priority }, { priority: task.priority }])),
      })),
    },
    {
      key: 'move',
      label: t('org.move'),
      disabled: !lists.some((list) => canMoveToList(rows, list)),
      children: lists.map((list) => ({
        label: list.name,
        disabled: !canMoveToList(rows, list),
        action: () =>
          batch(
            edit((task) => [{ listId: list.id }, { listId: task.listId, sortKey: task.sortKey }]),
            rows.filter((task) => task.listId !== list.id),
          ),
      })),
    },
    {
      key: 'tags',
      label: t('org.tags'),
      disabled: !tags.length,
      children: tags.flatMap((tag) => {
        const checked = rows.every((task) => task.tagIds.includes(tag.id));
        return (bulk ? [true, false] : [!checked]).map((add) => ({
          label: bulk ? t(add ? 'menu.addTag' : 'menu.removeTag', { name: tag.name }) : tag.name,
          ...(!bulk && { checked }),
          action: () =>
            batch(
              edit((task) => [
                {
                  tagIds: add
                    ? [...new Set([...task.tagIds, tag.id])]
                    : task.tagIds.filter((id) => id !== tag.id),
                },
                { tagIds: task.tagIds },
              ]),
            ),
        }));
      }),
    },
    ...(!bulk
      ? [
          { label: t('parts.addChild'), disabled: !!row.parentId, action: () => addChild(row) },
          {
            label: t('menu.duplicate'),
            action: () =>
              run(async () => {
                await api.duplicate(row.id, api.newTaskId());
                changed();
              }, row.id),
          },
          {
            label: t('menu.copy'),
            action: () =>
              run(async () => {
                await navigator.clipboard.writeText(
                  new URL('/tasks/' + row.id, location.origin).href,
                );
                notify({ text: t('menu.copied'), duration: 3000 });
              }),
          },
        ]
      : []),
    ...(openRows.length
      ? [
          {
            keepOpen: bulk,
            label: t(completedRows.length ? 'menu.completeOpen' : 'report.complete'),
            action: () => {
              if (!bulk) complete(row);
              else if (
                openRows.some(
                  (task) => !task.rrule && task.subtasks.some((child) => child.status === 'open'),
                )
              )
                setDialog('complete');
              else completeBatch();
            },
          },
        ]
      : []),
    ...(completedRows.length
      ? [
          {
            label: t(openRows.length ? 'menu.reopenCompleted' : 'menu.reopen'),
            action: () =>
              batch(async (task) => {
                const reopened = await api.reopen(task.id, task.version);
                return () => api.complete(task.id, reopened.version);
              }, completedRows),
          },
        ]
      : []),
    {
      label: t('org.delete'),
      danger: true,
      action: () =>
        batch(
          async (task) => {
            const deleted = await api.remove(task.id, task.version);
            return () => api.restore(task.id, deleted.version);
          },
          rows.filter((task) => !task.parentId || !selectedIds.has(task.parentId)),
        ),
    },
  ];
  if (dialog)
    return (
      <Dialog
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            anchor.trigger.focus();
          }}
        >
          <DialogTitle>{t(dialog === 'date' ? 'views.date' : 'actions.prompt')}</DialogTitle>
          {dialog === 'date' ? (
            <>
              <CalendarField
                initiallyOpen
                label={t('views.date')}
                profile={profile}
                value={picked}
                change={pick}
              />
              <Button disabled={!picked} onClick={() => date(picked)}>
                {t('detail.save')}
              </Button>
            </>
          ) : (
            <>
              {[true, false].map((value) => (
                <Button key={String(value)} onClick={() => completeBatch(value)}>
                  {t(value ? 'actions.yes' : 'actions.no')}
                </Button>
              ))}
            </>
          )}
          <Button variant="outline" onClick={close}>
            {t('actions.cancel')}
          </Button>
        </DialogContent>
      </Dialog>
    );
  return <ActionMenu anchor={anchor} items={items} label={t('menu.actions')} close={close} />;
}
