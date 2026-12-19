import { notificationActionResponseSchema, pushNotificationPayloadSchema } from '@brinketask/core';
import en from '../i18n/locales/en.json';

export function safePath(path: unknown, origin: string) {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\')
  )
    return '/';
  try {
    const url = new URL(path, origin);
    return url.origin === origin && !url.pathname.startsWith('//')
      ? url.pathname + url.search + url.hash
      : '/';
  } catch {
    return '/';
  }
}

export function notification(raw: string | undefined, limit: number, origin: string) {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? '');
  } catch {
    /* Missing or malformed data still gets a visible reminder. */
  }
  const parsed = pushNotificationPayloadSchema.safeParse(value);
  if (!parsed.success)
    return { title: en.app.name, options: { body: en.push.fallback, data: { url: '/' } } };
  const { title, body, tag, taskId, token, url, actions, compactActions } = parsed.data;
  const buttons =
    limit < 4
      ? compactActions.flatMap((id) => actions.filter((a) => a.action === id)).slice(0, limit)
      : actions;
  return {
    title,
    options: { body, tag, data: { taskId, token, url: safePath(url, origin) }, actions: buttons },
  };
}

export function actionOutcome(value: unknown) {
  const result = notificationActionResponseSchema.safeParse(value);
  if (!result.success) return { kind: 'failed' } as const;
  if (result.data.status === 'needs_app') return { kind: 'open', url: result.data.url } as const;
  return { kind: result.data.status } as const;
}

type Click = { action: string; data: { url?: unknown; token?: unknown } | null };
type ClickDependencies = {
  fetch: typeof fetch;
  show: (title: string, options: NotificationOptions) => Promise<void>;
  open: (path: string) => Promise<void>;
  changed?: () => Promise<void>;
  close: () => void;
};

export async function handleClick({ action, data }: Click, deps: ClickDependencies) {
  const url = safePath(data?.url, location.origin);
  if (!action) {
    const reportClick =
      typeof data?.token === 'string' && data.token.length > 0
        ? deps
            .fetch('/api/v1/notification-clicks', {
              method: 'POST',
              credentials: 'omit',
              redirect: 'error',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ token: data.token }),
            })
            .catch(() => undefined)
        : Promise.resolve();
    await Promise.all([deps.open(url).then(deps.close, () => undefined), reportClick]);
    return;
  }
  try {
    const response = await deps.fetch('/api/v1/notification-actions', {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: data?.token, action }),
    });
    const outcome = actionOutcome(response.ok ? await response.json() : null);
    if (outcome.kind === 'failed') throw new Error();
    if (outcome.kind !== 'open') await deps.changed?.();
    if (outcome.kind === 'open') await deps.open(safePath(outcome.url, location.origin));
    if (outcome.kind === 'stale')
      await deps.show(en.app.name, { body: en.push.stale, data: { url } });
    deps.close();
  } catch {
    await deps.show(en.app.name, {
      body: en.push.failure,
      data: { url },
    });
  }
}
