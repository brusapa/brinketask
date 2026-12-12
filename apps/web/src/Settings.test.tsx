import { webcrypto } from 'node:crypto';
import { expect, it, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { forgetDevice } from './push';
import { Settings } from './Settings';
import { initI18n } from './i18n';

const id = '0193b5a0-0000-7000-8000-000000000001';
const stamp = '2026-01-01T00:00:00Z';
const fetcher = vi.fn<typeof fetch>();
const expired = vi.fn();
const user = 'demo';
const keys = { p256dh: 'synthetic', auth: 'synthetic' };
const subscription = {
  endpoint: 'https://example.com/fixture',
  options: { applicationServerKey: Uint8Array.of(251, 255).buffer },
  toJSON: () => ({ keys }),
  unsubscribe: vi.fn(() => Promise.resolve(true)),
};
const manager = {
  getSubscription: vi.fn<() => Promise<typeof subscription | null>>(),
  subscribe: vi.fn(() => Promise.resolve(subscription)),
};
const registration = Promise.resolve({
  pushManager: manager,
} as unknown as ServiceWorkerRegistration);
const requestPermission = vi.fn(() => Promise.resolve('granted'));
const config = { configured: true, publicKey: '-_8' };
const row = {
  id,
  deviceLabel: 'Laptop',
  platform: 'webpush',
  userAgent: 'test',
  createdAt: stamp,
  lastSuccessAt: null,
  failureCount: 0,
};
function responses(...values: unknown[]) {
  for (const value of values)
    fetcher.mockResolvedValueOnce(value instanceof Response ? value : Response.json(value));
}
async function mount(permission: NotificationPermission = 'granted') {
  vi.stubGlobal('Notification', { permission, requestPermission });
  render(
    <I18nextProvider i18n={await initI18n()}>
      <Settings user={user} onExpired={expired} registration={registration} />
    </I18nextProvider>,
  );
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', fetcher);
  vi.stubGlobal('PushManager', class {});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: registration },
  });
  manager.getSubscription.mockResolvedValue(null);
});
afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker');
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
});
it('requests permission, subscribes, tests and disables this browser', async () => {
  responses(
    config,
    { subscriptions: [] },
    { subscription: row },
    { attempted: 4, accepted: 2, failed: 1, gone: 1, results: [] },
    { id, revokedAt: stamp },
  );
  await mount('default');
  expect(screen.getByText(/Not requested/)).toBeVisible();
  fireEvent.change(await screen.findByLabelText('Device name'), { target: { value: 'Laptop' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));
  await screen.findByText('Laptop');
  expect(requestPermission).toHaveBeenCalledTimes(1);
  expect(manager.subscribe.mock.calls).toEqual([
    [{ userVisibleOnly: true, applicationServerKey: Uint8Array.of(251, 255) }],
  ]);
  fireEvent.click(screen.getByText('Send test notification'));
  await screen.findByText('Attempted 4, accepted 2, failed 1, gone 1.');
  manager.getSubscription.mockResolvedValue(subscription);
  fireEvent.click(screen.getByText('Disable on this device'));
  await screen.findByText('No subscribed devices.');
  expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
  expect(manager.getSubscription).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
    ['/api/v1/push/config', 'GET', undefined],
    ['/api/v1/push/subscriptions', 'GET', undefined],
    [
      '/api/v1/push/subscriptions',
      'POST',
      JSON.stringify({
        endpoint: subscription.endpoint,
        keys,
        deviceLabel: 'Laptop',
        userAgent: navigator.userAgent,
      }),
    ],
    ['/api/v1/push/test', 'POST', undefined],
    ['/api/v1/push/subscriptions/' + id, 'DELETE', undefined],
  ]);
});
it.each(['denied', 'granted'] as const)('shows %s permission', async (permission) => {
  responses(config, { subscriptions: [] });
  await mount(permission);
  const enable = await screen.findByText('Enable notifications');
  if (permission === 'denied') {
    expect(enable).toBeDisabled();
    expect(screen.getByText(/Allow notifications in your browser/)).toBeVisible();
  } else expect(screen.getByText(/Granted/)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it.each([false, true])('explains unavailable server push', async (race) => {
  responses(
    ...(race
      ? [config, Response.json({ error: 'push_not_configured' }, { status: 503 })]
      : [{ configured: false, publicKey: null }]),
  );
  await mount();
  await screen.findByText(/not configured/);
  expect(screen.queryByText('Enable notifications')).toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(race ? 2 : 1);
});
it('expires a 401 session once', async () => {
  responses(Response.json({ error: 'unauthenticated' }, { status: 401 }));
  await mount();
  await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('explains missing browser support', async () => {
  vi.stubGlobal('PushManager', undefined);
  await mount();
  expect(screen.getByText(/does not support/)).toBeVisible();
  expect(fetcher).toHaveBeenCalledTimes(0);
});

it.each(['rotated key', 'forgotten device'])(
  'replaces the browser subscription for a %s',
  async (reason) => {
    localStorage.setItem('push-device-' + user, JSON.stringify({ id, label: 'Laptop' }));
    const forgotten = reason === 'forgotten device';
    if (forgotten) forgetDevice(user);
    const old = {
      ...subscription,
      endpoint: 'https://example.com/retired',
      options: {
        applicationServerKey: forgotten
          ? subscription.options.applicationServerKey
          : Uint8Array.of(251, 254).buffer,
      },
    };
    manager.getSubscription.mockResolvedValue(old);
    responses(config, { subscriptions: forgotten ? [] : [row] }, { subscription: row });
    await mount();
    fireEvent.change(await screen.findByLabelText('Device name'), { target: { value: 'Laptop' } });
    fireEvent.click(screen.getByText(forgotten ? 'Enable notifications' : 'Save device name'));
    await screen.findByText('Device settings saved.');
    expect(subscription.unsubscribe).toHaveBeenCalledTimes(1);
    expect(manager.getSubscription).toHaveBeenCalledTimes(1);
    expect(manager.subscribe.mock.calls).toEqual([
      [{ userVisibleOnly: true, applicationServerKey: Uint8Array.of(251, 255) }],
    ]);
    expect(fetcher.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/push/config', 'GET'],
      ['/api/v1/push/subscriptions', 'GET'],
      ['/api/v1/push/subscriptions', 'POST'],
    ]);
    expect(fetcher.mock.calls[2]![1]?.body).toBe(
      JSON.stringify({
        endpoint: subscription.endpoint,
        keys,
        deviceLabel: 'Laptop',
        userAgent: navigator.userAgent,
      }),
    );
  },
);
