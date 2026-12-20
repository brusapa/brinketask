import { Completed } from './Completed';
import { TaskActions, type TaskMenuState } from './TaskActions';
import { OrderMenu } from './OrderMenu';
import { readBrowserPreference, writeBrowserPreference } from './browser-preferences';
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ClockAlert } from 'lucide-react';
import {
  sortTasksForView,
  type FolderDto,
  type ListDto,
  type Me,
  type SnoozePreset,
  type TagDto,
  type TaskDto,
  type TaskSortMode,
  type ViewTaskDto,
} from '@brinketask/core';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogTitle, DialogContent } from '@/components/ui/dialog';
import { TaskComposer } from './QuickAdd';
import { NativeSelect } from '@/components/ui/native-select';
import * as api from './api/tasks';
import { sections, type OpenView } from './api/views';
import { dateLabel, dueLabel } from './view-format';
import type { SnoozedFirings } from './Snooze';
import { Search } from './Search';
import { Detail } from './Detail';
import { Notices, type Notice } from './Notices';

import { canMoveToList, TaskDrag, useTaskOrder } from './task-order';

const mobileQuery = '(max-width: 760px)';
function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
const isMobile = () => window.matchMedia(mobileQuery).matches;

export function TaskList({
  list,
  completedView = false,
  search = false,
  notice: zoneNotice,
  view,
  heading,
  invalidate,
  folders,
  lists,
  tags,
  linked,
  revision,
  reloadOrganization,
  onExpired,
  profile,
}: {
  profile: Me;
  completedView?: boolean;
  search?: boolean;
  notice?: ReactNode;
  list: ListDto;
  view: OpenView | undefined;
  heading: string;
  invalidate: () => void;
  folders: FolderDto[];
  lists: ListDto[];
  tags: TagDto[];
  revision: number;
  reloadOrganization: () => Promise<void>;
  linked?: TaskDto | undefined;
  onExpired: () => void;
}) {
  const { t } = useTranslation();
  const sortKey = 'brinketask.sort.' + profile.id + '.' + (view ?? list.id);
  const [sort, setSort] = useState<TaskSortMode>(() => {
    const saved = readBrowserPreference(sortKey);
    return saved === 'date' || saved === 'priority' ? saved : view ? 'date' : 'manual';
  });
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof sections>>>([]);
  const [rows, setRows] = useState<TaskDto[]>([]);
  const [loadedRevision, setLoadedRevision] = useState<number>();
  const loaded = loadedRevision === revision;
  const refreshing = loadedRevision !== undefined && !loaded;
  const [linkedTask, setLinkedTask] = useState(linked);
  const linkedId = useRef(linked?.id);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [selected, select] = useState<string | undefined>(linked?.id);
  const [completing, setCompleting] = useState<string>();
  const visibleRows = rows.filter((row) => row.id !== completing);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const lock = useRef(false);
  const [writing, setBusy] = useState(false);
  const busy = writing || refreshing;
  const [notice, notify] = useState<Notice & { loadError?: true }>();
  const containers = linkedTask ? [...rows, linkedTask] : rows;
  const container = containers.find((r) => r.subtasks.some((child) => child.id === selected));
  const nested = container?.subtasks.find((child) => child.id === selected);
  const active =
    rows.find((row) => row.id === selected) ??
    (selected === linkedTask?.id ? linkedTask : undefined) ??
    (nested ? { ...nested, subtasks: [] } : undefined);
  const focusChild = useRef<string>(undefined);
  const activeId = active?.id;
  const mobile = useSyncExternalStore(subscribeToWidth, isMobile);
  const modal = mobile && !!active;
  const [noticeHost, setNoticeHost] = useState<HTMLDivElement | null>(null);
  const main = useRef<HTMLElement>(null);
  const moveFocus = useRef<() => HTMLElement | null>(undefined);
  const previousTask = useRef<string>(undefined);
  useLayoutEffect(() => {
    const background = main.current?.closest<HTMLElement>('.workspace');
    if (!background || !modal) return;
    background.inert = true;
    return () => {
      background.inert = false;
    };
  }, [modal]);
  useLayoutEffect(() => {
    if (moveFocus.current) {
      if (document.activeElement === document.body) moveFocus.current()?.focus();
      if (!busy) moveFocus.current = undefined;
    } else if (!activeId && previousTask.current && document.activeElement === document.body) {
      const row = document.getElementById(
        (search ? 'search-task-' : 'task-') + previousTask.current,
      );
      (
        row ??
        ((search && document.getElementById('search-query')) || null) ??
        document.getElementById('quick-add') ??
        document.getElementById('list-heading')
      )?.focus();
    }
    previousTask.current = activeId;
  }, [activeId, search, busy, rows]);
  function report(e: unknown) {
    const kind = e instanceof api.ApiError ? e.kind : 'failed';
    if (kind === 'unauthenticated') onExpired();
    else notify({ text: t(`errors.${kind}`), error: true, duration: 10000 });
  }
  useEffect(() => {
    let live = true;
    if (search || completedView) return;
    const request = view
      ? sections(view, sort).then((groups) => {
          if (live) setGroups(groups);
          return { tasks: groups.flatMap((group) => group.tasks) };
        })
      : api.tasks(list.id, sort);
    request
      .then(async ({ tasks }) => {
        const detailId = linkedId.current;
        let detail = linked;
        if (
          live &&
          (revision > 0 || detailId !== linked?.id) &&
          detailId &&
          !tasks.some((row) => row.id === detailId)
        ) {
          try {
            const fresh = await api.get(detailId);
            const match = view || fresh.listId === list.id ? fresh : undefined;
            detail = match;
            if (live) setLinkedTask(match);
          } catch (e) {
            if (!(e instanceof api.ApiError && e.kind === 'not_found')) throw e;
            detail = undefined;
            if (live) setLinkedTask(undefined);
          }
        }
        if (live) {
          setRows(tasks);
          select((id) =>
            id === detail?.id ||
            detail?.subtasks.some((child) => child.id === id) ||
            tasks.some((row) => row.id === id || row.subtasks.some((child) => child.id === id))
              ? id
              : undefined,
          );
          notify((current) => (current?.loadError ? undefined : current));
          setLoadedRevision(revision);
          setLoadFailed(false);
        }
      })
      .catch(async (e: unknown) => {
        if (!live) return;
        if (view?.startsWith('tag/') && e instanceof api.ApiError && e.kind === 'not_found') {
          try {
            await reloadOrganization();
          } catch (orgError) {
            e = orgError;
          }
          if (!live) return;
        }
        if (e instanceof api.ApiError && e.kind === 'unauthenticated') onExpired();
        else {
          setLoadFailed(true);
          notify({
            text: t(e instanceof api.ApiError ? `errors.${e.kind}` : 'errors.failed'),
            error: true,
            loadError: true,
            duration: 10000,
          });
        }
      });
    return () => {
      live = false;
    };
  }, [
    completedView,
    search,
    list.id,
    onExpired,
    t,
    attempt,
    linked,
    revision,
    view,
    sort,
    reloadOrganization,
  ]);
  function replace(task: TaskDto) {
    if (task.parentId) {
      const update = (row: TaskDto) =>
        row.id === task.id
          ? { ...row, ...task }
          : row.id === task.parentId
            ? {
                ...row,
                subtasks: row.subtasks.map((child) => (child.id === task.id ? task : child)),
              }
            : row;
      setRows((prev) => prev.map(update).filter((row) => !view || row.status === 'open'));
      if (view && task.status !== 'open') select((id) => (id === task.id ? undefined : id));
      setLinkedTask((prev) => prev && update(prev));
      return;
    }
    setLinkedTask((prev) => (prev?.id === task.id ? task : prev));
    if (search || completedView) return;
    if (view) {
      setRows((current) =>
        current.flatMap((row) => {
          if (row.id === task.id) return task.status === 'open' ? [{ ...row, ...task }] : [];
          if (row.parentId !== task.id) return [row];
          const child = task.subtasks.find((part) => part.id === row.id);
          return child?.status === 'open' ? [{ ...row, ...child }] : [];
        }),
      );
      if (task.status !== 'open') select((id) => (id === task.id ? undefined : id));
      return;
    }
    const visible = task.listId === list.id && task.status === 'open';
    if (!visible) select((current) => (current === task.id ? undefined : current));
    setRows((prev) => {
      const next = prev.filter((r) => r.id !== task.id);
      if (visible) next.push(task);
      return sortTasksForView(next, sort, profile.timeZone);
    });
  }
  async function run(
    action: () => Promise<void>,
    id?: string,
    refreshMissing?: 'task' | 'organization',
  ) {
    if (lock.current || refreshing) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
      if (completedView || search || view || !mounted.current) invalidate();
    } catch (e) {
      let error = e;
      if (
        e instanceof api.ApiError &&
        (e.kind === 'version_conflict' || (refreshMissing && e.kind === 'not_found')) &&
        id
      ) {
        try {
          replace(await api.get(id));
          if (completedView || search || view || !mounted.current) invalidate();
          if (e.kind === 'not_found') {
            if (refreshMissing === 'organization') {
              try {
                await reloadOrganization();
                notify({ text: t('org.missingTarget'), error: true, duration: 10000 });
              } catch (orgError) {
                report(orgError);
              }
            } else report(e);
            return;
          }
        } catch (refreshError) {
          error = refreshError;
        }
      }
      if (error instanceof api.ApiError && error.kind === 'not_found' && id) {
        if (search || view) invalidate();
        const pruneChild = (row: TaskDto) =>
          row.subtasks.some((child) => child.id === id)
            ? { ...row, subtasks: row.subtasks.filter((child) => child.id !== id) }
            : row;
        setRows((prev) => prev.filter((row) => row.id !== id).map(pruneChild));
        setLinkedTask((prev) => (prev && prev.id !== id ? pruneChild(prev) : undefined));
        if (linkedId.current === id) linkedId.current = undefined;
        select((current) => (current === id ? undefined : current));
      }
      report(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const manual = !view && !search && sort === 'manual';
  const order = useTaskOrder(visibleRows, manual && !busy, (changes, row, to, focus) => {
    void run(
      async () => {
        if (focus) moveFocus.current = () => focus;
        for (const { row, sortKey } of changes) replace({ ...row, sortKey });
        try {
          for (const { row, sortKey } of changes)
            replace(await api.patch(row.id, { version: row.version, sortKey }));
          notify({ text: t('parts.moved', { name: row.title, position: to + 1 }), duration: 3000 });
        } catch (error) {
          for (const { row } of changes) replace(row);
          if (changes.length > 1) invalidate();
          throw error;
        }
      },
      row.id,
      'task',
    );
  });
  const drag = useContext(TaskDrag);
  useEffect(
    () => () => {
      drag.current = null;
    },
    [drag],
  );
  const [marked, setMarked] = useState<string[]>([]);
  const [menu, setMenu] = useState<TaskMenuState>();
  const [historyGeneration, refreshHistory] = useState(0);
  const anchorId = useRef<string>(undefined);
  function openMenu(
    tasks: (TaskDto | { id: string })[],
    trigger: HTMLElement,
    bulk = false,
    point?: { clientX: number; clientY: number },
  ) {
    if (busy || !tasks.length) return;
    const rect = trigger.getBoundingClientRect();
    const anchor = { trigger, x: point?.clientX ?? rect.left, y: point?.clientY ?? rect.bottom };
    if (tasks.every((task): task is TaskDto => 'version' in task)) {
      setMenu({ rows: tasks, bulk, anchor });
      return;
    }
    void run(async () => {
      const rows = [];
      for (const task of tasks) rows.push(await api.get(task.id));
      setMenu({ rows, bulk, anchor });
    });
  }
  function toggleMarked(id: string) {
    anchorId.current = id;
    setMarked((current) =>
      current.includes(id) ? current.filter((mark) => mark !== id) : [...current, id],
    );
  }
  function clearSelection(e: React.KeyboardEvent<HTMLElement>) {
    e.preventDefault();
    e.stopPropagation();
    setMarked([]);
    if (e.currentTarget.hasAttribute('data-selection-bar')) listFocusTarget()?.focus();
  }
  function listFocusTarget() {
    return document.getElementById(search ? 'search-query' : 'list-heading');
  }
  function rowEvents(
    task: TaskDto | { id: string },
    visible: (TaskDto | { id: string })[],
  ): React.HTMLAttributes<HTMLElement> {
    const trigger = (el: HTMLElement) =>
      el.querySelector<HTMLButtonElement>('[data-task-actions]')!;
    return {
      onContextMenu: (e) => {
        e.preventDefault();
        openMenu([task], trigger(e.currentTarget), false, e);
      },
      onKeyDownCapture: (e) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault();
          openMenu([task], e.target instanceof HTMLElement ? e.target : trigger(e.currentTarget));
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault();
          setMarked(visible.map((r) => r.id));
        } else if (
          (e.ctrlKey || e.metaKey) &&
          e.key === ' ' &&
          e.target instanceof Element &&
          e.target.closest('[data-task-title]')
        ) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) toggleMarked(task.id);
        } else if (e.key === 'Escape' && marked.length) {
          clearSelection(e);
        }
      },
      onMouseDownCapture: (e) => {
        if (e.shiftKey && e.target instanceof Element && e.target.closest('[data-task-title]'))
          e.preventDefault();
      },
      onClickCapture: (e) => {
        if (!(e.target instanceof Element) || !e.target.closest('[data-task-title]')) return;
        if (e.shiftKey || e.metaKey || e.ctrlKey) {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            const start = visible.findIndex((r) => r.id === anchorId.current);
            const end = visible.findIndex((r) => r.id === task.id);
            setMarked(
              visible
                .slice(Math.min(start < 0 ? end : start, end), Math.max(start, end) + 1)
                .map((r) => r.id),
            );
          } else toggleMarked(task.id);
        } else {
          anchorId.current = task.id;
          setMarked([]);
        }
      },
    };
  }
  function menuButton(task: Pick<TaskDto, 'id' | 'title'>) {
    return (
      <Button
        data-task-actions
        variant="ghost"
        size="icon"
        aria-label={t('menu.rowActions', { title: task.title })}
        aria-expanded={!!menu && !menu.bulk && menu.rows[0]?.id === task.id}
        aria-haspopup="menu"
        disabled={busy}
        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
        onClick={(e) => openMenu([task], e.currentTarget)}
      >
        …
      </Button>
    );
  }
  function selectionBar(visible: (TaskDto | { id: string })[]) {
    const tasks = visible.filter((task) => marked.includes(task.id));
    if (!tasks.length) return null;
    return (
      <div
        data-selection-bar
        className="flex items-center gap-2 rounded border bg-card p-2"
        onKeyDown={(e) => {
          if (e.key === 'Escape') clearSelection(e);
        }}
      >
        {t('menu.selected', { count: tasks.length })}
        <Button
          aria-haspopup="menu"
          aria-expanded={!!menu?.bulk}
          disabled={busy}
          onClick={(e) => openMenu(tasks, e.currentTarget, true)}
        >
          {t('menu.bulk')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setMarked([]);
            listFocusTarget()?.focus();
          }}
        >
          {t('menu.clear')}
        </Button>
      </div>
    );
  }
  function focusAfterRowMove(id: string) {
    const index = visibleRows.findIndex((entry) => entry.id === id);
    const neighbors = [...visibleRows.slice(index + 1), ...visibleRows.slice(0, index).reverse()];
    moveFocus.current = () => {
      const current = document.getElementById('task-' + id);
      if (current) return current.closest('li')!.querySelector('summary') ?? current;
      for (const neighbor of neighbors) {
        const button = document.getElementById('task-' + neighbor.id);
        if (button) return button;
      }
      return document.getElementById('quick-add') ?? document.getElementById('list-heading');
    };
  }
  function moveTasks(selected: TaskDto[], destination: ListDto) {
    const tasks = selected.filter((task) => task.listId !== destination.id);
    const moved: { before: TaskDto; after: TaskDto }[] = [];
    async function undo() {
      let failure: Error | undefined;
      for (const { before, after } of moved) {
        try {
          replace(
            await api.patch(before.id, {
              version: after.version,
              listId: before.listId,
              sortKey: before.sortKey,
            }),
          );
        } catch (error) {
          failure = error instanceof Error ? error : new Error();
          if (error instanceof api.ApiError && error.kind === 'unauthenticated') break;
        }
      }
      if (failure) {
        invalidate();
        throw failure;
      }
      notify(undefined);
    }
    void run(
      async () => {
        let failed = false;
        for (const before of tasks) {
          try {
            const after = await api.patch(before.id, {
              version: before.version,
              listId: destination.id,
            });
            moved.push({ before, after });
            replace(after);
          } catch (error) {
            if (error instanceof api.ApiError && error.kind === 'unauthenticated') throw error;
            failed = true;
            if (tasks.length === 1) throw error;
          }
        }
        if (failed) invalidate();
        setMarked([]);
        notify({
          text: t(failed ? 'order.partial' : 'order.moved', {
            name: destination.name,
            count: moved.length,
          }),
          error: failed,
          duration: 10000,
          ...(moved.length && { undo: () => void run(undo) }),
        });
      },
      tasks[0]?.id,
      'organization',
    );
  }
  const [prompt, setPrompt] = useState<TaskDto>();
  const closeFocus = useRef<HTMLElement | null>(null);
  function removeFromGroups(id: string) {
    if (view)
      setGroups((previous) =>
        previous.map((group) => ({
          ...group,
          tasks: group.tasks.filter((row) => row.id !== id),
        })),
      );
  }
  function showCompletion(
    task: TaskDto,
    result: Awaited<ReturnType<typeof api.complete>>,
    message: 'actions.skipped' | 'shell.completed',
  ) {
    replace(result.task);
    removeFromGroups(task.id);
    notify({
      text:
        message === 'shell.completed' && task.rrule && !result.seriesEnded && result.task.dueDate
          ? t('views.next', { date: dueLabel(result.task, profile, t) })
          : t(message),
      duration: 10000,
      undo: () =>
        void run(async () => {
          notify(undefined);
          if (!view && !search) replace(task);
          try {
            replace((await api.undo(task.id, result.completion.id)).task);
          } catch (e) {
            if (search || view) invalidate();
            else replace(result.task);
            throw e;
          }
        }, task.id),
    });
  }
  function skip(task: TaskDto) {
    void run(async () => {
      showCompletion(task, await api.skip(task.id, task.version), 'actions.skipped');
    }, task.id);
  }
  function requestCompletion(row: TaskDto) {
    if (busy) return;
    if (!row.rrule && row.subtasks.some((child) => child.status === 'open')) {
      closeFocus.current = document.getElementById(
        (search ? 'search-complete-' : 'complete-') + row.id,
      );
      setPrompt(row);
    } else complete(row);
  }
  function complete(task: TaskDto, completeSubtasks?: boolean) {
    void run(async () => {
      const index = visibleRows.findIndex((row) => row.id === task.id);
      const neighbor = visibleRows[index + 1] ?? visibleRows[index - 1];
      const target = document.getElementById(
        search
          ? 'search-query'
          : neighbor
            ? 'complete-' + neighbor.id
            : view
              ? 'list-heading'
              : 'quick-add',
      );
      if (completeSubtasks === undefined) target?.focus();
      else closeFocus.current = target;
      setCompleting(task.id);
      try {
        showCompletion(
          task,
          await api.complete(task.id, task.version, completeSubtasks),
          'shell.completed',
        );
      } finally {
        setCompleting(undefined);
      }
    }, task.id);
  }
  const [snoozedFirings, setSnoozedFirings] = useState<SnoozedFirings>({});
  function snooze(task: TaskDto, reminderId: string, preset: SnoozePreset, original: number) {
    void run(async () => {
      try {
        const result = await api.snooze(task.id, reminderId, preset);
        const fireAt = Temporal.Instant.from(result.fireAt);
        setSnoozedFirings((prev) => ({ ...prev, [reminderId]: { original, fireAt } }));
        notify({ text: t(`actions.${result.status}`), duration: 5000 });
      } catch (e) {
        if (!(e instanceof api.ApiError)) throw e;
        if (
          e.kind === 'not_fired' ||
          e.kind === 'stale_occurrence' ||
          e.kind === 'already_handled'
        ) {
          notify({
            text:
              e.kind === 'already_handled' ? t('actions.already_handled') : t(`errors.${e.kind}`),
            duration: 5000,
          });
          return;
        }
        if (e.kind !== 'not_found') throw e;
        replace(await api.get(task.id));
        notify({ text: t('actions.reminderChanged'), duration: 5000 });
      }
    }, task.id);
  }
  function remove(task: TaskDto) {
    void run(async () => {
      const deleted = await api.remove(task.id, task.version);
      removeFromGroups(task.id);
      if (task.parentId) replace(await api.get(task.parentId));
      setRows((prev) => prev.filter((r) => r.id !== task.id));
      select((current) => (current === task.id ? undefined : current));
      notify({
        text: t('shell.deleted'),
        duration: 10000,
        undo: () =>
          void run(async () => {
            notify(undefined);
            const restored = await api.restore(task.id, deleted.version);
            replace(restored.parentId ? await api.get(restored.parentId) : restored);
          }, task.id),
      });
    }, task.id);
  }
  function dayHeading(date: Temporal.PlainDate) {
    return t('views.weekdayDate', {
      weekday: date.toLocaleString(profile.locale, { weekday: 'long' }),
      date: dateLabel(date, profile.dateFormat),
    });
  }
  function renderList() {
    if (completedView)
      return (
        <Completed
          key={historyGeneration}
          notice={zoneNotice}
          revision={revision}
          profile={profile}
          expired={onExpired}
          rowEvents={rowEvents}
          menuButton={menuButton}
          selectionBar={selectionBar}
          marked={marked}
          open={(task) => {
            setLinkedTask(task);
            linkedId.current = task.id;
            select(task.id);
          }}
        />
      );
    if (search)
      return (
        <Search
          rowEvents={rowEvents}
          menuButton={menuButton}
          selectionBar={selectionBar}
          marked={marked}
          profile={profile}
          revision={revision}
          busy={busy}
          expired={onExpired}
          open={(task) => {
            linkedId.current = task.id;
            setLinkedTask(task);
            select(task.id);
          }}
          complete={requestCompletion}
        />
      );
    return (
      <main ref={main} className="task-list">
        <h1 id="list-heading" tabIndex={-1}>
          {heading}
        </h1>
        {zoneNotice}
        {selectionBar(visibleRows)}
        <label className="my-3 flex items-center gap-2">
          {t('views.sort')}
          <NativeSelect
            value={sort}
            onChange={(event) => {
              const value = event.target.value as TaskSortMode;
              writeBrowserPreference(sortKey, value);
              setSort(value);
              setLoadedRevision(undefined);
              setLoadFailed(false);
            }}
          >
            {(['manual', 'date', 'priority'] as const)
              .filter((mode) => !view || mode !== 'manual')
              .map((mode) => (
                <option key={mode} value={mode}>
                  {t(`views.${mode}`)}
                </option>
              ))}
          </NativeSelect>
        </label>
        {!manual && <p className="text-sm text-muted-foreground">{t('order.manual')}</p>}
        <TaskComposer
          listId={(view && lists.find((l) => l.kind === 'inbox')?.id) || list.id}
          lists={lists}
          tags={tags}
          profile={profile}
          readOnly={!loaded || busy}
          busy={busy}
          run={run}
          created={(task, text) => {
            replace(task);
            notify(view ? { text, duration: 3000 } : undefined);
          }}
        />
        <p role="status" className={view && loadedRevision !== undefined ? 'sr-only' : undefined}>
          {loadFailed
            ? ''
            : loadedRevision === undefined
              ? t('session.loading')
              : !visibleRows.length
                ? t(view ? 'views.nothing' : 'shell.empty')
                : ''}
        </p>
        {loadedRevision !== undefined && !loadFailed ? (
          <>
            {(view ? groups : [{ heading: '', tasks: visibleRows }]).map((group) => {
              const tasks = view
                ? group.tasks.flatMap(
                    (entry) => visibleRows.find((row) => row.id === entry.id) ?? [],
                  )
                : group.tasks;
              return (
                <section key={group.heading} className="mb-5">
                  <h2
                    className={
                      group.heading === 'overdue'
                        ? 'flex items-center gap-2 text-destructive'
                        : undefined
                    }
                  >
                    {group.heading === 'overdue' && <ClockAlert aria-hidden="true" size={16} />}
                    {group.heading === 'today' || group.heading === 'overdue'
                      ? t(`views.${group.heading}`)
                      : group.heading
                        ? dayHeading(Temporal.PlainDate.from(group.heading))
                        : t('shell.count', { count: tasks.length })}
                  </h2>
                  <ul aria-busy={refreshing}>
                    {tasks.map((row, index) => {
                      const source = lists.find((list) => list.id === row.listId);
                      const moveGroup = marked.includes(row.id)
                        ? visibleRows.filter((r) => marked.includes(r.id))
                        : [row];
                      const parent = 'parent' in row ? (row as ViewTaskDto).parent : null;
                      return (
                        <li
                          {...order.props(
                            row.id,
                            index,
                            busy || row.parentId
                              ? undefined
                              : {
                                  start() {
                                    const tasks = moveGroup;
                                    drag.current = {
                                      accepts: (dest) => canMoveToList(tasks, dest),
                                      move: (dest) => moveTasks(tasks, dest),
                                    };
                                    return tasks.length === 1;
                                  },
                                  end() {
                                    drag.current = null;
                                  },
                                },
                          )}
                          {...rowEvents(row, visibleRows)}
                          data-marked={marked.includes(row.id) || undefined}
                          className="group data-[marked]:bg-primary/15 flex items-center gap-3 border-b px-2 has-[button[aria-current]]:bg-primary/10"
                          key={row.id}
                        >
                          <Checkbox
                            className="size-6 border-muted-foreground"
                            id={'complete-' + row.id}
                            checked={false}
                            aria-label={t('shell.complete', { title: row.title })}
                            aria-disabled={busy}
                            onCheckedChange={() => {
                              requestCompletion(row);
                            }}
                          />
                          <Button
                            variant="ghost"
                            className="h-auto min-w-0 flex-1 justify-between px-1 py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                            id={'task-' + row.id}
                            aria-description={
                              marked.includes(row.id) ? t('order.marked') : undefined
                            }
                            aria-current={selected === row.id ? true : undefined}
                            onKeyDown={(event) => {
                              const delta =
                                event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
                              if (!delta || event.altKey) return;
                              event.preventDefault();
                              const next =
                                visibleRows[
                                  visibleRows.findIndex((task) => task.id === row.id) + delta
                                ];
                              if (next) document.getElementById('task-' + next.id)?.focus();
                            }}
                            data-task-title
                            onClick={() => select(row.id)}
                          >
                            <span>
                              {row.title}
                              {view && (
                                <small className="block text-muted-foreground">
                                  <span
                                    className="mr-1 inline-block size-2 rounded-full border"
                                    style={{ backgroundColor: source?.color ?? undefined }}
                                  />
                                  {source?.name}
                                  {parent && (
                                    <span className="block">
                                      {t('views.parent', { title: parent.title })}
                                    </span>
                                  )}
                                </small>
                              )}
                            </span>
                            {row.dueDate && (
                              <small className="shrink-0 text-muted-foreground">
                                <time
                                  dateTime={
                                    row.dueAt ??
                                    (row.dueTime ? row.dueDate + 'T' + row.dueTime : row.dueDate)
                                  }
                                >
                                  {dueLabel(row, profile, t)}
                                </time>
                              </small>
                            )}
                          </Button>
                          {menuButton(row)}
                          {!row.parentId && (
                            <OrderMenu
                              name={row.title}
                              index={index}
                              count={tasks.length}
                              enabled={manual && !busy}
                              move={order.move}
                            >
                              <NativeSelect
                                aria-label={t('order.destination', { name: row.title })}
                                disabled={busy}
                                value=""
                                onChange={(event) => {
                                  const dest = lists.find((l) => l.id === event.target.value);
                                  if (dest) {
                                    const menu = event.currentTarget.closest('details')!;
                                    menu.open = false;
                                    menu.querySelector('summary')?.focus();
                                    focusAfterRowMove(row.id);
                                    moveTasks(moveGroup, dest);
                                  }
                                }}
                              >
                                <option value="">{t('org.move')}</option>
                                {lists
                                  .filter((l) => canMoveToList(moveGroup, l))
                                  .map((l) => (
                                    <option key={l.id} value={l.id}>
                                      {l.name}
                                    </option>
                                  ))}
                              </NativeSelect>
                            </OrderMenu>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {view && !tasks.length && <p>{t('views.nothing')}</p>}
                </section>
              );
            })}
          </>
        ) : loadFailed ? (
          <Button
            variant="outline"
            onClick={() => {
              setLoadFailed(false);
              notify(undefined);
              retry(attempt + 1);
            }}
          >
            {t('shell.retry')}
          </Button>
        ) : null}
      </main>
    );
  }
  return (
    <>
      {renderList()}
      {menu && (
        <TaskActions
          state={menu}
          completedView={completedView}
          close={() => setMenu(undefined)}
          lists={lists}
          tags={tags}
          profile={profile}
          run={run}
          changed={() => {
            if (menu.bulk || search || completedView) {
              moveFocus.current = listFocusTarget;
              if (
                menu.anchor.trigger === document.activeElement ||
                document.activeElement === document.body
              )
                listFocusTarget()?.focus();
            } else focusAfterRowMove(menu.rows[0]!.id);
            setMarked([]);
            if (completedView) refreshHistory((n) => n + 1);
            if (search || completedView) select(undefined);
            if (!search && !completedView && !view) invalidate();
          }}
          notify={notify}
          complete={requestCompletion}
          addChild={(task) => {
            linkedId.current = task.id;
            setLinkedTask(task);
            select(task.id);
            focusChild.current = task.id;
          }}
        />
      )}
      <Dialog
        open={!!prompt}
        onOpenChange={(open) => {
          if (!open) setPrompt(undefined);
        }}
      >
        {prompt && (
          <DialogContent
            aria-describedby={undefined}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              closeFocus.current?.focus();
            }}
          >
            <DialogTitle>{t('actions.prompt')}</DialogTitle>
            <div className="mt-4 flex gap-2">
              <Button variant="outline" onClick={() => setPrompt(undefined)}>
                {t('actions.cancel')}
              </Button>
              {([false, true] as const).map((answer) => (
                <Button
                  key={String(answer)}
                  variant={answer ? 'default' : 'outline'}
                  onClick={() => {
                    setPrompt(undefined);
                    complete(prompt, answer);
                  }}
                >
                  {t(answer ? 'actions.yes' : 'actions.no')}
                </Button>
              ))}
            </div>
          </DialogContent>
        )}
      </Dialog>
      <Notices notice={notice} host={noticeHost} dismiss={notify} busy={busy} />
      {active && (
        <Detail
          focusChildRef={focusChild}
          onExpired={onExpired}
          profile={profile}
          folders={folders}
          lists={lists}
          tags={tags}
          move={(listId) =>
            void run(
              async () => {
                const moved = await api.patch(active.id, { version: active.version, listId });
                if (!search && !view && moved.listId !== list.id) {
                  const index = visibleRows.findIndex((row) => row.id === active.id);
                  const next = visibleRows[index + 1];
                  moveFocus.current = () =>
                    document.getElementById(next ? 'task-' + next.id : 'list-heading');
                }
                replace(moved);
                notify({ text: t('shell.saved'), duration: 3000 });
              },
              active.id,
              'organization',
            )
          }
          skip={() => skip(active)}
          snoozedFirings={snoozedFirings}
          snooze={(id, preset, original) => snooze(active, id, preset, original)}
          mobile={mobile}
          noticeHostRef={setNoticeHost}
          parentTitle={
            containers.find((row) => row.id === active.parentId)?.title ??
            (active as Partial<ViewTaskDto>).parent?.title
          }
          openPart={(id) => {
            if (
              containers.some(
                (row) => row.id === id || row.subtasks.some((child) => child.id === id),
              )
            )
              select(id);
            else
              void run(async () => {
                const parent = await api.get(id);
                linkedId.current = parent.id;
                setLinkedTask(parent);
                select(parent.id);
              });
          }}
          changeParts={(preview, write, message, undo) => {
            void run(
              async () => {
                replace(preview);
                try {
                  await write();
                } catch (error) {
                  if (
                    preview.subtasks.filter((child) =>
                      active.subtasks.some(
                        (old) => old.id === child.id && old.sortKey !== child.sortKey,
                      ),
                    ).length > 1
                  )
                    invalidate();
                  replace(active);
                  throw error;
                }
                let fresh: TaskDto;
                try {
                  fresh = await api.get(active.id);
                } catch (error) {
                  invalidate();
                  throw error;
                }
                replace(fresh);
                notify({
                  text: message,
                  duration: undo ? 10000 : 3000,
                  ...(undo && {
                    undo: () =>
                      void run(
                        async () => {
                          await undo();
                          replace(await api.get(fresh.id));
                          notify(undefined);
                        },
                        fresh.id,
                        'task',
                      ),
                  }),
                });
              },
              active.id,
              'task',
            );
          }}
          task={active}
          busy={busy}
          close={() => select(undefined)}
          remove={() => remove(active)}
          save={(body) =>
            void run(
              async () => {
                replace(await api.patch(active.id, body));
                notify({ text: t('shell.saved'), duration: 3000 });
              },
              active.id,
              body.tagIds ? 'organization' : 'task',
            )
          }
        />
      )}
    </>
  );
}
