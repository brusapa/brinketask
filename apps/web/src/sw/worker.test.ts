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
    matchAll: vi.fn(async () => [client]),
    openWindow: vi.fn(async () => undefined),
  };
  const showNotification = vi.fn();
  const worker = Object.assign(events, { location, clients, registration: { showNotification } });
  vi.stubGlobal('self', worker);
  vi.stubGlobal('fetch', vi.fn());
  vi.resetModules();
  await import('./worker');
  async function dispatch(type: string, fields = {}) {
    const waitUntil = vi.fn<(work: Promise<void>) => void>();
    events.dispatchEvent(Object.assign(new Event(type), fields, { waitUntil }));
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await waitUntil.mock.calls[0]![0];
  }
  return { client, clients, dispatch, showNotification };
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
