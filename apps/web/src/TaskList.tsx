import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ClockAlert, Plus } from 'lucide-react';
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
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import * as api from './api/tasks';
import { sections, type OpenView } from './api/views';
import { dueLabel } from './view-format';
import type { SnoozedFirings } from './Snooze';
import { Search } from './Search';
import { Detail } from './Detail';
import { Notices, type Notice } from './Notices';

const mobileQuery = '(max-width: 760px)';
function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(mobileQuery);
  media.addEventListener('change', update);
  return () => media.removeEventListener('change', update);
}
const isMobile = () => window.matchMedia(mobileQuery).matches;

export function TaskList({
  list,
  search = false,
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
  search?: boolean;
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
    const saved = localStorage.getItem(sortKey);
    return saved === 'date' || saved === 'priority' ? saved : view ? 'date' : 'manual';
  });
  const [groups, setGroups] = useState<Awaited<ReturnType<typeof sections>>>([]);
  const [rows, setRows] = useState<TaskDto[]>([]);
  const [loadedRevision, setLoadedRevision] = useState<number>();
  const loaded = loadedRevision === revision;
  const refreshing = loadedRevision !== undefined && !loaded;
  const [linkedTask, setLinkedTask] = useState(linked);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [selected, select] = useState<string | undefined>(linked?.id);
  const [completing, setCompleting] = useState<string>();
  const visibleRows = rows.filter((row) => row.id !== completing);
  const [title, setTitle] = useState('');
  const pendingCreate = useRef<{ id: string; title: string; listId: string } | null>(null);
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
  const active =
    rows.find((row) => row.id === selected) ??
    (selected === linkedTask?.id ? linkedTask : undefined);
  const mobile = useSyncExternalStore(subscribeToWidth, isMobile);
  const modal = mobile && !!active;
  const [noticeHost, setNoticeHost] = useState<HTMLDivElement | null>(null);
  const main = useRef<HTMLElement>(null);
  const moveFocus = useRef<string>(undefined);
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
    if (!active && moveFocus.current) {
      document.getElementById(moveFocus.current)?.focus();
      moveFocus.current = undefined;
    } else if (!active && previousTask.current && document.activeElement === document.body) {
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
    previousTask.current = active?.id;
  }, [active, search]);
  function report(e: unknown) {
    const kind = e instanceof api.ApiError ? e.kind : 'failed';
    if (kind === 'unauthenticated') onExpired();
    else notify({ text: t(`errors.${kind}`), error: true, duration: 10000 });
  }
  useEffect(() => {
    let live = true;
    if (search) return;
    const request = view
      ? sections(view, sort).then((groups) => {
          if (live) setGroups(groups);
          return { tasks: groups.flatMap((group) => group.tasks) };
        })
      : api.tasks(list.id, sort);
    request
      .then(async ({ tasks }) => {
        let linkedId = linked?.id;
        if (live && revision > 0 && linked && !tasks.some((row) => row.id === linked.id)) {
          try {
            const fresh = await api.get(linked.id);
            const match = fresh.listId === list.id ? fresh : undefined;
            linkedId = match?.id;
            if (live) setLinkedTask(match);
          } catch (e) {
            if (!(e instanceof api.ApiError && e.kind === 'not_found')) throw e;
            linkedId = undefined;
            if (live) setLinkedTask(undefined);
          }
        }
        if (live) {
          setRows(tasks);
          select((id) => (id === linkedId || tasks.some((row) => row.id === id) ? id : undefined));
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
  }, [search, list.id, onExpired, t, attempt, linked, revision, view, sort, reloadOrganization]);
  function replace(task: TaskDto) {
    if (search) {
      setLinkedTask((current) => (current?.id === task.id ? task : current));
      return;
    }
    const visible = (view || task.listId === list.id) && task.status === 'open';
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
      if (search || view || !mounted.current) invalidate();
    } catch (e) {
      let error = e;
      if (
        e instanceof api.ApiError &&
        (e.kind === 'version_conflict' || (refreshMissing && e.kind === 'not_found')) &&
        id
      ) {
        try {
          replace(await api.get(id));
          if (search || view || !mounted.current) invalidate();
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
        setRows((prev) => prev.filter((r) => r.id !== id));
        select((current) => (current === id ? undefined : current));
      }
      report(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  function add() {
    const trimmed = title.trim();
    if (!trimmed) return;
    void run(async () => {
      if (pendingCreate.current?.title !== trimmed)
        pendingCreate.current = { title: trimmed, id: api.newTaskId(), listId: list.id };
      try {
        replace(await api.create(pendingCreate.current));
      } catch (e) {
        if (e instanceof api.ApiError && e.status >= 400 && e.status < 500 && e.status !== 408)
          pendingCreate.current = null;
        throw e;
      }
      pendingCreate.current = null;
      setTitle('');
      notify(undefined);
    });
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
          ? t('views.next', { date: dueLabel(result.task, profile) })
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
      setRows((prev) => prev.filter((r) => r.id !== task.id));
      select((current) => (current === task.id ? undefined : current));
      notify({
        text: t('shell.deleted'),
        duration: 60000,
        undo: () =>
          void run(async () => {
            notify(undefined);
            replace(await api.restore(task.id, deleted.version));
          }, task.id),
      });
    }, task.id);
  }
  function renderList() {
    if (search)
      return (
        <Search
          profile={profile}
          revision={revision}
          busy={busy}
          expired={onExpired}
          open={(task) => {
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
        <label className="my-3 flex items-center gap-2">
          {t('views.sort')}
          <NativeSelect
            value={sort}
            onChange={(event) => {
              const value = event.target.value as TaskSortMode;
              localStorage.setItem(sortKey, value);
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
        {!view && (
          <form
            className="relative mt-5 mb-8"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Plus
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-primary"
              aria-hidden="true"
            />
            <Input
              className="h-10 pl-10"
              id="quick-add"
              aria-label={t('shell.add')}
              placeholder={t('shell.add')}
              value={title}
              readOnly={!loaded || busy}
              aria-busy={busy}
              maxLength={500}
              onChange={(e) => setTitle(e.target.value)}
            />
          </form>
        )}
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
              const tasks = group.tasks.filter((row) => row.id !== completing);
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
                        ? Temporal.PlainDate.from(group.heading).toLocaleString(profile.locale, {
                            dateStyle: 'full',
                          })
                        : t('shell.count', { count: tasks.length })}
                  </h2>
                  <ul aria-busy={refreshing}>
                    {tasks.map((row) => {
                      const source = lists.find((list) => list.id === row.listId);
                      const parent = 'parent' in row ? (row as ViewTaskDto).parent : null;
                      return (
                        <li
                          className="flex items-center gap-3 border-b px-2 has-[button[aria-current]]:bg-primary/10"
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
                            aria-current={selected === row.id ? true : undefined}
                            onKeyDown={(event) => {
                              const delta =
                                event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
                              if (!delta) return;
                              event.preventDefault();
                              const next =
                                visibleRows[
                                  visibleRows.findIndex((task) => task.id === row.id) + delta
                                ];
                              if (next) document.getElementById('task-' + next.id)?.focus();
                            }}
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
                                  {dueLabel(row, profile)}
                                </time>
                              </small>
                            )}
                          </Button>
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
                  moveFocus.current = next ? 'task-' + next.id : 'list-heading';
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
