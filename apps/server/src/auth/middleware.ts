import type { MiddlewareHandler } from 'hono';
import type { Db } from '../db/client.js';
import type { AppEnv } from '../http/env.js';
import { getSessionCookie } from './cookies.js';
import type { SessionPolicy } from './expiry.js';
import { resolveSession } from './sessions.js';

/**
 * Resolves the session cookie to a user and stores it as `c.var.session` (`null` = anonymous).
 * Expired sessions are treated as anonymous. This is where a future `Authorization: Bearer`
 * (personal access token) scheme would be checked as an alternative to the cookie.
 */
export function sessionMiddleware(
  db: Db | undefined,
  now: () => Date,
  policy?: SessionPolicy,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const token = getSessionCookie(c);
    c.set(
      'session',
      db && token !== undefined ? await resolveSession(db, token, now(), policy) : null,
    );
    await next();
  };
}
