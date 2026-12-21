import { TaskDrag, type SidebarDrag } from './task-order';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Layers, Menu, SearchIcon, SettingsIcon, X } from 'lucide-react';
import {
  meResponseSchema,
  type MeInput,
  uuidSchema,
  type TaskDto,
  type ListDto,
  type Me,
} from '@brinketask/core';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Preferences, ZoneNotice } from './Preferences';
import * as api from './api/tasks';
import { setTheme } from './theme';
import { OrganizationNav } from './OrganizationNav';
import { loadOrganization, type Organization } from './api/org';
import type { SmartView } from './api/views';
import { CompletedQuickAdd } from './QuickAdd';
import { TaskList } from './TaskList';
import { Settings } from './Settings';
import * as push from './push';

type WorkspaceProps = { profile: Me; account: ReactNode; onExpired: () => void };
function searchOwnsInteraction(target: EventTarget | null) {
  if (!(target instanceof Element)) return false;
  const dialog = target.closest('[data-search-dialog]');
  if (!dialog) return false;
  return !!(
    target.closest('.detail,[role=menu],[data-selection-bar],[data-marked]') ||
    (target.closest('li') && dialog.querySelector('[data-selection-bar]'))
  );
}

export function Workspace(props: WorkspaceProps) {
  const drag = useRef<SidebarDrag | null>(null);
  return (
    <TaskDrag.Provider value={drag}>
      <WorkspaceBody {...props} />
    </TaskDrag.Provider>
  );
}
function WorkspaceBody({ account, onExpired, profile: initialProfile }: WorkspaceProps) {
  const { t } = useTranslation();
  const [org, setOrg] = useState<Organization>();
  const reloadOrganization = useCallback(async () => setOrg(await loadOrganization()), []);
  const [taskRevision, setTaskRevision] = useState(0);
  const [countRevision, refreshCounts] = useState(0);
  const [counts, setCounts] = useState<Awaited<ReturnType<typeof api.counts>>>();
  useEffect(() => {
    if (!org) return;
    const controller = new AbortController();
    api
      .counts(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setCounts(result);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setCounts(undefined);
        if (error instanceof api.ApiError && error.status === 401) onExpired();
      });
    return () => controller.abort();
  }, [org, countRevision, taskRevision, onExpired]);
  const [profile, setProfile] = useState(initialProfile);
  const [saving, setSaving] = useState(false);
  const [preferenceError, setPreferenceError] = useState('');
  useEffect(() => {
    setTheme(profile.theme === 'dark' || profile.theme === 'light' ? profile.theme : 'system');
  }, [profile.theme]);
  async function save(patch: {
    [K in Exclude<keyof MeInput, 'version'>]?: NonNullable<MeInput[K]>;
  }) {
    if (saving) return;
    setSaving(true);
    setPreferenceError('');
    setProfile({ ...profile, ...patch });
    try {
      const updated = await api.request('/me', meResponseSchema, 'PATCH', {
        ...patch,
        version: profile.version,
      });
      setProfile(updated);
      if (updated.timeZone !== profile.timeZone) setTaskRevision((n) => n + 1);
    } catch (e) {
      setProfile(profile);
      if (e instanceof api.ApiError && e.status === 401) onExpired();
      else if (e instanceof api.ApiError && e.status === 409) {
        setPreferenceError(t('prefs.conflict'));
        try {
          const latest = await api.request('/me', meResponseSchema);
          setProfile(latest);
          if (latest.timeZone !== profile.timeZone) setTaskRevision((n) => n + 1);
        } catch (error) {
          if (error instanceof api.ApiError && error.status === 401) onExpired();
        }
      } else
        setPreferenceError(
          t(e instanceof api.ApiError && e.status === 400 ? 'prefs.invalid' : 'errors.failed'),
        );
    } finally {
      setSaving(false);
    }
  }
  const name = profile.displayName ?? profile.email ?? t('session.unnamed');
  const preferences = { profile, busy: saving, save };
  const [selection, setActive] = useState<ListDto>();
  const [chosenView, setView] = useState<SmartView>();
  const tag = org?.tags.find((row) => 'tag/' + row.id === chosenView);
  const view = chosenView?.startsWith('tag/') && !tag ? undefined : chosenView;
  function navigate() {
    setPreferenceError('');
    history.replaceState(null, '', '/');
    setSettings(false);
    setMissing(false);
    setLinked(undefined);
    setMenu(false);
  }
  useEffect(() => {
    const refresh = () => setTaskRevision((n) => n + 1);
    const visible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const message = (event: MessageEvent) => {
      if (event.data === 'notification-action') refresh();
    };
    document.addEventListener('visibilitychange', visible);
    navigator.serviceWorker?.addEventListener('message', message);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      navigator.serviceWorker?.removeEventListener('message', message);
    };
  }, []);
  const active =
    org?.lists.find((list) => list.id === selection?.id) ??
    org?.lists.find((list) => list.kind === 'inbox');
  const [error, setError] = useState(false);
  const [pushError, setPushError] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState(false);

  const [initialQuery, setInitialQuery] = useState('');
  const [search, setSearch] = useState(false);
  const searchOrigin = useRef<HTMLElement | null>(null);
  const openSearch = useCallback(
    (query = '') => {
      const input = document.getElementById('search-query');
      if (input) input.focus();
      else {
        searchOrigin.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setInitialQuery(query);
        setSearch(true);
      }
    },
    [setSearch],
  );
  useEffect(() => {
    if (!active) return;
    function shortcut(event: KeyboardEvent) {
      if (
        !['/', 'n', 'q'].includes(event.key.toLowerCase()) ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (!search && document.querySelector('[role="dialog"][data-state="open"]'))
      )
        return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest('input,textarea,select,[contenteditable]:not([contenteditable=false])'))
      )
        return;
      if (event.key !== '/') {
        if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
        const input = document.getElementById('quick-add');
        if (input) {
          event.preventDefault();
          input.focus();
        }
        return;
      }
      event.preventDefault();
      openSearch();
    }
    document.addEventListener('keydown', shortcut);
    return () => document.removeEventListener('keydown', shortcut);
  }, [active, openSearch, search]);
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
    loadOrganization()
      .then(async (organization) => {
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
          setOrg(organization);
          const { lists } = organization;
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
  const zoneNotice = <ZoneNotice {...preferences} />;
  const errorNotice = preferenceError && (
    <div role="alert" className="p-3 text-destructive">
      {preferenceError}
      <Button variant="ghost" onClick={() => setPreferenceError('')}>
        {t('shell.dismiss')}
      </Button>
    </div>
  );
  return (
    <div
      className="workspace"
      onKeyDown={(event) => {
        if (
          menu &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !document.querySelector('[role="dialog"]')
        ) {
          setMenu(false);
          menuButton.current?.focus();
        }
      }}
    >
      <header className="mobile-bar">
        <Button
          variant="ghost"
          aria-label={t('shell.lists')}
          ref={menuButton}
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
        {active && (
          <div className="relative mb-3">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-2.5"
            />
            <Input
              value=""
              type="text"
              aria-label={t('search.heading')}
              aria-haspopup="dialog"
              aria-keyshortcuts="/"
              placeholder={t('search.heading')}
              className="bg-background pl-9 pr-8"
              onClick={() => openSearch()}
              onChange={(event) => openSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === '/') {
                  event.preventDefault();
                  openSearch();
                }
              }}
            />
            <kbd
              aria-hidden="true"
              className="pointer-events-none absolute top-2 right-3 text-muted-foreground"
            >
              /
            </kbd>
          </div>
        )}
        {org && (
          <OrganizationNav
            counts={counts}
            reload={reloadOrganization}
            tasksChanged={() => setTaskRevision((revision) => revision + 1)}
            org={org}
            changed={setOrg}
            expired={onExpired}
            active={!settings && !missing ? (view ?? active?.id) : undefined}
            select={(list) => {
              navigate();
              setView(undefined);
              setActive(list);
            }}
            selectView={(target) => {
              navigate();
              setView(target);
            }}
          />
        )}
        <footer>
          {!settings && (
            <div
              role="group"
              aria-label={t('shell.theme')}
              className="flex min-w-0 rounded-lg border bg-background p-0.5"
            >
              {(['system', 'light', 'dark'] as const).map((theme) => (
                <Button
                  key={theme}
                  variant="ghost"
                  size="sm"
                  className="flex-1 px-1 aria-pressed:bg-primary/10"
                  aria-pressed={profile.theme === theme}
                  aria-disabled={saving}
                  onClick={() => {
                    if (profile.theme !== theme) void save({ theme });
                  }}
                >
                  {t(`shell.${theme}`)}
                </Button>
              ))}
            </div>
          )}
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
            >
              {name
                .trim()
                .split(/\s+/)
                .slice(0, 2)
                .map((word) => Array.from(word)[0])
                .join('')
                .toLocaleUpperCase(profile.locale)}
            </span>
            <div className="min-w-0 flex-1 text-sm">
              <p className="truncate">{name}</p>
              <small className="block truncate">
                {profile.timeZone} · {t(profile.timeFormat24h ? 'prefs.fullDay' : 'prefs.halfDay')}
              </small>
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t('push.settings')}
              className="aria-[current=page]:bg-primary/10"
              aria-current={settings ? 'page' : undefined}
              onClick={() => {
                setPreferenceError('');
                history.replaceState(null, '', '/settings');
                setSettings(true);
                setMenu(false);
              }}
            >
              <SettingsIcon />
            </Button>
          </div>
          {!settings && errorNotice}
          {pushError && <p role="alert">{t('push.syncFailed')}</p>}
        </footer>
      </aside>
      {org && active && (
        <Dialog open={search} onOpenChange={setSearch}>
          <DialogContent
            aria-describedby={undefined}
            data-search-dialog
            className="max-h-[90svh] w-4xl overflow-auto"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              document.getElementById('search-query')?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              searchOrigin.current?.focus();
            }}
            onEscapeKeyDown={(event) => {
              if (searchOwnsInteraction(event.target)) event.preventDefault();
            }}
            onInteractOutside={(event) => {
              if (searchOwnsInteraction(event.detail.originalEvent.target)) event.preventDefault();
            }}
          >
            <div className="flex items-center justify-between">
              <DialogTitle className="text-xl font-semibold">{t('search.heading')}</DialogTitle>
              <Button
                size="icon"
                variant="ghost"
                aria-label={t('search.close')}
                onClick={() => setSearch(false)}
              >
                <X />
              </Button>
            </div>
            <div className="flex">
              <TaskList
                search
                initialQuery={initialQuery}
                view={undefined}
                heading={t('search.heading')}
                invalidate={() => setTaskRevision((n) => n + 1)}
                reloadOrganization={reloadOrganization}
                revision={taskRevision}
                folders={org.folders}
                lists={org.lists}
                tags={org.tags}
                list={active}
                profile={profile}
                onExpired={onExpired}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
      {settings ? (
        <Settings
          onSuccess={() => setPushError(false)}
          deviceRevision={deviceRevision}
          revision={taskRevision}
          profile={profile}
          registration={registration}
          onExpired={onExpired}
        >
          {zoneNotice}
          <section className="grid gap-3 rounded-lg border p-5">
            <h2>{t('visual.account')}</h2>
            <p>{t('session.signedInAs', { name })}</p>
            {account}
          </section>
          <Preferences {...preferences} error={errorNotice} />
        </Settings>
      ) : missing ? (
        <main className="task-list">
          <div role="status">
            <h1 tabIndex={-1}>{t('push.missing')}</h1>
          </div>
          {zoneNotice}
        </main>
      ) : error ? (
        <main>
          <h1 tabIndex={-1}>{t('app.name')}</h1>
          {zoneNotice}
          <span role="alert">{t('errors.failed')}</span>{' '}
          <Button variant="ghost" onClick={() => retry(attempt + 1)}>
            {t('shell.retry')}
          </Button>
        </main>
      ) : active ? (
        <TaskList
          notice={
            view === 'completed' ? (
              <>
                {zoneNotice}
                <p className="text-sm text-muted-foreground">{t('order.manual')}</p>
                <CompletedQuickAdd
                  countsChanged={() => refreshCounts((n) => n + 1)}
                  listId={org!.lists.find((l) => l.kind === 'inbox')!.id}
                  lists={org!.lists}
                  tags={org!.tags}
                  profile={profile}
                  onExpired={onExpired}
                />
              </>
            ) : (
              zoneNotice
            )
          }
          key={view ?? active.id}
          completedView={view === 'completed'}
          view={view === 'completed' ? undefined : view}
          heading={
            tag?.name ??
            (view === 'today' || view === 'tomorrow' || view === 'next7'
              ? t(`views.${view}`)
              : active.name)
          }
          invalidate={() => setTaskRevision((n) => n + 1)}
          reloadOrganization={reloadOrganization}
          countsChanged={() => refreshCounts((n) => n + 1)}
          revision={taskRevision}
          linked={linked}
          folders={org!.folders}
          lists={org!.lists}
          tags={org!.tags}
          list={active}
          profile={profile}
          onExpired={onExpired}
        />
      ) : (
        <main>
          <h1 tabIndex={-1}>{t('app.name')}</h1>
          {zoneNotice}
          <p role="status">{t('session.loading')}</p>
        </main>
      )}
    </div>
  );
}
