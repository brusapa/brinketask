import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { version } from '@brinketask/core';
import { pino } from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { DatabaseTimeoutError } from './db/client.js';
import { createLogger } from './logger.js';

const logger = createLogger('silent');
const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-web-'));
writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>BrinkeTask</title>');
writeFileSync(join(staticDir, 'app.js'), 'console.log("app")');
writeFileSync(join(staticDir, 'sw.js'), '// worker');
mkdirSync(join(staticDir, 'icons'));
writeFileSync(join(staticDir, 'icons', 'regular-192.png'), '');
writeFileSync(join(staticDir, 'manifest.webmanifest'), '{}');
afterAll(() => rmSync(staticDir, { recursive: true, force: true }));

const healthyApp = createApp({ logger, staticDir, checkDatabase: () => Promise.resolve() });

describe('server routes', () => {
  it('GET /livez answers ok', async () => {
    const response = await healthyApp.request('/livez');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('GET /healthz answers 200 when the database is reachable', async () => {
    const response = await healthyApp.request('/healthz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok' } },
    });
  });

  it('GET /healthz answers 503 with a stable code and logs the database error', async () => {
    const secret = 'password authentication failed for user "s3cret-role" at db.internal.test';
    const lines: string[] = [];
    const capturingLogger = pino({ level: 'warn' }, { write: (line: string) => lines.push(line) });
    const app = createApp({
      logger: capturingLogger,
      staticDir,
      checkDatabase: () => Promise.reject(new Error(secret)),
    });
    const response = await app.request('/healthz');
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).not.toContain('s3cret-role');
    expect(body).not.toContain('db.internal.test');
    expect(JSON.parse(body)).toEqual({
      status: 'error',
      checks: { database: { status: 'error', error: 'database_unreachable' } },
    });
    // The full error is kept for the operator.
    expect(lines.join('')).toContain('s3cret-role');
  });

  it('GET /healthz reports a timeout as such', async () => {
    const app = createApp({
      logger,
      staticDir,
      checkDatabase: () =>
        Promise.reject(new DatabaseTimeoutError('took too long at db.internal.test')),
    });
    const response = await app.request('/healthz');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: 'error',
      checks: { database: { status: 'error', error: 'timeout' } },
    });
  });

  it('GET /api/v1/meta returns name and version', async () => {
    const response = await healthyApp.request('/api/v1/meta');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: 'BrinkeTask', version });
  });

  it('unknown API routes return a JSON 404 instead of the SPA', async () => {
    const response = await healthyApp.request('/api/v1/unknown');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });

  it('serves the root worker as revalidated JavaScript', async () => {
    const response = await healthyApp.request('/sw.js');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('content-type')).toContain('javascript');
    expect(await response.text()).toBe('// worker');
  });

  it.each([
    ['/manifest.webmanifest', 'application/manifest+json'],
    ['/icons/regular-192.png', 'image/png'],
  ])('revalidates %s with its declared content type', async (path, type) => {
    const response = await healthyApp.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('content-type')).toContain(type);
  });

  it('serves static files', async () => {
    const response = await healthyApp.request('/app.js');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('console.log');
  });

  it('falls back to index.html for client-side routes', async () => {
    for (const path of ['/', '/lists/inbox']) {
      const response = await healthyApp.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/html');
      expect(await response.text()).toContain('<title>BrinkeTask</title>');
    }
  });

  it('GET /api/v1/me answers 401 without a session', async () => {
    const response = await healthyApp.request('/api/v1/me');
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthenticated' });
  });

  it('GET /auth/login answers 503 when login is not set up', async () => {
    const response = await healthyApp.request('/auth/login');
    expect(response.status).toBe(503);
  });
});

