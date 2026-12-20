import { useTaskOrder } from './task-order';
import { OrderMenu } from './OrderMenu';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { dueLabel } from './view-format';
import {
  UNDO_WINDOW_SECONDS,
  type Me,
  type TaskDto,
  type ChecklistItemDto,
  type SubtaskDto,
} from '@brinketask/core';
import { ChevronRight, GripVertical, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import * as api from './api/tasks';

export type PartsEdit = (
  preview: TaskDto,
  write: () => Promise<unknown>,
  message: string,
  undo?: () => Promise<unknown>,
) => void;

function InlineText({
  value,
  label,
  busy,
  save,
}: {
  value?: string;
  label: string;
  busy: boolean;
  save: (text: string, clear: () => void) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(value ?? '');
  const [editing, edit] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    if (restoreFocus.current && !editing && !busy) {
      rename.current?.focus();
      restoreFocus.current = false;
    }
  }, [editing, busy]);
  if (value !== undefined && !editing)
    return (
      <Button
        ref={rename}
        disabled={busy}
        variant="ghost"
        className="min-w-0 flex-1 justify-start truncate px-1"
        aria-label={label}
        onClick={() => {
          setDraft(value);
          edit(true);
        }}
      >
        {value}
      </Button>
    );
  return (
    <Input
      data-add-child={label === t('parts.addChild') || undefined}
      aria-label={label}
      placeholder={label}
      value={draft}
      maxLength={500}
      data-inline-editing={editing || undefined}
      autoFocus={editing}
      readOnly={busy}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (editing) edit(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && editing) {
          e.preventDefault();
          e.stopPropagation();
          restoreFocus.current = true;
          edit(false);
        }
        if (e.key !== 'Enter' || e.nativeEvent.isComposing || busy || !draft.trim()) return;
        e.preventDefault();
        restoreFocus.current = editing;
        if (draft.trim() !== value) save(draft.trim(), () => setDraft(''));
        edit(false);
      }}
    />
  );
}

