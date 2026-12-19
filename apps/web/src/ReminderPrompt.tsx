import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './components/ui/button';
import { ApiError } from './api/tasks';
import * as push from './push';

export function ReminderPrompt({ user, onExpired }: { user: string; onExpired: () => void }) {
  const { t } = useTranslation();
  const [permission, setPermission] = useState(Notification.permission);
  const [publicKey, setPublicKey] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [attempt, retry] = useState(0);
  const reportFailure = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) onExpired();
      else if (e instanceof ApiError && e.code === 'push_not_configured') setPublicKey(null);
      else setError(true);
    },
    [onExpired],
  );
  useEffect(() => {
    const refresh = () => {
      setPermission(Notification.permission);
      if (Notification.permission !== 'granted') setSaved(false);
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  useEffect(() => {
    if (permission !== 'default') return;
    let live = true;
    // Load configuration before the click so permission is requested in the user gesture.
    void push
      .config()
      .then((config) => {
        if (live) setPublicKey(config.configured ? config.publicKey : null);
      })
      .catch((e) => {
        if (live) reportFailure(e);
      });
    return () => {
      live = false;
    };
  }, [permission, attempt, reportFailure]);
  async function enable() {
    if (busy || !publicKey) return;
    setBusy(true);
    setError(false);
    try {
      const state = await Notification.requestPermission();
      setPermission(state);
      if (state === 'granted') {
        await push.withDeviceLock(async () => {
          await push.subscribe(
            user,
            publicKey,
            push.device(user)?.label || push.defaultLabel(t),
            await push.register(),
          );
        });
        setSaved(true);
      }
    } catch (e) {
      reportFailure(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      {permission === 'default' && publicKey !== null && (
        <Button
          variant="outline"
          type="button"
          disabled={busy || !publicKey}
          onClick={() => void enable()}
        >
          {t('push.enable')}
        </Button>
      )}
      {permission === 'denied' && <p>{t('push.denied')}</p>}
      <p role="status">
        {publicKey === null ? t('push.unconfigured') : saved ? t('push.saved') : ''}
      </p>
      {error && <p role="alert">{t('push.syncFailed')}</p>}
      {error && publicKey === undefined && permission === 'default' && (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setError(false);
            retry(attempt + 1);
          }}
        >
          {t('shell.retry')}
        </Button>
      )}
    </div>
  );
}
