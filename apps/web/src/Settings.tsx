import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_DEVICE_LABEL_LENGTH, type PushSubscriptionDto } from '@brinketask/core';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { ApiError } from './api/tasks';
import * as push from './push';

export function Settings({
  user,
  onExpired,
  registration,
}: {
  user: string;
  onExpired: () => void;
  registration: Promise<ServiceWorkerRegistration> | undefined;
}) {
  const { t } = useTranslation();
  const [permission, setPermission] = useState(() =>
    push.supported() ? Notification.permission : 'default',
  );
  const [key, setKey] = useState<string | null>();
  const [rows, setRows] = useState<PushSubscriptionDto[]>([]);
  const [label, setLabel] = useState(() => push.device(user)?.label ?? push.defaultLabel());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const current = push.device(user)?.id;
  useEffect(() => {
    if (!push.supported()) return;
    let live = true;
    async function load() {
      const cfg = await push.config();
      const list = cfg.configured ? (await push.devices()).subscriptions : [];
      if (live) {
        setKey(cfg.configured ? cfg.publicKey : null);
        setRows(list);
        setError('');
      }
    }
    void load().catch((e) => {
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
  }, [onExpired, t, attempt]);
  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await operation();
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
    const row = await push.subscribe(
      user,
      key,
      label.trim(),
      await (registration ?? push.register()),
    );
    setRows((prev) => [...prev.filter((r) => r.id !== row.id && r.id !== current), row]);
    setMessage(t('push.saved'));
  }
  async function remove(id: string) {
    await push.removeDevice(user, id);
    setRows((prev) => prev.filter((r) => r.id !== id));
    setMessage(t('push.saved'));
  }
  return (
    <main className="task-list max-w-2xl space-y-6">
      <h1>{t('push.settings')}</h1>
      <section className="grid gap-3 rounded-lg border p-5">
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
                  <Button
                    disabled={busy || permission === 'denied' || !label.trim()}
                    onClick={() => void run(save)}
                  >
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
      </section>
      {key && (
        <section className="grid gap-3 rounded-lg border p-5">
          <h2>{t('push.devices')}</h2>
          {rows.length === 0 && <p>{t('push.empty')}</p>}
          {rows.map((row) => (
            <div className="flex items-center justify-between gap-2" key={row.id}>
              <span className="break-all">{row.deviceLabel || t('push.unnamed')}</span>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => void run(() => remove(row.id))}
              >
                {t('push.remove', { device: row.deviceLabel || t('push.unnamed') })}
              </Button>
            </div>
          ))}
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() =>
              void run(async () => setMessage(t('push.result', await push.testPush())))
            }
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
    </main>
  );
}
