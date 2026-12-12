import { afterEach, expect, it, vi } from 'vitest';

async function installWorker() {
  const events = new EventTarget();
  const client = {
    url: location.origin + '/',
    focus: vi.fn(async () => {
      throw new Error('Focus denied');
    }),
    navigate: vi.fn(async () => ({})),
  };
  const clients = {
    claim: vi.fn(async () => undefined),
    matchAll: vi.fn(async () => [client]),
    openWindow: vi.fn(async () => undefined),
  };
  const showNotification = vi.fn();
  const skipWaiting = vi.fn(async () => undefined);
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

it('focuses once before navigating even if the existing window rejects focus', async () => {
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
