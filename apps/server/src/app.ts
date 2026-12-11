import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { version, type Me, type Meta } from '@brinketask/core';
import { Hono } from 'hono';
import { sessionMiddleware } from './auth/middleware.js';
import { createAuthRoutes, type AuthDeps } from './auth/routes.js';
import { DatabaseTimeoutError } from './db/client.js';
import { summarizeError } from './db/errors.js';
import type { AppEnv } from './http/env.js';
import { requireSameOrigin } from './http/origin.js';
import type { Logger } from './logger.js';
import { dbTimestampToInstant, type InstantClock } from './tasks/clock.js';
import { ApiError } from './tasks/errors.js';
import { createTaskApiRoutes } from './tasks/routes.js';

export interface AppOptions {
  logger: Logger;
  /** Directory with the built SPA (must contain `index.html`). */
  staticDir: string;
  /**
   * Throws if the database is not reachable; a {@link DatabaseTimeoutError} means it did not answer
   * in time.
   */
  checkDatabase: () => Promise<void>;
  /** `BRINKETASK_PUBLIC_URL`; every non-GET/HEAD request must come from its origin. */
  publicUrl?: string | undefined;
  /** Login and sessions. Without it every request is anonymous and login is unavailable. */
  auth?: Omit<AuthDeps, 'logger'> | undefined;
  /** Injected Temporal instant clock for task/reminder operations. Defaults to `auth.now` or `Temporal.Now.instant()`. */
  nowInstant?: InstantClock | undefined;
}

export function createApp({
  logger,
  staticDir,
  checkDatabase,
  publicUrl,
  auth,
  nowInstant,
}: AppOptions) {
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    const start = performance.now();
    await next();
    logger.info(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        durationMs: Math.round(performance.now() - start),
      },
      'request',
    );
  });

  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: error.code, ...error.details }, error.status);
    }
    // Never the raw error: a database error message carries the query parameters (login state,
    // PKCE verifier, token hashes...). Database failures are reduced to operation + code.
    logger.error(
      { error: summarizeError(error), method: c.req.method, path: c.req.path },
      'unhandled error',
    );
    return c.json({ error: 'internal_error' }, 500);
  });

  // CSRF: applies to every route, including /auth/logout.
  app.use(requireSameOrigin(publicUrl, logger));

  app.get('/livez', (c) => c.json({ status: 'ok' }));

  app.get('/healthz', async (c) => {
    try {
      await checkDatabase();
      return c.json({ status: 'ok', checks: { database: { status: 'ok' } } });
    } catch (error) {
      // The driver error can reveal hosts, roles or network details: it goes to the log only, and
      // clients get a stable code.
      logger.warn({ err: error }, 'health check failed');
      const code = error instanceof DatabaseTimeoutError ? 'timeout' : 'database_unreachable';
      return c.json(
        { status: 'error', checks: { database: { status: 'error', error: code } } },
        503,
      );
    }
  });

  const resolveSession = sessionMiddleware(
    auth?.db,
    auth?.now ?? (() => new Date()),
    auth?.sessionPolicy,
  );
  // Only the API resolves (and may bump) sessions. The /auth/* routes read the cookies they need
  // directly: a login callback, even a denied one, must not record activity on another session.
  app.use('/api/*', resolveSession);

  if (auth) {
    app.route('/auth', createAuthRoutes({ ...auth, logger }));
  } else {
    app.all('/auth/*', (c) => c.json({ error: 'login_unavailable' }, 503));
  }

  const api = new Hono<AppEnv>();
  api.get('/meta', (c) => c.json({ name: 'BrinkeTask', version } satisfies Meta));
  api.get('/me', (c) => {
    c.header('Cache-Control', 'no-store');
    const session = c.get('session');
    if (!session) return c.json({ error: 'unauthenticated' }, 401);
    const { user } = session;
    return c.json({
      id: user.id,
      displayName: user.displayName,
      email: user.email,
      timeZone: user.timeZone,
      locale: user.locale,
    } satisfies Me);
  });
  if (auth) {
    const taskClock: InstantClock =
      nowInstant ??
      (auth.now ? () => dbTimestampToInstant(auth.now!()) : () => Temporal.Now.instant());
    api.route('/', createTaskApiRoutes({ db: auth.db, now: taskClock }));
  }
  api.all('*', (c) => c.json({ error: 'not_found' }, 404));
  app.route('/api/v1', api);
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  const indexFile = join(staticDir, 'index.html');
  if (existsSync(indexFile)) {
    app.use('*', serveStatic({ root: staticDir }));
    // SPA fallback: client-side routes are resolved by the web app.
    app.get('*', serveStatic({ root: staticDir, path: 'index.html' }));
  } else {
    logger.warn({ staticDir }, 'web assets not found; the SPA will not be served');
  }

  return app;
}
