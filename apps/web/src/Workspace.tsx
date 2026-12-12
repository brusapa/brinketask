import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Inbox, List, Layers, Menu } from 'lucide-react';
import type { ListDto, Me } from '@brinketask/core';
import * as api from './api/tasks';
import { currentTheme, setTheme, type Theme } from './theme';
import { TaskList } from './TaskList';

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
  const [menu, setMenu] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    api
      .lists()
      .then(({ lists }) => {
        if (live) {
          setLists(lists);
          setActive(lists[0]);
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
              aria-current={active?.id === list.id ? 'page' : undefined}
              onClick={() => {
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
          {account}
        </footer>
      </aside>
      {error ? (
        <main>
          <h1>{t('app.name')}</h1>
          <span role="alert">{t('errors.failed')}</span>{' '}
          <Button variant="ghost" onClick={() => retry(attempt + 1)}>
            {t('shell.retry')}
          </Button>
        </main>
      ) : active ? (
        <TaskList key={active.id} list={active} profile={profile} onExpired={onExpired} />
      ) : (
        <main>
          <h1>{t('app.name')}</h1>
          <p role="status">{t('session.loading')}</p>
        </main>
      )}
    </div>
  );
}