export function TaskParts({
  task,
  profile,
  busy,
  change,
  open,
}: {
  task: TaskDto;
  profile: Me;
  busy: boolean;
  change: PartsEdit;
  open: (id: string) => void;
}) {
  const { t } = useTranslation();
  const recent = useRef(new Map<string, { id: string; version: number; until: number }>());
  const dragging = useRef<string | null>(null);
  const [line, setLine] = useState<number>();
  const restorePartFocus = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!busy) {
      restorePartFocus.current?.();
      restorePartFocus.current = null;
    }
  }, [busy, task]);
  function focusAfterDelete(button: HTMLElement, index: number) {
    const section = button.closest('section')!;
    restorePartFocus.current = () => {
      const remaining = section.querySelectorAll<HTMLElement>('[role="checkbox"]');
      const target =
        remaining[index] ?? remaining[index - 1] ?? section.querySelector(':scope > input');
      if (target instanceof HTMLElement) target.focus();
    };
  }
  const openMenu = useRef<HTMLDetailsElement | null>(null);
  useEffect(() => {
    function dismiss(event: PointerEvent) {
      const menu = openMenu.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  const items = task.checklist;
  const children = task.subtasks;
  const childOrder = useTaskOrder(children, !busy, (changes, row, to, focus) => {
    if (focus) restorePartFocus.current = () => focus.focus();
    const next = children.filter((child) => child.id !== row.id);
    next.splice(to, 0, row);
    const keys = new Map(changes.map(({ row, sortKey }) => [row.id, sortKey]));
    change(
      {
        ...task,
        subtasks: next.map((child) => ({ ...child, sortKey: keys.get(child.id) ?? child.sortKey })),
      },
      async () => {
        for (const { row, sortKey } of changes)
          await api.patch(row.id, { version: row.version, sortKey });
      },
      t('parts.moved', { name: row.title, position: to + 1 }),
    );
  });
  function editItem(item: ChecklistItemDto, patch: { checked?: boolean; text?: string }) {
    change(
      { ...task, checklist: items.map((r) => (r.id === item.id ? { ...r, ...patch } : r)) },
      () => api.checklist(task, '/' + item.id, 'PATCH', { version: item.version, ...patch }),
      t('shell.saved'),
    );
  }
  function reorder(from: number, to: number, focus?: HTMLElement | null) {
    if (busy || from < 0 || to < 0 || to >= items.length || from === to) return;
    restorePartFocus.current = () => focus?.focus();
    const ordered = [...items];
    ordered.splice(to, 0, ...ordered.splice(from, 1));
    change(
      { ...task, checklist: ordered },
      () => api.checklist(task, '/reorder', 'POST', { itemIds: ordered.map((r) => r.id) }),
      t('parts.moved', { name: items[from]!.text, position: to + 1 }),
    );
  }
  function editChild(row: SubtaskDto, patch: Partial<SubtaskDto>, write: () => Promise<unknown>) {
    change(
      { ...task, subtasks: children.map((r) => (r.id === row.id ? { ...r, ...patch } : r)) },
      write,
      t('shell.saved'),
    );
  }
  const addIds = useRef(new Map<string, string>());
  function createId(kind: string, name: string) {
    const key = kind + name;
    const id = addIds.current.get(key) ?? api.newTaskId();
    addIds.current.set(key, id);
    async function submit(request: Promise<unknown>) {
      try {
        await request;
      } catch (error) {
        if (api.isDefinitiveCreateFailure(error)) addIds.current.delete(key);
        throw error;
      }
      addIds.current.delete(key);
    }
    return { id, submit };
  }
  return (
    <>
      {!task.parentId && (
        <section className="mt-5 space-y-2">
          <h2 title={t('parts.childHint')}>{t('detail.subtasks')}</h2>
          <p className="text-sm text-muted-foreground">{t('parts.childHint')}</p>
          {children.map((row, index) => {
            const { draggable, onDragStart, onDragEnd, ...rowProps } = childOrder.props(
              row.id,
              index,
            );
            return (
              <div {...rowProps} key={row.id} className="rounded-md border bg-card p-2">
                <div className="flex items-center gap-1">
                  {children.length > 1 && (
                    <span
                      draggable={draggable}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      className="inline-grid size-6 shrink-0 cursor-grab place-items-center"
                    >
                      <GripVertical size={16} aria-hidden="true" />
                    </span>
                  )}
                  <Checkbox
                    className={
                      {
                        0: '',
                        1: 'border-primary',
                        3: 'border-amber-600',
                        5: 'border-destructive',
                      }[row.priority]
                    }
                    aria-label={row.title}
                    checked={row.status === 'completed'}
                    disabled={busy}
                    onCheckedChange={(checked) => {
                      if (checked) {
                        let completionId: string;
                        change(
                          {
                            ...task,
                            subtasks: children.map((r) =>
                              r.id === row.id ? { ...r, status: 'completed' } : r,
                            ),
                          },
                          async () => {
                            // Leave five seconds for the Undo request to reach the server.
                            const until = performance.now() + (UNDO_WINDOW_SECONDS - 5) * 1000;
                            const result = await api.complete(row.id, row.version);
                            completionId = result.completion.id;
                            recent.current.set(row.id, {
                              id: completionId,
                              version: result.task.version,
                              until,
                            });
                          },
                          t('shell.completed'),
                          () => api.undo(row.id, completionId),
                        );
                      } else {
                        const completion = recent.current.get(row.id);
                        editChild(row, { status: 'open' }, () =>
                          completion &&
                          completion.version === row.version &&
                          performance.now() < completion.until
                            ? api.undo(row.id, completion.id)
                            : api.reopen(row.id, row.version),
                        );
                      }
                    }}
                  />
                  <InlineText
                    label={t('parts.rename', { name: row.title })}
                    value={row.title}
                    busy={busy}
                    save={(title) =>
                      editChild(row, { title }, () =>
                        api.patch(row.id, { version: row.version, title }),
                      )
                    }
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('parts.open', { name: row.title })}
                    disabled={busy}
                    onClick={() => open(row.id)}
                  >
                    <ChevronRight />
                  </Button>
                  {children.length > 1 && (
                    <OrderMenu
                      name={row.title}
                      index={index}
                      count={children.length}
                      enabled={!busy}
                      move={childOrder.move}
                    />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  {row.dueDate && (
                    <time
                      className="rounded-full bg-secondary px-2"
                      dateTime={
                        row.dueAt ?? (row.dueTime ? row.dueDate + 'T' + row.dueTime : row.dueDate)
                      }
                    >
                      {dueLabel(row, profile, t)}
                    </time>
                  )}
                  {row.priority > 0 && (
                    <span className="rounded-full bg-secondary px-2">
                      {t(`priority.p${row.priority}`)}
                    </span>
                  )}
                  {!!row.reminders.length && (
                    <span className="rounded-full bg-secondary px-2">
                      {t('parts.reminders', { count: row.reminders.length })}
                    </span>
                  )}
                  <Button
                    variant="ghost"
                    className="ml-auto"
                    disabled={busy}
                    aria-label={t('parts.remove', { name: row.title })}
                    onClick={(e) => {
                      focusAfterDelete(e.currentTarget, index);
                      let version: number;
                      change(
                        { ...task, subtasks: children.filter((r) => r.id !== row.id) },
                        async () => {
                          version = (await api.remove(row.id, row.version)).version;
                        },
                        t('parts.deleted', { name: row.title }),
                        () => api.restore(row.id, version),
                      );
                    }}
                  >
                    {t('parts.delete')}
                  </Button>
                </div>
              </div>
            );
          })}
          <InlineText
            label={t('parts.addChild')}
            busy={busy}
            save={(title, clear) => {
              const { id, submit } = createId('child', title);
              change(
                {
                  ...task,
                  subtasks: [
                    ...children,
                    {
                      listId: task.listId,
                      createdBy: profile.id,
                      createdAt: task.createdAt,
                      updatedAt: task.updatedAt,
                      sortKey: '',
                      description: '',
                      dateKind: 'none',
                      dueTime: null,
                      timeZone: null,
                      dueAt: null,
                      rrule: null,
                      repeatFrom: null,
                      seriesStart: null,
                      occurrenceCount: 0,
                      completedAt: null,
                      completedBy: null,
                      version: 1,
                      checklist: [],
                      tagIds: [],
                      id,
                      parentId: task.id,
                      title,
                      priority: 0,
                      status: 'open',
                      dueDate: null,
                      reminders: [],
                    },
                  ],
                },
                async () => {
                  await submit(api.create({ id, title, parentId: task.id }));
                  clear();
                },
                t('parts.added', { name: title }),
              );
            }}
          />
        </section>
      )}
      <section className="mt-5 space-y-2">
        <h2 title={t('parts.itemHint')}>{t('detail.checklist')}</h2>
        <p className="text-sm text-muted-foreground">{t('parts.itemHint')}</p>
        {items.length > 0 && (
          <progress
            className="h-1 w-full accent-primary"
            aria-label={t('parts.progress')}
            max={items.length}
            value={items.filter((r) => r.checked).length}
          />
        )}
        {items.map((item, index) => (
          <div
            key={item.id}
            className={
              'flex flex-wrap items-center gap-1 border-y-2 ' +
              (line === index
                ? 'border-t-primary border-b-transparent'
                : line === items.length && index === items.length - 1
                  ? 'border-b-primary border-t-transparent'
                  : 'border-transparent')
            }
            onKeyDown={(e) => {
              if (e.target instanceof HTMLInputElement) return;
              if (e.altKey && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
                e.preventDefault();
                reorder(index, index + (e.key === 'ArrowDown' ? 1 : -1), e.target as HTMLElement);
              }
            }}
            onDragOver={(e) => {
              if (!dragging.current || busy) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              setLine(index + Number(e.clientY > rect.top + rect.height / 2));
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = items.findIndex((r) => r.id === dragging.current);
              const rect = e.currentTarget.getBoundingClientRect();
              const slot = index + Number(e.clientY > rect.top + rect.height / 2);
              reorder(from, slot - Number(from < slot));
              setLine(undefined);
              dragging.current = null;
            }}
          >
            <span
              draggable={!busy}
              className="inline-grid size-6 shrink-0 cursor-grab place-items-center"
              onDragStart={(e) => {
                dragging.current = item.id;
                e.dataTransfer.setData('text/plain', item.id);
              }}
              onDragEnd={() => {
                dragging.current = null;
                setLine(undefined);
              }}
            >
              <GripVertical size={16} aria-hidden="true" />
            </span>
            <Checkbox
              className="rounded-full"
              aria-label={item.text}
              checked={item.checked}
              disabled={busy}
              onCheckedChange={(checked) => editItem(item, { checked: checked === true })}
            />
            <InlineText
              value={item.text}
              label={t('parts.rename', { name: item.text })}
              busy={busy}
              save={(text) => editItem(item, { text })}
            />
            <details
              className="relative"
              name={'options-' + task.id}
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
              }}
              onToggle={(e) => {
                if (e.currentTarget.open) openMenu.current = e.currentTarget;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && e.currentTarget.open) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector('summary')?.focus();
                }
              }}
            >
              <summary
                className="grid size-8 cursor-pointer place-items-center"
                aria-label={t('parts.options', { name: item.text })}
              >
                <MoreHorizontal />
              </summary>
              <div className="absolute right-0 z-10 grid rounded border bg-card p-1 shadow">
                {([-1, 1] as const).map((delta) => (
                  <Button
                    variant="ghost"
                    key={delta}
                    disabled={busy || !items[index + delta]}
                    onClick={(e) => {
                      const menu = e.currentTarget.closest('details');
                      if (menu) menu.open = false;
                      reorder(index, index + delta, menu?.querySelector('summary'));
                    }}
                  >
                    {t(delta < 0 ? 'parts.up' : 'parts.down')}
                  </Button>
                ))}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={(e) => {
                    focusAfterDelete(e.currentTarget, index);
                    const id = api.newTaskId();
                    change(
                      { ...task, checklist: items.filter((r) => r.id !== item.id) },
                      () => api.checklist(task, '/' + item.id, 'DELETE', {}),
                      t('parts.deleted', { name: item.text }),
                      async () => {
                        const fresh = await api.get(task.id);
                        const occupied = fresh.checklist.some(
                          (row) => row.sortKey === item.sortKey,
                        );
                        await api.checklist(fresh, '', 'POST', {
                          id,
                          text: item.text,
                          checked: item.checked,
                          ...(occupied ? {} : { sortKey: item.sortKey }),
                        });
                      },
                    );
                  }}
                >
                  {t('parts.delete')}
                </Button>
              </div>
            </details>
          </div>
        ))}
        <InlineText
          label={t('parts.addItem')}
          busy={busy}
          save={(text, clear) => {
            const { id, submit } = createId('item', text);
            change(
              {
                ...task,
                checklist: [
                  ...items,
                  {
                    id,
                    taskId: task.id,
                    text,
                    checked: false,
                    checkedAt: null,
                    sortKey: '',
                    version: 1,
                    createdAt: task.createdAt,
                    updatedAt: task.updatedAt,
                  },
                ],
              },
              async () => {
                await submit(api.checklist(task, '', 'POST', { id, text }));
                clear();
              },
              t('parts.added', { name: text }),
            );
          }}
        />
      </section>
    </>
  );
}
