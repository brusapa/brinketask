import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { version } from '@brinketask/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { createLogger } from './logger.js';

const logger = createLogger('silent');
const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-web-'));
writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>BrinkeTask</title>');
writeFileSync(join(staticDir, 'app.js'), 'console.log("app")');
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

  it('GET /healthz answers 503 with detail when the database is down', async () => {
    const app = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.reject(new Error('connection refused')),
    });
    const response = await app.request('/healthz');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: 'error',
      checks: { database: { status: 'error', error: 'connection refused' } },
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
});
