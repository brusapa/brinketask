import { expect, it } from 'vitest';
import { actionOutcome, notification, safePath } from './logic';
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
it.each(['handled', 'already_handled', 'stale'])('maps %s', (status) =>
  expect(actionOutcome({ status, taskId: id, action: 'complete' })).toEqual({ kind: status }),
);
it('maps app and error responses', () => {
  expect(actionOutcome({ status: 'needs_app', url: data.url, taskId: id })).toEqual({
    kind: 'open',
    url: data.url,
  });
  expect(actionOutcome({ error: 'unauthenticated' })).toEqual({ kind: 'failed' });
});
