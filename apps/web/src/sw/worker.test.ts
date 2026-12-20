import { afterEach, expect, it, vi } from 'vitest';

async function installWorker() {
  const events = new EventTarget();
  const focus = vi.fn(() => Promise.reject(new Error('Focus denied')));
  const client = {
    id: 'tab',
    url: location.origin + '/',
    postMessage: vi.fn(),
    focus,
    navigate: vi.fn((): Promise<{ focus: typeof focus } | null> => Promise.resolve({ focus })),
  };
  const clients = {
    claim: vi.fn(() => Promise.resolve()),
    matchAll: vi.fn(() => Promise.resolve([client])),
    openWindow: vi.fn(() => Promise.resolve()),
  };
  const showNotification = vi
    .fn<(title: string, options: NotificationOptions) => Promise<void>>()
    .mockResolvedValue(undefined);
  const skipWaiting = vi.fn(() => Promise.resolve());
  const worker = Object.assign(events, {
    skipWaiting,
    location,
    clients,
    registration: { showNotification },
  });
  vi.stubGlobal('self', worker);
  vi.stubGlobal('fetch', vi.fn());
  vi.resetModules();
  await import('./worker');
  async function dispatch(type: string, fields = {}) {
    const waitUntil = vi.fn<(work: Promise<void>) => void>();
    events.dispatchEvent(Object.assign(new Event(type), fields, { waitUntil }));
    expect(waitUntil).toHaveBeenCalledTimes(1);
    const work = waitUntil.mock.calls[0]![0];
    await work;
    return { work };
  }
  return { client, clients, dispatch, showNotification, skipWaiting };
}
afterEach(() => vi.unstubAllGlobals());

it('focuses during activation and keeps the existing window if focus rejects', async () => {
  const { client, clients, dispatch, showNotification } = await installWorker();
  const close = vi.fn();
  await dispatch('notificationclick', {
    action: '',
    notification: { data: { url: '/tasks/demo' }, close },
  });
  expect(clients.matchAll).toHaveBeenCalledTimes(1);
  expect(client.focus).toHaveBeenCalledTimes(1);
  expect(client.navigate.mock.calls).toEqual([['/tasks/demo']]);
  expect(client.focus).toHaveBeenCalledBefore(client.navigate);
  expect(clients.openWindow).toHaveBeenCalledTimes(0);
  expect(showNotification).toHaveBeenCalledTimes(0);
  expect(fetch).toHaveBeenCalledTimes(0);
  expect(close).toHaveBeenCalledTimes(1);
});

it('opens the task in the standalone window when a tab was focused more recently', async () => {
  const { client, clients, dispatch } = await installWorker();
  const installed = {
    ...client,
    id: 'installed',
    postMessage: vi.fn((_message: string, [reply]: MessagePort[]) => reply!.postMessage(true)),
    focus: vi.fn(client.focus),
    navigate: vi.fn(client.navigate),
  };
  clients.matchAll.mockResolvedValueOnce([client, installed]);
  await dispatch('notificationclick', {
    action: '',
    notification: { data: { url: '/tasks/demo' }, close: vi.fn() },
  });
  expect(installed.focus).toHaveBeenCalledOnce();
  expect(installed.navigate).toHaveBeenCalledWith('/tasks/demo');
  expect(clients.openWindow).not.toHaveBeenCalled();
});

it('opens one fallback window when navigation rejects', async () => {
  const { client, clients, dispatch } = await installWorker();
  client.navigate.mockRejectedValueOnce(new Error('Navigation failed'));
  await dispatch('notificationclick', {
    action: '',
    notification: { data: { url: '/tasks/demo' }, close: vi.fn() },
  });
  expect(client.focus).toHaveBeenCalledTimes(1);
  expect(clients.openWindow.mock.calls).toEqual([['/tasks/demo']]);
});

it('opens the target when navigation returns no window', async () => {
  const { client, clients, dispatch } = await installWorker();
  client.navigate.mockResolvedValueOnce(null);
  await dispatch('notificationclick', {
    action: '',
    notification: { data: { url: '/tasks/demo' }, close: vi.fn() },
  });
  expect(clients.openWindow.mock.calls).toEqual([['/tasks/demo']]);
});

it('extends install and activate until the worker takes control', async () => {
  const { dispatch, skipWaiting, clients } = await installWorker();
  const installed = await dispatch('install');
  expect(skipWaiting).toHaveBeenCalledTimes(1);
  expect(installed.work).toBe(skipWaiting.mock.results[0]!.value);
  expect(clients.claim).toHaveBeenCalledTimes(0);
  const activated = await dispatch('activate');
  expect(clients.claim).toHaveBeenCalledTimes(1);
  expect(activated.work).toBe(clients.claim.mock.results[0]!.value);
});

it('replaces repeated failure notices under the original reminder status tag', async () => {
  const { dispatch, showNotification } = await installWorker();
  vi.mocked(fetch).mockRejectedValue(new Error('Offline'));
  const close = vi.fn();
  const click = {
    action: 'complete',
    notification: { tag: 'reminder:demo', data: { url: '/' }, close },
  };
  await dispatch('notificationclick', click);
  await dispatch('notificationclick', click);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(showNotification.mock.calls.map(([, options]) => options.tag)).toEqual([
    'reminder:demo:status',
    'reminder:demo:status',
  ]);
  expect(close).toHaveBeenCalledTimes(0);
});

it('posts one refresh message to each window after a handled action', async () => {
  const { client, dispatch } = await installWorker();
  vi.mocked(fetch).mockResolvedValue(Response.json({ status: 'already_handled' }));
  await dispatch('notificationclick', {
    action: 'complete',
    notification: { data: { url: '/' }, close: vi.fn() },
  });
  expect(client.postMessage.mock.calls).toEqual([['notification-action']]);
});
