import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Plus } from 'lucide-react';
import type { ListDto, TaskDto } from '@brinketask/core';
import * as api from './api/tasks';
import { Detail } from './Detail';

type Notice = { text: string; undo?: () => void; duration?: number };
export function TaskList({ list, onExpired }: { list: ListDto; onExpired: () => void }) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<TaskDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [attempt, retry] = useState(0);
  const [selected, select] = useState<string>();
  const [completing, setCompleting] = useState<string>();
  const visibleRows = rows.filter((row) => row.id !== completing);
  const [title, setTitle] = useState('');
  const pendingCreate = useRef<{ id: string; title: string; listId: string } | null>(null);
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState<Notice>();
  const active = rows.find((row) => row.id === selected);
  function report(e: unknown) {
    const kind = e instanceof api.ApiError ? e.kind : 'failed';
    if (kind === 'unauthenticated') onExpired();
    else notify({ text: t(`errors.${kind}`) });
  }
  useEffect(() => {
    let live = true;
    api
      .tasks(list.id)
      .then(({ tasks }) => {
        if (live) {
          setRows(tasks);
          setLoaded(true);
          notify(undefined);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof api.ApiError && e.kind === 'unauthenticated') onExpired();
        else notify({ text: t('errors.failed') });
      });
    return () => {
      live = false;
    };
  }, [list.id, onExpired, t, attempt]);
  useEffect(() => {
    if (!notice?.duration) return;
    const timer = setTimeout(() => notify(undefined), notice.duration);
    return () => clearTimeout(timer);
  }, [notice]);
  function replace(task: TaskDto) {
    setRows((prev) => {
      const next = prev.filter((r) => r.id !== task.id);
      if (task.listId === list.id && task.status === 'open') next.push(task);
      return next.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
    });
  }
  async function run(action: () => Promise<void>, id?: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await action();
    } catch (e) {
      if (e instanceof api.ApiError && e.kind === 'version_conflict' && id) {
        try {
          replace(await api.get(id));
        } catch (refreshError) {
          e = refreshError;
        }
      }
      if (e instanceof api.ApiError && e.kind === 'not_found' && id) {
        setRows((prev) => prev.filter((r) => r.id !== id));
        select((current) => (current === id ? undefined : current));
      }
      report(e);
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
      replace(await api.create(pendingCreate.current));
      pendingCreate.current = null;
      setTitle('');
      notify(undefined);
    });
  }
  function complete(task: TaskDto) {
    void run(async () => {
      setCompleting(task.id);
      try {
        const result = await api.complete(task.id, task.version);
        replace(result.task);
        if (result.task.status !== 'open' || result.task.listId !== list.id)
          select((current) => (current === task.id ? undefined : current));
        notify({
          text: t('shell.completed'),
          duration: 6000,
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
      } finally {
        setCompleting(undefined);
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
      <main className="task-list">
        <h1>{list.name}</h1>
        <form
          className="quick"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Plus aria-hidden="true" />
          <input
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
                <li className={selected === row.id ? 'selected' : ''} key={row.id}>
                  <input
                    type="checkbox"
                    checked={false}
                    aria-label={t('shell.complete', { title: row.title })}
                    disabled={busy}
                    onChange={() => complete(row)}
                  />
                  <button id={'task-' + row.id} aria-current={selected === row.id ? true : undefined} onClick={() => select(row.id)}>
                    {row.title}
                    {row.dueDate && <small>{row.dueDate}</small>}
                  </button>
                </li>
              ))}
            </ul>
            {!visibleRows.length && <p>{t('shell.empty')}</p>}
          </>
        ) : notice ? (
          <button onClick={() => retry(attempt + 1)}>{t('shell.retry')}</button>
        ) : (
          <p>{t('session.loading')}</p>
        )}
      </main>
      {active && (
        <Detail
          task={active}
          busy={busy}
          close={() => {
            select(undefined);
            document.getElementById('task-' + active.id)?.focus();
          }}
          remove={() => remove(active)}
          save={(body) =>
            void run(async () => {
              replace(await api.patch(active.id, body));
              notify({ text: t('shell.saved'), duration: 3000 });
            }, active.id)
          }
        />
      )}
      {notice && (
        <div className="notice" role="status">
          {notice.text}
          {notice.undo && (
            <button disabled={busy} onClick={notice.undo}>
              {t('shell.undo')}
            </button>
          )}
        </div>
      )}
    </>
  );
}
