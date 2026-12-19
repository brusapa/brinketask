import type { MiddlewareHandler } from 'hono';
import type { Logger } from '../logger.js';

const SAFE_METHODS = new Set(['GET', 'HEAD']);

/**
 * Cookie-free endpoints authenticated by a single-use bearer/action token rather than a session
 * cookie: an absent `Origin` header is allowed (e.g. Service Worker fetches without Origin), while
 * any present `Origin` header must still match `BRINKETASK_PUBLIC_URL`.
 */
const OPTIONAL_ORIGIN_PATHS = new Set([
  '/api/v1/notification-actions',
  '/api/v1/notification-clicks',
]);

/**
 * CSRF protection: every request other than GET/HEAD must carry an `Origin` header equal to the
 * origin of `BRINKETASK_PUBLIC_URL`. Without a public URL, every such request is rejected.
 */
export function requireSameOrigin(
  publicUrl: string | undefined,
  logger: Logger,
): MiddlewareHandler {
  const expected = publicUrl === undefined ? undefined : new URL(publicUrl).origin;
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method)) return next();
    const origin = c.req.header('origin');
    if (origin === undefined && OPTIONAL_ORIGIN_PATHS.has(c.req.path)) {
      return next();
    }
    if (expected === undefined || origin !== expected) {
      logger.info(
        { method: c.req.method, path: c.req.path, origin: origin ?? null },
        'rejected a request with a missing or foreign Origin',
      );
      return c.json({ error: 'invalid_origin' }, 403);
    }
    return next();
  };
}
