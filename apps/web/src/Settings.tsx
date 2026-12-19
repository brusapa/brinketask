import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_DEVICE_LABEL_LENGTH, type Me, type PushSubscriptionDto } from '@brinketask/core';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { ApiError } from './api/tasks';
import { NotificationReport } from './NotificationReport';
import * as push from './push';

const SOURCE_CODE_URL = 'https://github.com/brusapa/brinketask';

export function Settings({
  profile,
  revision,
  onExpired,
  registration,
  deviceRevision,
  children,
  onSuccess,
}: {
  children?: ReactNode;
  onSuccess?: () => void;
  profile: Pick<Me, 'id' | 'timeZone' | 'dateFormat'>;
  revision: number;
  onExpired: () => void;
  deviceRevision?: number;
  registration: Promise<ServiceWorkerRegistration> | undefined;
}) {
  const user = profile.id;
  const [reportOpen, setReportOpen] = useState(false);
  const { t } = useTranslation();
  const [permission, setPermission] = useState(() =>
    push.supported() ? Notification.permission : 'default',
  );
  const [key, setKey] = useState<string | null>();
  const [rows, setRows] = useState<PushSubscriptionDto[]>([]);
  const [savedDevice] = useState(() => {
    try {
      return push.device(user);
    } catch {
      // Device identity may be unavailable when the browser restricts storage.
      return null;
    }
  });
  const [label, setLabel] = useState(() => savedDevice?.label ?? push.defaultLabel(t));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const [current, setCurrent] = useState(savedDevice?.id);
  useEffect(() => {
    if (!push.supported()) return;
    let live = true;
    async function load() {
      const cfg = await push.config();
      const list = cfg.configured ? (await push.devices()).subscriptions : [];
      if (!live) return;
      const saved = push.device(user);
      const active = list.find((row) => row.id === saved?.id);
      setCurrent(active?.id);
      setKey(cfg.configured ? cfg.publicKey : null);
      setRows(list);
      setError('');
      if (cfg.configured && saved && !active) await push.discardDevice(user);
    }
    void push.withDeviceLock(load).catch((e) => {
      if (live) {
        if (e instanceof ApiError && e.status === 401) onExpired();
        else if (e instanceof ApiError && e.code === 'push_not_configured') setKey(null);
        else setError(t('errors.failed'));
      }
    });
    const refresh = () => setPermission(Notification.permission);
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [user, deviceRevision, onExpired, t, attempt]);
  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await operation();
      onSuccess?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else if (e instanceof ApiError && e.code === 'push_not_configured') setKey(null);
      else setError(t('errors.failed'));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    const state =
      Notification.permission === 'default'
        ? await Notification.requestPermission()
        : Notification.permission;
    setPermission(state);
    if (state !== 'granted' || !key) return;
    await push.withDeviceLock(async () => {
      const previous = push.device(user)?.id;
      const row = await push.subscribe(
        user,
        key,
        label.trim() || push.defaultLabel(t),
        await (registration ?? push.register()),
      );
      setCurrent(row.id);
      setRows((prev) => [...prev.filter((r) => r.id !== row.id && r.id !== previous), row]);
      setMessage(t('push.saved'));
    });
  }
  async function remove(id: string) {
    await push.withDeviceLock(() => push.removeDevice(user, id));
    setCurrent(push.device(user)?.id);
    setRows((prev) => prev.filter((r) => r.id !== id));
    setMessage(t('push.saved'));
  }
  async function sendTest() {
    const result = await push.testPush();
    const gone = new Set(
      result.results.filter((r) => r.outcome === 'gone').map((r) => r.subscriptionId),
    );
    setRows((prev) => prev.filter((row) => !gone.has(row.id)));
    setMessage(t('push.result', result));
    const saved = push.device(user);
    if (saved && gone.has(saved.id)) {
      setCurrent(undefined);
      await push.discardDevice(user);
    }
  }
  return (
    <main className="task-list max-w-2xl space-y-6">
      <h1 tabIndex={-1}>{t('push.settings')}</h1>
      {children}
      <section className="grid min-w-0 grid-cols-1 gap-3 rounded-lg border p-5">
        <h2>{t('push.heading')}</h2>
        {!push.supported() ? (
          <p>{t('push.unsupported')}</p>
        ) : (
          <>
            <p>
              {t('push.permission')} · {t(`push.${permission}`)}
            </p>
            {key === null ? (
              <p role="status">{t('push.unconfigured')}</p>
            ) : key ? (
              <>
                <label className="grid gap-1">
                  {t('push.label')}
                  <Input
                    value={label}
                    maxLength={MAX_DEVICE_LABEL_LENGTH}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy || permission === 'denied'} onClick={() => void run(save)}>
                    {t(current ? 'push.save' : 'push.enable')}
                  </Button>
                  {current && (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void run(() => remove(current))}
                    >
                      {t('push.disable')}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              !error && <p role="status">{t('session.loading')}</p>
            )}
          </>
        )}
        <div className="min-w-0 border-t pt-3">
          <h3>
            <Button
              variant="secondary"
              aria-expanded={reportOpen}
              aria-controls="notification-report"
              onClick={() => setReportOpen(!reportOpen)}
            >
              {t('report.title')}
            </Button>
          </h3>
          <div id="notification-report" hidden={!reportOpen}>
            {reportOpen && (
              <NotificationReport
                key={profile.id}
                profile={profile}
                revision={revision}
                onExpired={onExpired}
              />
            )}
          </div>
        </div>
      </section>
      {key && (
        <section className="grid gap-3 rounded-lg border p-5">
          <h2>{t('push.devices')}</h2>
          {rows.length === 0 && <p>{t('push.empty')}</p>}
          {rows.map((row) => (
            <div className="flex items-center justify-between gap-2" key={row.id}>
              <span className="min-w-0 break-all">{row.deviceLabel || t('push.unnamed')}</span>
              <Button
                variant="ghost"
                aria-label={t('push.remove', { device: row.deviceLabel || t('push.unnamed') })}
                disabled={busy}
                onClick={() => void run(() => remove(row.id))}
              >
                {t('push.removeButton')}
              </Button>
            </div>
          ))}
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void run(() => push.withDeviceLock(sendTest))}
          >
            {t('push.test')}
          </Button>
        </section>
      )}
      <p role="status">{message}</p>
      {error && (
        <div role="alert">
          {error}{' '}
          <Button variant="ghost" onClick={() => retry(attempt + 1)}>
            {t('shell.retry')}
          </Button>
        </div>
      )}
      <section aria-labelledby="about-heading" className="grid gap-3 rounded-lg border p-5">
        <h2 id="about-heading">{t('about.heading')}</h2>
        <p>{t('app.name')}</p>
        <p>{t('about.license')}</p>
        <a
          href={SOURCE_CODE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-6 items-center justify-self-start rounded-sm text-primary underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {t('about.sourceCode')}
        </a>
      </section>
    </main>
  );
}
