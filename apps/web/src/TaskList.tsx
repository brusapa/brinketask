import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import type { FolderDto, TagDto, ListDto, Me, SnoozePreset, TaskDto } from '@brinketask/core';
import * as api from './api/tasks';
import { Dialog, DialogTitle, DialogContent } from '@/components/ui/dialog';
import type { SnoozedFirings } from './Snooze';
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
  list: ListDto;
  folders: FolderDto[];
  lists: ListDto[];
  tags: TagDto[];
  revision: number;
  reloadOrganization: () => Promise<void>;
  linked?: TaskDto | undefined;
  onExpired: () => void;
}) {
  const { t } = useTranslation();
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
  const lock = useRef(false);
  const [writing, setBusy] = useState(false);
  const busy = writing || refreshing;
  const [notice, notify] = useState<Notice>();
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
      const row = document.getElementById('task-' + previousTask.current);
      (row ?? document.getElementById('quick-add'))?.focus();
    }
    previousTask.current = active?.id;
  }, [active]);
  function report(e: unknown) {
    const kind = e instanceof api.ApiError ? e.kind : 'failed';
    if (kind === 'unauthenticated') onExpired();
    else notify({ text: t(`errors.${kind}`), error: true, duration: 10000 });
  }
  useEffect(() => {
    let live = true;
    api
      .tasks(list.id)
      .then(async ({ tasks }) => {
        if (live && revision > 0 && linked && !tasks.some((row) => row.id === linked.id)) {
          try {
            const fresh = await api.get(linked.id);
            if (live) setLinkedTask(fresh.listId === list.id ? fresh : undefined);
          } catch (e) {
            if (!(e instanceof api.ApiError && e.kind === 'not_found')) throw e;
            if (live) setLinkedTask(undefined);
          }
        }
        if (live) {
          setRows(tasks);
          setLoadedRevision(revision);
          setLoadFailed(false);
          notify(undefined);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof api.ApiError && e.kind === 'unauthenticated') onExpired();
        else {
          setLoadFailed(true);
          notify({ text: t('errors.failed'), error: true, duration: 10000 });
        }
      });
    return () => {
      live = false;
    };
  }, [list.id, onExpired, t, attempt, linked, revision]);
  function replace(task: TaskDto) {
    const visible = task.listId === list.id && task.status === 'open';
    if (!visible) select((current) => (current === task.id ? undefined : current));
    setRows((prev) => {
      const next = prev.filter((r) => r.id !== task.id);
      if (visible) next.push(task);
      return next.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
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
    } catch (e) {
      let error = e;
      if (
        e instanceof api.ApiError &&
        (e.kind === 'version_conflict' || (refreshMissing && e.kind === 'not_found')) &&
        id
      ) {
        try {
          replace(await api.get(id));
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
  function showCompletion(
    task: TaskDto,
    result: Awaited<ReturnType<typeof api.complete>>,
    message: 'actions.skipped' | 'shell.completed',
  ) {
    replace(result.task);
    notify({
      text: t(message),
      duration: 10000,
      undo: () =>
        void run(async () => {
          notify(undefined);
          replace(task);
          try {
            replace((await api.undo(task.id, result.completion.id)).task);
          } catch (e) {
            replace(result.task);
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
  function complete(task: TaskDto, completeSubtasks?: boolean) {
    void run(async () => {
      const index = visibleRows.findIndex((row) => row.id === task.id);
      const neighbor = visibleRows[index + 1] ?? visibleRows[index - 1];
      const target = document.getElementById(neighbor ? 'complete-' + neighbor.id : 'quick-add');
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
  return (
    <>
      <main ref={main} className="task-list">
        <h1 id="list-heading" tabIndex={-1}>
          {list.name}
        </h1>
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
        {loaded ? (
          <>
            <h2>{t('shell.count', { count: visibleRows.length })}</h2>
            <ul>
              {visibleRows.map((row) => (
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
                      if (busy) return;
                      if (!row.rrule && row.subtasks.some((child) => child.status === 'open')) {
                        closeFocus.current = document.getElementById('complete-' + row.id);
                        setPrompt(row);
                      } else complete(row);
                    }}
                  />
                  <Button
                    variant="ghost"
                    className="h-auto min-w-0 flex-1 justify-between px-1 py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                    id={'task-' + row.id}
                    aria-current={selected === row.id ? true : undefined}
                    onClick={() => select(row.id)}
                  >
                    {row.title}
                    {row.dueDate && (
                      <small className="shrink-0 text-muted-foreground">
                        <time dateTime={row.dueDate}>
                          {Temporal.PlainDate.from(row.dueDate).toLocaleString(profile.locale, {
                            dateStyle: 'medium',
                          })}
                        </time>
                      </small>
                    )}
                  </Button>
                </li>
              ))}
            </ul>
            {!visibleRows.length && <p>{t('shell.empty')}</p>}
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
        ) : (
          <p>{t('session.loading')}</p>
        )}
      </main>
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
                if (moved.listId !== list.id) {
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
