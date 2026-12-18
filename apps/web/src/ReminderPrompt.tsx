import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './components/ui/button';
import * as push from './push';

export function ReminderPrompt({ user }: { user: string }) {
  const { t } = useTranslation();
  const [permission, setPermission] = useState(Notification.permission);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function enable() {
    setBusy(true);
    setError(false);
    try {
      const state = await Notification.requestPermission();
      setPermission(state);
      if (state === 'granted')
        await push.withDeviceLock(async () => {
          const { publicKey } = await push.config();
          if (!publicKey) throw new Error();
          await push.subscribe(
            user,
            publicKey,
            push.device(user)?.label || push.defaultLabel(t),
            await push.register(),
          );
        });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      {permission === 'default' && (
        <Button variant="outline" type="button" disabled={busy} onClick={() => void enable()}>
          {t('push.enable')}
        </Button>
      )}
      {permission === 'denied' && <p>{t('push.denied')}</p>}
      {error && <p role="alert">{t('push.syncFailed')}</p>}
    </div>
  );
}
