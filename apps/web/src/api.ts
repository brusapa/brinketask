import { meResponseSchema, metaSchema, type Me, type Meta } from '@brinketask/core';

export async function fetchMeta(signal?: AbortSignal): Promise<Meta> {
  const response = await fetch('/api/v1/meta', {
    headers: { accept: 'application/json' },
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(`GET /api/v1/meta failed with ${response.status}`);
  return metaSchema.parse(await response.json());
}

/** The signed-in user's profile, or `null` when there is no valid session (401). */
export async function fetchMe(signal?: AbortSignal): Promise<Me | null> {
  const response = await fetch('/api/v1/me', {
    headers: { accept: 'application/json' },
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  if (response.status === 401) return null;
  if (!response.ok) throw new Error(`GET /api/v1/me failed with ${response.status}`);
  return meResponseSchema.parse(await response.json());
}

/** Ends the session. The browser sends the Origin header the server checks (CSRF). */
export async function logout(): Promise<void> {
  const response = await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  if (!response.ok) throw new Error(`POST /auth/logout failed with ${response.status}`);
}

/** URL that starts the OIDC login and comes back to `path` afterwards. */
export function loginUrl(path: string): string {
  return path === '/' ? '/auth/login' : `/auth/login?redirect_to=${encodeURIComponent(path)}`;
}
