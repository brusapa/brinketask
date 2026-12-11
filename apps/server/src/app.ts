import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { version, type Meta } from '@brinketask/core';
import { Hono } from 'hono';
import { DatabaseTimeoutError } from './db/client.js';
import type { Logger } from './logger.js';

export interface AppOptions {
  logger: Logger;
  /** Directory with the built SPA (must contain `index.html`). */
  staticDir: string;
  /**
   * Throws if the database is not reachable; a {@link DatabaseTimeoutError} means it did not answer
   * in time.
   */
  checkDatabase: () => Promise<void>;
}

export function createApp({ logger, staticDir, checkDatabase }: AppOptions) {
  const app = new Hono();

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
    logger.error({ err: error, path: c.req.path }, 'unhandled error');
    return c.json({ error: 'internal_error' }, 500);
  });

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

  const api = new Hono();
  api.get('/meta', (c) => c.json({ name: 'BrinkeTask', version } satisfies Meta));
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
