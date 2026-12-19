import { expect, it, vi } from 'vitest';
import { actionOutcome, handleClick, notification, safePath } from './logic';
import en from '../i18n/locales/en.json';
import { NOTIFICATION_ACTIONS, COMPACT_NOTIFICATION_ACTIONS } from '@brinketask/core';
const origin = location.origin;
const id = '0193b5a0-0000-7000-8000-000000000001';
const actions = NOTIFICATION_ACTIONS.map((action) => ({ action, title: action }));
const data = { taskId: id, url: '/tasks/' + id, token: 'synthetic' };
const payload = {
  ...data,
  title: 'Draft',
  body: 'Due',
  tag: 'demo',
  actions,
  compactActions: COMPACT_NOTIFICATION_ACTIONS,
};
it.each([0, 1, 2, 4])('selects the supported buttons for a limit of %i', (limit) => {
  expect(notification(JSON.stringify(payload), limit, origin)).toEqual({
    title: 'Draft',
    options: {
      body: 'Due',
      tag: 'demo',
      data,
      actions:
        limit < 4
          ? actions.filter((a) => COMPACT_NOTIFICATION_ACTIONS.includes(a.action)).slice(0, limit)
          : actions,
    },
  });
});
it.each([undefined, '{', '{}'])('always provides a visible fallback for invalid input', (raw) => {
  expect(notification(raw, 4, origin)).toEqual({
    title: 'BrinkeTask',
    options: { body: 'You have a task reminder.', data: { url: '/' } },
  });
});
it.each([
  '//evil.example',
  'javascript:alert(1)',
  'https://evil.example',
  '/\\elsewhere',
  '/.//elsewhere',
  null,
])('rejects unsafe paths', (path) => expect(safePath(path, origin)).toBe('/'));
it('maps app and error responses', () => {
  expect(actionOutcome({ status: 'needs_app', url: data.url, taskId: id })).toEqual({
    kind: 'open',
    url: data.url,
  });
  expect(actionOutcome({ error: 'unauthenticated' })).toEqual({ kind: 'failed' });
});

function clickDeps() {
  return {
    fetch: vi.fn<typeof fetch>(),
    show: vi
      .fn<(title: string, options: NotificationOptions) => Promise<void>>()
      .mockResolvedValue(undefined),
    open: vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined),
    changed: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    close: vi.fn(),
  };
}

it.each([
  { name: 'handled', result: { status: 'handled', taskId: id, action: 'complete' } },
  { name: 'already_handled', result: { status: 'already_handled' } },
  { name: 'stale', result: { status: 'stale' } },
  { name: 'needs_app', result: { status: 'needs_app', taskId: id, url: data.url } },
  { name: '401' },
  { name: 'network rejection' },
  { name: 'non-JSON body' },
])('handles a $name action response with one cookie-free POST', async ({ name, result }) => {
  const deps = clickDeps();
  if (result) deps.fetch.mockResolvedValue(Response.json(result));
  else if (name === '401') deps.fetch.mockResolvedValue(new Response(null, { status: 401 }));
  else if (name === 'network rejection') deps.fetch.mockRejectedValue(new TypeError());
  else deps.fetch.mockResolvedValue(new Response('<html>'));
  await handleClick({ action: 'complete', data }, deps);
  expect(deps.fetch.mock.calls).toEqual([
    [
      '/api/v1/notification-actions',
      {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: data.token, action: 'complete' }),
      },
    ],
  ]);
  expect(deps.open.mock.calls).toEqual(name === 'needs_app' ? [[data.url]] : []);
  expect(deps.changed).toHaveBeenCalledTimes(
    ['handled', 'already_handled', 'stale'].includes(name) ? 1 : 0,
  );
  const body = result ? (name === 'stale' ? en.push.stale : null) : en.push.failure;
  expect(deps.show.mock.calls).toEqual(
    body ? [[en.app.name, { body, data: { url: data.url } }]] : [],
  );
  expect(deps.close).toHaveBeenCalledTimes(result ? 1 : 0);
});

it('opens a body click first, then closes and sends best-effort click telemetry even when offline', async () => {
  const deps = clickDeps();
  let resolveOpen!: () => void;
  deps.open.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        resolveOpen = resolve;
      }),
  );
  deps.fetch.mockRejectedValue(new TypeError('Offline'));

  const pending = handleClick({ action: '', data }, deps);
  expect(deps.open.mock.calls).toEqual([[data.url]]);
  expect(deps.close).toHaveBeenCalledTimes(0);
  expect(deps.fetch).toHaveBeenCalledTimes(0);

  resolveOpen();
  await pending;

  expect(deps.close).toHaveBeenCalledTimes(1);
  expect(deps.fetch.mock.calls).toEqual([
    [
      '/api/v1/notification-clicks',
      {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: data.token }),
      },
    ],
  ]);
  expect(deps.show).toHaveBeenCalledTimes(0);
  expect(deps.changed).toHaveBeenCalledTimes(0);
});

it('does not close or send click telemetry when body-click navigation rejects', async () => {
  const deps = clickDeps();
  deps.open.mockRejectedValue(new Error('Navigation failed'));
  await handleClick({ action: '', data }, deps);
  expect(deps.open.mock.calls).toEqual([[data.url]]);
  expect(deps.close).toHaveBeenCalledTimes(0);
  expect(deps.fetch).toHaveBeenCalledTimes(0);
  expect(deps.show).toHaveBeenCalledTimes(0);
  expect(deps.changed).toHaveBeenCalledTimes(0);
});

it('skips click telemetry when the notification has no token (e.g. test notification)', async () => {
  const deps = clickDeps();
  await handleClick({ action: '', data: { url: '/settings', token: null } }, deps);
  expect(deps.open.mock.calls).toEqual([['/settings']]);
  expect(deps.fetch).toHaveBeenCalledTimes(0);
  expect(deps.close).toHaveBeenCalledTimes(1);
});
it('sanitizes the destination of a stale reminder follow-up', async () => {
  const deps = clickDeps();
  deps.fetch.mockResolvedValue(Response.json({ status: 'stale' }));
  await handleClick({ action: 'complete', data: { ...data, url: '//evil.example' } }, deps);
  expect(deps.fetch).toHaveBeenCalledTimes(1);
  expect(deps.show.mock.calls).toEqual([
    [en.app.name, { body: en.push.stale, data: { url: '/' } }],
  ]);
  expect(deps.open).toHaveBeenCalledTimes(0);
  expect(deps.close).toHaveBeenCalledTimes(1);
});
