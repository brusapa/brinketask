/// <reference lib="webworker" />
import { handleClick, notification } from './logic';

const worker = self as unknown as ServiceWorkerGlobalScope;
const origin = worker.location.origin;
// With no fetch handler or cache, an updated worker can take control of open pages immediately.
worker.addEventListener('install', (event) => event.waitUntil(worker.skipWaiting()));
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

worker.addEventListener('push', (event) => {
  const { title, options } = notification(
    event.data?.text(),
    (Notification as typeof Notification & { maxActions?: number }).maxActions ?? 4,
    origin,
  );
  event.waitUntil(worker.registration.showNotification(title, options));
});

async function open(url: string) {
  const clients = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clients) {
    if (new URL(client.url).origin !== origin) continue;
    const focus = client.focus().catch(() => undefined);
    const [, navigated] = await Promise.all([focus, client.navigate(url).catch(() => null)]);
    if (navigated) return;
    break;
  }
  if (!(await worker.clients.openWindow(url))) throw new Error();
}
worker.addEventListener('notificationclick', (event) => {
  event.waitUntil(
    handleClick(
      {
        action: event.action,
        data: event.notification.data as { url?: unknown; token?: unknown } | null,
      },
      {
        fetch: (url, init) => fetch(url, init),
        open,
        changed: async () => {
          const clients = await worker.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          });
          for (const client of clients) client.postMessage('notification-action');
        },
        show: (title, options) =>
          worker.registration.showNotification(title, {
            ...options,
            tag: event.notification.tag + ':status',
          }),
        close: () => event.notification.close(),
      },
    ),
  );
});
worker.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    worker.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) client.postMessage('pushsubscriptionchange');
    }),
  );
});
