import {
  type PushSubscriptionDto,
  MAX_DEVICE_LABEL_LENGTH,
  MAX_USER_AGENT_LENGTH,
  pushConfigResponseSchema,
  pushSubscriptionResponseSchema,
  pushSubscriptionsResponseSchema,
  revokePushSubscriptionResponseSchema,
  pushTestResponseSchema,
} from '@brinketask/core';
import { request, ApiError } from './api/tasks';
import workerUrl from './sw/worker?worker&url';

export const supported = () =>
  'serviceWorker' in navigator &&
  typeof PushManager !== 'undefined' &&
  typeof Notification !== 'undefined';
export const config = () => request('/push/config', pushConfigResponseSchema);
export const devices = () => request('/push/subscriptions', pushSubscriptionsResponseSchema);
export const testPush = () => request('/push/test', pushTestResponseSchema, 'POST');
export const register = () =>
  navigator.serviceWorker
    .register(workerUrl, { scope: '/', type: import.meta.env.DEV ? 'module' : 'classic' })
    .then(() => navigator.serviceWorker.ready);
const storageKey = (user: string) => 'push-device-' + user;
export const forgetDevice = (user: string) => localStorage.removeItem(storageKey(user));
export function device(user: string) {
  const raw = localStorage.getItem(storageKey(user));
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value &&
      typeof value === 'object' &&
      'id' in value &&
      typeof value.id === 'string' &&
      'label' in value &&
      typeof value.label === 'string'
      ? {
          id: value.id,
          label: value.label,
          fingerprint:
            'fingerprint' in value && typeof value.fingerprint === 'string'
              ? value.fingerprint
              : undefined,
        }
      : null;
  } catch {
    return null;
  }
}
export const defaultLabel = () =>
  navigator.userAgent
    .split(' ')
    .findLast((part) => part.includes('/'))
    ?.slice(0, MAX_DEVICE_LABEL_LENGTH) || navigator.userAgent.slice(0, MAX_DEVICE_LABEL_LENGTH);
async function unsubscribe(manager: PushManager, sub: PushSubscription) {
  if (!(await sub.unsubscribe()) && (await manager.getSubscription())) throw new Error();
}

async function unsubscribeBrowser(registration?: ServiceWorkerRegistration) {
  const reg = registration ?? (await navigator.serviceWorker.getRegistration('/'));
  if (!reg) return;
  const manager = reg.pushManager;
  const sub = await manager.getSubscription();
  if (sub) await unsubscribe(manager, sub);
}

export async function discardDevice(user: string, registration?: ServiceWorkerRegistration) {
  forgetDevice(user);
  await unsubscribeBrowser(registration);
}

// A load, worker message and Settings action may all refer to the same browser subscription.
let pending = Promise.resolve();
export function withDeviceLock<T>(operation: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request('push-device', operation);
  const result = pending.then(operation);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function subscribe(
  user: string,
  key: string,
  label: string,
  registration: ServiceWorkerRegistration,
  unchangedRow?: PushSubscriptionDto,
) {
  const manager = registration.pushManager;
  const previous = device(user);
  const applicationServerKey = Uint8Array.from(
    atob(key.replace(/-/g, '+').replace(/_/g, '/')),
    (c) => c.charCodeAt(0),
  );
  let subscription = await manager.getSubscription();
  if (subscription) {
    const buffer = subscription.options.applicationServerKey;
    const existing = buffer && new Uint8Array(buffer);
    if (
      !previous ||
      existing?.length !== applicationServerKey.length ||
      !applicationServerKey.every((byte, i) => byte === existing[i])
    ) {
      await unsubscribe(manager, subscription);
      subscription = null;
    }
  }
  const reused = !!subscription;
  subscription ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey });
  const { keys } = subscription.toJSON();
  const material = JSON.stringify([subscription.endpoint, keys?.p256dh, keys?.auth]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  const fingerprint = btoa(String.fromCharCode(...new Uint8Array(digest)));
  if (reused && unchangedRow && previous?.fingerprint === fingerprint) return unchangedRow;
  const { subscription: row } = await request(
    '/push/subscriptions',
    {
      parse(value: unknown) {
        return {
          subscription: pushSubscriptionResponseSchema.parse(
            (value as { subscription: unknown }).subscription,
          ),
        };
      },
    },
    'POST',
    {
      endpoint: subscription.endpoint,
      keys,
      deviceLabel: label,
      userAgent: navigator.userAgent.slice(0, MAX_USER_AGENT_LENGTH),
    },
  );
  if (previous && previous.id !== row.id) await revoke(previous.id);
  localStorage.setItem(storageKey(user), JSON.stringify({ id: row.id, label, fingerprint }));
  return row;
}
async function revoke(id: string) {
  try {
    await request(
      '/push/subscriptions/' + encodeURIComponent(id),
      revokePushSubscriptionResponseSchema,
      'DELETE',
    );
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
}
export async function removeDevice(user: string, id: string) {
  await revoke(id);
  if (device(user)?.id === id) {
    await unsubscribeBrowser();
    forgetDevice(user);
  }
}
