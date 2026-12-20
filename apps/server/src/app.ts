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
import { securityHeaders } from './http/security-headers.js';
import type { Logger } from './logger.js';
import { createOrgApiRoutes } from './org/routes.js';
import { createPushApiRoutes, type PushRoutesDeps } from './push/routes.js';
import type { SchedulerHealthProbe } from './scheduler/health.js';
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
  /** Optional scheduler health probe reported on `/healthz`. */
  checkScheduler?: SchedulerHealthProbe | undefined;
  /** `BRINKETASK_PUBLIC_URL`; every non-GET/HEAD request must come from its origin. */
  publicUrl?: string | undefined;
  /** Login and sessions. Without it every request is anonymous and login is unavailable. */
  auth?: Omit<AuthDeps, 'logger'> | undefined;
  /** Web Push delivery wiring; `undefined` reports unconfigured on `/push/config` and 503 on push endpoints. */
  push?: PushRoutesDeps['push'];
  /** Injected Temporal instant clock for task/reminder operations. Defaults to `auth.now` or `Temporal.Now.instant()`. */
  nowInstant?: InstantClock | undefined;
}

export function createApp({
  logger,
  staticDir,
  checkDatabase,
  checkScheduler,
  publicUrl,
  auth,
  push,
  nowInstant,
}: AppOptions) {
  const app = new Hono<AppEnv>();

  // Applied first so every response — SPA, API, auth, /sw.js, 403/404/500 — carries security headers.
  app.use(securityHeaders());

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

    if (!checkScheduler) {
      return c.json({ status: 'ok', checks: { database: { status: 'ok' } } });
    }

    try {
      const scheduler = await checkScheduler();
      if (scheduler.status === 'error') {
        logger.warn({ scheduler }, 'scheduler health check failed');
        return c.json({ status: 'error', checks: { database: { status: 'ok' }, scheduler } }, 503);
      }
      return c.json({ status: 'ok', checks: { database: { status: 'ok' }, scheduler } });
    } catch (error) {
      logger.warn({ err: error }, 'scheduler health check failed');
      return c.json(
        {
          status: 'error',
          checks: {
            database: { status: 'ok' },
            scheduler: { status: 'error', error: 'scheduler_check_failed' },
          },
        },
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
      weekStart: user.weekStart,
      dateFormat: user.dateFormat,
      timeFormat24h: user.timeFormat24h,
      defaultAlldayReminderTime: user.defaultAlldayReminderTime,
      theme: user.theme,
      version: user.version,
    } satisfies Me);
  });
  if (auth) {
    const taskClock: InstantClock = nowInstant ?? (() => dbTimestampToInstant(auth.now()));
    api.route('/', createOrgApiRoutes({ db: auth.db, now: taskClock }));
    api.route('/', createTaskApiRoutes({ db: auth.db, now: taskClock, logger }));
    api.route('/', createPushApiRoutes({ db: auth.db, now: taskClock, logger, push }));
  }
  api.all('*', (c) => c.json({ error: 'not_found' }, 404));
  app.route('/api/v1', api);
  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

  const indexFile = join(staticDir, 'index.html');
  if (existsSync(indexFile)) {
    for (const path of ['/sw.js', '/manifest.webmanifest', '/favicon.svg', '/icons/*']) {
      app.use(path, async (c, next) => {
        c.header('Cache-Control', 'no-cache');
        await next();
      });
    }
    app.use('*', serveStatic({ root: staticDir }));
    // SPA fallback: client-side routes are resolved by the web app.
    app.get('*', serveStatic({ root: staticDir, path: 'index.html' }));
  } else {
    logger.warn({ staticDir }, 'web assets not found; the SPA will not be served');
  }

  return app;
}
