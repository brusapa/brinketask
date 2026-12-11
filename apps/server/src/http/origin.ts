import type { MiddlewareHandler } from 'hono';
import type { Logger } from '../logger.js';

const SAFE_METHODS = new Set(['GET', 'HEAD']);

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
