import type { TFunction } from 'i18next';
import {
  type PushSubscriptionDto,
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
let registration: Promise<ServiceWorkerRegistration> | undefined;
export function register() {
  registration ??= navigator.serviceWorker
    .register(workerUrl, { scope: '/', type: import.meta.env.DEV ? 'module' : 'classic' })
    .then(() => navigator.serviceWorker.ready)
    .catch((error: unknown) => {
      registration = undefined;
      throw error;
    });
  return registration;
}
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
export function defaultLabel(t: TFunction) {
  const ua = navigator.userAgent;
  const browser = /Edg/.test(ua)
    ? 'Edge'
    : /Firefox|FxiOS/.test(ua)
      ? 'Firefox'
      : /Chrome|CriOS/.test(ua)
        ? 'Chrome'
        : /Safari/.test(ua)
          ? 'Safari'
          : '';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return browser && os
    ? t('push.browserDevice', { browser, os })
    : browser || os || t('push.unnamed');
}
async function unsubscribe(manager: PushManager, sub: PushSubscription) {
  if (!(await sub.unsubscribe()) && (await manager.getSubscription())) throw new Error();
}

async function subscriptionFingerprint(subscription: PushSubscription) {
  const { keys } = subscription.toJSON();
  const material = JSON.stringify([subscription.endpoint, keys?.p256dh, keys?.auth]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

async function unsubscribeBrowser(registration?: ServiceWorkerRegistration, fingerprint?: string) {
  const reg = registration ?? (await navigator.serviceWorker.getRegistration('/'));
  if (!reg) return;
  const manager = reg.pushManager;
  const sub = await manager.getSubscription();
  if (sub && fingerprint && fingerprint === (await subscriptionFingerprint(sub)))
    await unsubscribe(manager, sub);
}

export async function discardDevice(user: string, registration?: ServiceWorkerRegistration) {
  const saved = device(user);
  if (!saved) return;
  await unsubscribeBrowser(registration, saved.fingerprint);
  forgetDevice(user);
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
  const fingerprint = await subscriptionFingerprint(subscription);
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
    await discardDevice(user);
  }
}
