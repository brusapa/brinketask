import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { Workspace } from './Workspace';
import { initI18n } from './i18n';
import { device, withDeviceLock } from './push';

const id = '0193b5a0-0000-7000-8000-000000000001';
const nextId = '0193b5a0-0000-7000-8000-000000000002';
const stamp = '2026-01-01T00:00:00Z';
const profile = {
  id,
  displayName: null,
  email: null,
  timeZone: 'UTC',
  locale: 'en',
  weekStart: 1,
  dateFormat: 'dd/MM/yyyy' as const,
  timeFormat24h: true,
  defaultAlldayReminderTime: '06:00',
  theme: 'system' as const,
  version: 1,
};
const row = {
  id,
  deviceLabel: 'Laptop',
  platform: 'webpush',
  userAgent: 'demo',
  createdAt: stamp,
  lastSuccessAt: null,
  failureCount: 2,
};
const keys = { p256dh: 'public', auth: 'synthetic' };
const sub = {
  endpoint: 'https://example.com/push',
  options: { applicationServerKey: Uint8Array.of(251, 255).buffer },
  toJSON: () => ({ keys }),
  unsubscribe: vi.fn(() => Promise.resolve(true)),
};
const manager = {
  getSubscription: vi.fn<() => Promise<typeof sub | null>>(),
  subscribe: vi.fn(() => Promise.resolve(sub)),
};
const worker = Object.assign(new EventTarget(), {
  register: vi.fn(() => Promise.resolve()),
  ready: Promise.resolve({ pushManager: manager }),
});
const fetcher = vi.fn<typeof fetch>();
const config = '/api/v1/push/config';
const subscriptions = '/api/v1/push/subscriptions';
const expired = vi.fn();
const enabled = { configured: true, publicKey: '-_8' };
function responses(...values: unknown[]) {
  for (const value of values)
    fetcher.mockResolvedValueOnce(value instanceof Response ? value : Response.json(value));
}
function requests() {
  return fetcher.mock.calls.map(([url, init]) => [init?.method, url]);
}
beforeEach(() => {
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', (url: RequestInfo | URL, init?: RequestInit) =>
    url === '/api/v1/counts'
      ? Promise.resolve(
          Response.json({
            smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
            lists: {},
            tags: {},
          }),
        )
      : fetcher(url, init),
  );
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
  manager.getSubscription.mockResolvedValue(sub);
  const material = JSON.stringify([sub.endpoint, keys.p256dh, keys.auth]);
  const fingerprint = createHash('sha256').update(material).digest('base64');
  localStorage.setItem('push-device-' + id, JSON.stringify({ id, label: 'Laptop', fingerprint }));
  responses({ lists: [] }, { folders: [] }, { tags: [] });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
});
async function mount() {
  render(
    <I18nextProvider i18n={await initI18n()}>
      <Workspace profile={profile} account={null} onExpired={expired} />
    </I18nextProvider>,
  );
  await waitFor(() => expect(requests()).toContainEqual(['GET', config]));
  await act(async () => {
    await withDeviceLock(() => Promise.resolve());
  });
  expect(worker.register).toHaveBeenCalledTimes(1);
}
async function changed() {
  await act(async () => {
    worker.dispatchEvent(new MessageEvent('message', { data: 'pushsubscriptionchange' }));
    await withDeviceLock(() => Promise.resolve());
  });
}
const loadRequests = [
  ['GET', '/api/v1/lists'],
  ['GET', '/api/v1/folders'],
  ['GET', '/api/v1/tags'],
  ['GET', config],
  ['GET', subscriptions],
];
it('skips the write on unchanged reload and posts once on a worker change message', async () => {
  responses(enabled, { subscriptions: [row] });
  await mount();
  expect(requests()).toEqual(loadRequests);
  responses(enabled, { subscriptions: [row] }, { subscription: row });
  await changed();
  expect(requests()).toEqual([
    ...loadRequests,
    ['GET', config],
    ['GET', subscriptions],
    ['POST', subscriptions],
  ]);
  expect(manager.getSubscription).toHaveBeenCalledTimes(2);
  expect(manager.subscribe).toHaveBeenCalledTimes(0);
  expect(sub.unsubscribe).toHaveBeenCalledTimes(0);
});
it.each(['endpoint', 'p256dh', 'auth', 'missing', 'VAPID', 'legacy'])(
  'syncs a %s change once and revokes a replaced row',
  async (change) => {
    if (change === 'missing') manager.getSubscription.mockResolvedValue(null);
    if (change === 'VAPID')
      manager.getSubscription.mockResolvedValue({
        ...sub,
        options: { applicationServerKey: Uint8Array.of(251, 254).buffer },
      });
    if (change === 'endpoint')
      manager.getSubscription.mockResolvedValue({ ...sub, endpoint: sub.endpoint + '/new' });
    if (change === 'p256dh' || change === 'auth')
      manager.getSubscription.mockResolvedValue({
        ...sub,
        toJSON: () => ({ keys: { ...keys, [change]: 'rotated' } }),
      });
    if (change === 'legacy')
      localStorage.setItem('push-device-' + id, JSON.stringify({ id, label: 'Laptop' }));
    responses(
      enabled,
      { subscriptions: [row] },
      { subscription: { ...row, id: nextId } },
      { id, revokedAt: stamp },
    );
    await mount();
    expect(requests()).toEqual([
      ...loadRequests,
      ['POST', subscriptions],
      ['DELETE', subscriptions + '/' + id],
    ]);
    expect(device(id)?.id).toBe(nextId);
    expect(manager.getSubscription).toHaveBeenCalledTimes(1);
    expect(manager.subscribe).toHaveBeenCalledTimes(
      change === 'missing' || change === 'VAPID' ? 1 : 0,
    );
    expect(sub.unsubscribe).toHaveBeenCalledTimes(change === 'VAPID' ? 1 : 0);
  },
);
it('discards the browser subscription once when the server row is gone', async () => {
  responses(enabled, { subscriptions: [] });
  await mount();
  await changed();
  expect(device(id)).toBeNull();
  expect(requests()).toEqual(loadRequests);
  expect(manager.getSubscription).toHaveBeenCalledTimes(1);
  expect(manager.subscribe).toHaveBeenCalledTimes(0);
  expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
});
it('clears the sync error after a successful retry', async () => {
  responses(new Response(null, { status: 500 }));
  await mount();
  expect(screen.getByRole('alert')).toHaveTextContent('Could not sync');
  responses(enabled, { subscriptions: [row] }, { subscription: row });
  await changed();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(requests()).toEqual([
    ['GET', '/api/v1/lists'],
    ['GET', '/api/v1/folders'],
    ['GET', '/api/v1/tags'],
    ['GET', config],
    ['GET', config],
    ['GET', subscriptions],
    ['POST', subscriptions],
  ]);
});

it('preserves a replacement subscription when discarding a stale device', async () => {
  manager.getSubscription.mockResolvedValue({ ...sub, endpoint: sub.endpoint + '/replacement' });
  responses(enabled, { subscriptions: [] });
  await mount();
  expect(device(id)).toBeNull();
  expect(sub.unsubscribe).not.toHaveBeenCalled();
});