describe('CSRF (Origin check)', () => {
  const app = createApp({
    logger,
    staticDir,
    checkDatabase: () => Promise.resolve(),
    publicUrl: 'https://tasks.example.com',
  });

  it('rejects mutating requests without an Origin header', async () => {
    const response = await app.request('/auth/logout', { method: 'POST' });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'invalid_origin' });
  });

  it('rejects mutating requests from another origin', async () => {
    for (const origin of ['https://evil.example', 'http://tasks.example.com', 'null']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
        const response = await app.request('/api/v1/meta', { method, headers: { origin } });
        expect(response.status).toBe(403);
      }
    }
  });

  it('lets same-origin mutating requests through', async () => {
    const response = await app.request('/api/v1/unknown', {
      method: 'POST',
      headers: { origin: 'https://tasks.example.com' },
    });
    expect(response.status).toBe(404);
  });

  it('does not check GET and HEAD', async () => {
    expect((await app.request('/api/v1/meta')).status).toBe(200);
    expect((await app.request('/api/v1/meta', { method: 'HEAD' })).status).toBe(200);
  });

  it('rejects every mutating request when no public URL is configured', async () => {
    const response = await healthyApp.request('/auth/logout', {
      method: 'POST',
      headers: { origin: 'http://localhost' },
    });
    expect(response.status).toBe(403);
  });

  it('allows POST /api/v1/notification-actions without Origin but rejects a foreign Origin', async () => {
    const foreign = await app.request('/api/v1/notification-actions', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'x', action: 'complete' }),
    });
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: 'invalid_origin' });

    // Without auth/db mounted in this unit test app, reaching 404 proves the Origin middleware passed.
    const noOrigin = await app.request('/api/v1/notification-actions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'x', action: 'complete' }),
    });
    expect(noOrigin.status).toBe(404);
  });
});

describe('/healthz scheduler states', () => {
  it('returns 200 when scheduler is ok, disabled, or unconfigured', async () => {
    const okApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: () => Promise.resolve({ status: 'ok', lastTickAt: '2026-06-01T10:00:00Z' }),
    });
    const okRes = await okApp.request('/healthz');
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      status: 'ok',
      checks: {
        database: { status: 'ok' },
        scheduler: { status: 'ok', lastTickAt: '2026-06-01T10:00:00Z' },
      },
    });

    const disabledApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: () => Promise.resolve({ status: 'disabled' }),
    });
    const disabledRes = await disabledApp.request('/healthz');
    expect(disabledRes.status).toBe(200);
    expect(await disabledRes.json()).toEqual({
      status: 'ok',
      checks: { database: { status: 'ok' }, scheduler: { status: 'disabled' } },
    });

    const unconfiguredApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: () =>
        Promise.resolve({ status: 'unconfigured', reason: 'push_not_configured' }),
    });
    const unconfiguredRes = await unconfiguredApp.request('/healthz');
    expect(unconfiguredRes.status).toBe(200);
    expect(await unconfiguredRes.json()).toEqual({
      status: 'ok',
      checks: {
        database: { status: 'ok' },
        scheduler: { status: 'unconfigured', reason: 'push_not_configured' },
      },
    });
  });

  it('returns 503 when scheduler reports stalled or overdue_jobs, while /livez stays 200', async () => {
    const stalledApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: () =>
        Promise.resolve({
          status: 'error',
          error: 'scheduler_stalled',
          secondsSinceLastTick: 75,
        }),
    });
    expect((await stalledApp.request('/livez')).status).toBe(200);
    const stalledRes = await stalledApp.request('/healthz');
    expect(stalledRes.status).toBe(503);
    expect(await stalledRes.json()).toEqual({
      status: 'error',
      checks: {
        database: { status: 'ok' },
        scheduler: { status: 'error', error: 'scheduler_stalled', secondsSinceLastTick: 75 },
      },
    });

    const overdueApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      checkScheduler: () =>
        Promise.resolve({
          status: 'error',
          error: 'overdue_jobs',
          oldestOverdueSeconds: 180,
        }),
    });
    const overdueRes = await overdueApp.request('/healthz');
    expect(overdueRes.status).toBe(503);
    expect(await overdueRes.json()).toEqual({
      status: 'error',
      checks: {
        database: { status: 'ok' },
        scheduler: { status: 'error', error: 'overdue_jobs', oldestOverdueSeconds: 180 },
      },
    });
  });
});
