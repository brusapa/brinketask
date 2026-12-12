import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Inbox, List, Layers, Menu } from 'lucide-react';
import { uuidSchema, type TaskDto, type ListDto, type Me } from '@brinketask/core';
import * as api from './api/tasks';
import { currentTheme, setTheme, type Theme } from './theme';
import { TaskList } from './TaskList';

import { Settings } from './Settings';
import * as push from './push';

export function Workspace({
  account,
  onExpired,
  profile,
}: {
  profile: Me;
  account: ReactNode;
  onExpired: () => void;
}) {
  const { t } = useTranslation();
  const [lists, setLists] = useState<ListDto[]>([]);
  const [active, setActive] = useState<ListDto>();
  const [error, setError] = useState(false);
  const [pushError, setPushError] = useState(false);
  const [menu, setMenu] = useState(false);
  const [settings, setSettings] = useState(location.pathname === '/settings');
  const [missing, setMissing] = useState(false);
  const [linked, setLinked] = useState<TaskDto>();
  const [deviceRevision, setDeviceRevision] = useState(0);
  const [registration, setRegistration] = useState<Promise<ServiceWorkerRegistration>>();
  useEffect(() => {
    if (!push.supported()) return;
    let live = true;
    const ready = push.register();

    async function sync(force: boolean) {
      const saved = push.device(profile.id);
      if (!live || !saved) return;
      const reg = await ready;
      const cfg = await push.config();
      if (!cfg.publicKey || !live) return;
      const { subscriptions } = await push.devices();
      if (!live) return;
      const row = subscriptions.find((row) => row.id === saved.id);
      if (!row) await push.discardDevice(profile.id, reg);
      else if (Notification.permission === 'granted') {
        await push.subscribe(profile.id, cfg.publicKey, saved.label, reg, force ? undefined : row);
      }
      if (live && saved.id !== push.device(profile.id)?.id) setDeviceRevision((n) => n + 1);
    }
    function refresh(force = false) {
      void push
        .withDeviceLock(() => sync(force))
        .then(() => {
          if (live) setPushError(false);
        })
        .catch((e) => {
          if (live) {
            if (e instanceof api.ApiError && e.status === 401) onExpired();
            else setPushError(true);
          }
        });
    }
    void ready
      .then(() => {
        if (live) {
          setRegistration(ready);
          refresh();
        }
      })
      .catch(() => {
        if (live) setPushError(true);
      });
    const changed = (event: MessageEvent) => {
      if (event.data === 'pushsubscriptionchange') refresh(true);
    };
    navigator.serviceWorker.addEventListener('message', changed);
    return () => {
      live = false;
      navigator.serviceWorker.removeEventListener('message', changed);
    };
  }, [profile.id, onExpired]);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    api
      .lists()
      .then(async ({ lists }) => {
        const match = /^\/tasks\/([^/]+)\/?$/.exec(location.pathname);
        let task: TaskDto | undefined;
        if (match) {
          const id = uuidSchema.safeParse(match[1]);
          if (id.success)
            try {
              task = await api.get(id.data);
            } catch (e) {
              if (!(e instanceof api.ApiError && e.status === 404)) throw e;
            }
        }
        if (live) {
          setLists(lists);
          setActive(lists.find((list) => list.id === task?.listId) ?? lists[0]);
          setLinked(task);
          setMissing(!!match && !task);
          setError(false);
        }
      })
      .catch((e) => {
        if (!live) return;
        if (e instanceof api.ApiError && e.kind === 'unauthenticated') onExpired();
        else setError(true);
      });
    return () => {
      live = false;
    };
  }, [onExpired, attempt]);
  return (
    <div className="workspace">
      <header className="mobile-bar">
        <Button
          variant="ghost"
          aria-label={t('shell.lists')}
          aria-controls="workspace-sidebar"
          size="icon"
          aria-expanded={menu}
          onClick={() => setMenu(!menu)}
        >
          <Menu />
        </Button>
        {t('app.name')}
      </header>
      <aside
        id="workspace-sidebar"
        aria-label={t('shell.sidebar')}
        className={'sidebar ' + (menu ? 'expanded' : '')}
      >
        <p className="brand">
          <Layers aria-hidden="true" />
          {t('app.name')}
        </p>
        <h2 id="lists-heading">{t('shell.lists')}</h2>
        <nav aria-labelledby="lists-heading">
          {lists.map((list) => (
            <Button
              variant="ghost"
              className="w-full justify-start aria-[current=page]:bg-primary/10"
              key={list.id}
              aria-current={!settings && !missing && active?.id === list.id ? 'page' : undefined}
              onClick={() => {
                history.replaceState(null, '', '/');
                setSettings(false);
                setMissing(false);
                setLinked(undefined);
                setActive(list);
                setMenu(false);
              }}
            >
              {list.kind === 'inbox' ? <Inbox /> : <List />}
              {list.name}
            </Button>
          ))}
        </nav>
        <footer>
          <Button
            variant="ghost"
            className="aria-[current=page]:bg-primary/10"
            aria-current={settings ? 'page' : undefined}
            onClick={() => {
              history.replaceState(null, '', '/settings');
              setSettings(true);
              setMenu(false);
            }}
          >
            {t('push.settings')}
          </Button>
          <label>
            {t('shell.theme')}
            <NativeSelect
              defaultValue={currentTheme()}
              onChange={(e) => setTheme(e.target.value as Theme)}
            >
              {(['system', 'light', 'dark'] as const).map((v) => (
                <option key={v} value={v}>
                  {t(`shell.${v}`)}
                </option>
              ))}
            </NativeSelect>
          </label>
          {pushError && <p role="alert">{t('push.syncFailed')}</p>}
          {account}
        </footer>
      </aside>
      {settings ? (
        <Settings
          deviceRevision={deviceRevision}
          user={profile.id}
          registration={registration}
          onExpired={onExpired}
        />
      ) : missing ? (
        <main className="task-list">
          <div role="status">
            <h1>{t('push.missing')}</h1>
          </div>
        </main>
      ) : error ? (
        <main>
          <h1>{t('app.name')}</h1>
          <span role="alert">{t('errors.failed')}</span>{' '}
          <Button variant="ghost" onClick={() => retry(attempt + 1)}>
            {t('shell.retry')}
          </Button>
        </main>
      ) : active ? (
        <TaskList
          key={active.id}
          linked={linked}
          list={active}
          profile={profile}
          onExpired={onExpired}
        />
      ) : (
        <main>
          <h1>{t('app.name')}</h1>
          <p role="status">{t('session.loading')}</p>
        </main>
      )}
    </div>
  );
}
