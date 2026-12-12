/// <reference lib="webworker" />
import { actionOutcome, notification, safePath } from './logic';
import en from '../i18n/locales/en.json';

const worker = self as unknown as ServiceWorkerGlobalScope;
const origin = worker.location.origin;
worker.addEventListener('push', (event) => {
  const { title, options } = notification(
    event.data?.text(),
    (Notification as typeof Notification & { maxActions?: number }).maxActions ?? 4,
    origin,
  );
  event.waitUntil(worker.registration.showNotification(title, options));
});

async function open(path: unknown) {
  const url = safePath(path, origin);
  const clients = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    if (new URL(client.url).origin !== origin) continue;
    const navigated = await client.navigate(url).catch(() => null);
    if (navigated) {
      await navigated.focus();
      return;
    }
  }
  await worker.clients.openWindow(url);
}
worker.addEventListener('notificationclick', (event) => {
  event.waitUntil(
    (async () => {
      const data = event.notification.data as { url?: unknown; token?: unknown } | null;
      try {
        if (!event.action) await open(data?.url);
        else {
          const response = await fetch('/api/v1/notification-actions', {
            method: 'POST',
            credentials: 'omit',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: data?.token, action: event.action }),
          });
          const outcome = actionOutcome(response.ok ? await response.json() : null);
          if (outcome.kind === 'failed') throw new Error();
          if (outcome.kind === 'open') await open(outcome.url);
          if (outcome.kind === 'stale')
            await worker.registration.showNotification(en.app.name, {
              body: en.push.stale,
              data: { url: data?.url },
            });
        }
        event.notification.close();
      } catch {
        await worker.registration.showNotification(en.app.name, {
          body: en.push.failure,
          data: { url: safePath(data?.url, origin) },
        });
      }
    })(),
  );
});
worker.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    worker.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) client.postMessage('pushsubscriptionchange');
    }),
  );
});
