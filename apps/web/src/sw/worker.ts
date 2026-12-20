/// <reference lib="webworker" />
import { displayModeRequest } from '../standalone';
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

// A frozen or older page may never answer. Keep notification activation available for focus.
function standaloneClient(client: WindowClient): Promise<WindowClient> {
  const { port1, port2 } = new MessageChannel();
  let deadline: ReturnType<typeof setTimeout>;
  return new Promise<WindowClient>((resolve, reject) => {
    deadline = setTimeout(() => reject(new Error('Window did not reply')), 250);
    port1.onmessage = ({ data }: MessageEvent<unknown>) => {
      if (data === true) resolve(client);
      else reject(new Error('Browser tab'));
    };
    client.postMessage(displayModeRequest, [port2]);
  }).finally(() => {
    clearTimeout(deadline);
    port1.close();
  });
}

async function open(url: string) {
  const clients = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const windows = clients.filter(
    (client) => new URL(client.url).origin === origin && client.frameType !== 'nested',
  );
  let target = windows[0];
  if (windows.length > 1)
    target = await Promise.any(windows.map(standaloneClient)).catch(() => windows[0]);
  if (target) {
    const focus = target.focus().catch(() => undefined);
    const [, navigated] = await Promise.all([focus, target.navigate(url).catch(() => null)]);
    if (navigated) return;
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
