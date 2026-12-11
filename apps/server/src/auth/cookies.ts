import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { CookieOptions } from 'hono/utils/cookie';

/** Session cookie: an opaque random token; the server stores only its hash. */
export const SESSION_COOKIE = '__Host-brinketask-session';
/** Transient cookie binding an OIDC login (its `state`) to the browser that started it. */
export const LOGIN_BINDING_COOKIE = '__Host-brinketask-login';

/** Lifetime of the login binding cookie and of a pending login state: 10 minutes. */
export const LOGIN_STATE_TTL_SECONDS = 600;

/**
 * Attributes shared by every cookie: the `__Host-` prefix requires Secure, Path=/ and no Domain.
 * `Secure` also holds behind a TLS-terminating proxy and on http://localhost, which browsers
 * treat as a secure context.
 */
export const baseCookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'Lax',
  path: '/',
} as const satisfies CookieOptions;

export function setSessionCookie(c: Context, token: string, maxAgeSeconds: number): void {
  setCookie(c, SESSION_COOKIE, token, {
    ...baseCookieOptions,
    maxAge: Math.max(0, Math.floor(maxAgeSeconds)),
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, baseCookieOptions);
}

export function getSessionCookie(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

export function setLoginBindingCookie(c: Context, value: string): void {
  setCookie(c, LOGIN_BINDING_COOKIE, value, {
    ...baseCookieOptions,
    maxAge: LOGIN_STATE_TTL_SECONDS,
  });
}

export function clearLoginBindingCookie(c: Context): void {
  deleteCookie(c, LOGIN_BINDING_COOKIE, baseCookieOptions);
}

export function getLoginBindingCookie(c: Context): string | undefined {
  return getCookie(c, LOGIN_BINDING_COOKIE);
}
