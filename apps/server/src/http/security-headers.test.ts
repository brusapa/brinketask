import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { Db } from '../db/client.js';
import { createLogger } from '../logger.js';
import {
  CONTENT_SECURITY_POLICY,
  PERMISSIONS_POLICY,
  SECURITY_HEADERS,
} from './security-headers.js';

const logger = createLogger('silent');
const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-sec-headers-'));
const emptyStaticDir = mkdtempSync(join(tmpdir(), 'brinketask-sec-headers-empty-'));
writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>BrinkeTask</title>');
writeFileSync(join(staticDir, 'app.js'), 'console.log("app")');
writeFileSync(join(staticDir, 'sw.js'), '// worker');

afterAll(() => {
  rmSync(staticDir, { recursive: true, force: true });
  rmSync(emptyStaticDir, { recursive: true, force: true });
});

const EXPECTED_CSP_DIRECTIVES: Readonly<Record<string, string>> = {
  'default-src': "'self'",
  'script-src': "'self'",
  'style-src': "'self' 'unsafe-inline'",
  'img-src': "'self' data:",
  'connect-src': "'self'",
  'worker-src': "'self'",
  'manifest-src': "'self'",
  'frame-ancestors': "'none'",
  'base-uri': "'none'",
  'form-action': "'self'",
  'object-src': "'none'",
};

const EXPECTED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

const EXPECTED_DISABLED_PERMISSIONS = [
  'accelerometer',
  'autoplay',
  'camera',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'geolocation',
  'gyroscope',
  'hid',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'picture-in-picture',
  'serial',
  'usb',
] as const;

const EXPECTED_PERMISSIONS_POLICY =
  'accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), ' +
  'fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), ' +
  'midi=(), payment=(), picture-in-picture=(), serial=(), usb=()';

const EXPECTED_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': EXPECTED_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': EXPECTED_PERMISSIONS_POLICY,
  'X-Frame-Options': 'DENY',
};

function parseCspStrict(header: string): Map<string, string> {
  const directives = new Map<string, string>();
  for (const rawPart of header.split(';')) {
    const trimmed = rawPart.trim();
    expect(trimmed, 'empty CSP directive').not.toBe('');
    const space = trimmed.indexOf(' ');
    const name = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
    const value = space === -1 ? '' : trimmed.slice(space + 1).trim();
    expect(directives.has(name), `duplicate CSP directive: ${name}`).toBe(false);
    directives.set(name, value);
  }
  return directives;
}

function parsePermissionsPolicyStrict(header: string): Map<string, string> {
  const features = new Map<string, string>();
  for (const rawPart of header.split(',')) {
    const trimmed = rawPart.trim();
    expect(trimmed, 'empty Permissions-Policy entry').not.toBe('');
    const eq = trimmed.indexOf('=');
    expect(eq, `malformed Permissions-Policy entry: ${trimmed}`).toBeGreaterThan(0);
    const name = trimmed.slice(0, eq).trim().toLowerCase();
    const allowlist = trimmed.slice(eq + 1).trim();
    expect(features.has(name), `duplicate Permissions-Policy feature: ${name}`).toBe(false);
    features.set(name, allowlist);
  }
  return features;
}

function assertSecurityHeaders(response: Response): void {
  for (const [name, value] of Object.entries(EXPECTED_SECURITY_HEADERS)) {
    expect(response.headers.get(name), `missing or mismatched ${name}`).toBe(value);
  }
  expect(response.headers.get('strict-transport-security')).toBeNull();
}

describe('security headers policy', () => {
  it('pins the exact complete CSP without duplicates, unsafe-eval, script unsafe-inline, or nonces', () => {
    expect(CONTENT_SECURITY_POLICY).toBe(EXPECTED_CSP);
    const directives = parseCspStrict(CONTENT_SECURITY_POLICY);
    expect(Object.fromEntries(directives)).toEqual(EXPECTED_CSP_DIRECTIVES);
    expect(directives.size).toBe(Object.keys(EXPECTED_CSP_DIRECTIVES).length);
    expect(CONTENT_SECURITY_POLICY).not.toContain('unsafe-eval');
    expect(CONTENT_SECURITY_POLICY).not.toContain('nonce-');
  });

  it('rejects duplicate CSP and Permissions-Policy directives in the strict parsers', () => {
    expect(() => parseCspStrict("default-src 'self'; default-src 'none'")).toThrow();
    expect(() => parsePermissionsPolicyStrict('camera=(), camera=()')).toThrow();
  });

  it('pins the exact complete Permissions-Policy and header map, and omits HSTS', () => {
    expect(PERMISSIONS_POLICY).toBe(EXPECTED_PERMISSIONS_POLICY);
    const features = parsePermissionsPolicyStrict(PERMISSIONS_POLICY);
    expect(Object.fromEntries(features)).toEqual(
      Object.fromEntries(EXPECTED_DISABLED_PERMISSIONS.map((name) => [name, '()'])),
    );
    expect(features.size).toBe(EXPECTED_DISABLED_PERMISSIONS.length);
    expect(SECURITY_HEADERS).toEqual(EXPECTED_SECURITY_HEADERS);
    expect(Object.keys(SECURITY_HEADERS).map((k) => k.toLowerCase())).not.toContain(
      'strict-transport-security',
    );
  });
});

describe('securityHeaders middleware on createApp', () => {
  const publicUrl = 'https://tasks.example.com';
  const app = createApp({
    logger,
    staticDir,
    checkDatabase: () => Promise.resolve(),
    publicUrl,
  });

  it('sets security headers on SPA HTML, client-side routes, and static assets without forcing no-store', async () => {
    for (const path of ['/', '/lists/inbox', '/app.js']) {
      const response = await app.request(path);
      expect(response.status).toBe(200);
      assertSecurityHeaders(response);
      expect(response.headers.get('cache-control')).toBeNull();
    }
  });

  it('sets security headers on /sw.js while preserving Cache-Control: no-cache', async () => {
    const response = await app.request('/sw.js');
    expect(response.status).toBe(200);
    assertSecurityHeaders(response);
    expect(response.headers.get('cache-control')).toBe('no-cache');
  });

  it('sets security headers and Cache-Control: no-store on API, auth, and CSRF error responses', async () => {
    const cases: { path: string; init?: RequestInit; status: number }[] = [
      { path: '/api/v1/meta', status: 200 },
      { path: '/api/v1/me', status: 401 },
      { path: '/api/v1/unknown', status: 404 },
      { path: '/api/unknown', status: 404 },
      { path: '/auth/login', status: 503 },
      { path: '/auth/logout', init: { method: 'POST' }, status: 403 },
      {
        path: '/api/v1/tasks',
        init: { method: 'POST', headers: { origin: 'https://evil.example' } },
        status: 403,
      },
    ];
    for (const testCase of cases) {
      const response = await app.request(testCase.path, testCase.init);
      expect(response.status, testCase.path).toBe(testCase.status);
      assertSecurityHeaders(response);
      expect(response.headers.get('cache-control'), testCase.path).toBe('no-store');
    }
  });

  it('sets security headers on health endpoints and non-API 404 responses', async () => {
    const livez = await app.request('/livez');
    expect(livez.status).toBe(200);
    assertSecurityHeaders(livez);

    const healthz = await app.request('/healthz');
    expect(healthz.status).toBe(200);
    assertSecurityHeaders(healthz);

    const unhealthyApp = createApp({
      logger,
      staticDir: emptyStaticDir,
      checkDatabase: () => Promise.reject(new Error('db down')),
      publicUrl,
    });
    const unhealthy = await unhealthyApp.request('/healthz');
    expect(unhealthy.status).toBe(503);
    assertSecurityHeaders(unhealthy);

    const missingPage = await unhealthyApp.request('/does-not-exist');
    expect(missingPage.status).toBe(404);
    assertSecurityHeaders(missingPage);

    const postMissing = await app.request('/does-not-exist', {
      method: 'POST',
      headers: { origin: publicUrl },
    });
    expect(postMissing.status).toBe(404);
    assertSecurityHeaders(postMissing);
  });

  it('sets security headers on unhandled 500 error responses (API and non-API)', async () => {
    // A DB stub whose select() throws exercises Hono's app.onError -> 500 internal_error path
    // during /api/* session resolution.
    const failingDb = {
      select() {
        throw new Error('simulated database failure');
      },
    } as unknown as Db;

    const apiErrorApp = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl,
      auth: {
        db: failingDb,
        oidc: undefined,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.10',
        now: () => new Date('2026-06-15T12:00:00Z'),
      },
    });

    const api500 = await apiErrorApp.request('/api/v1/me', {
      headers: { cookie: `__Host-brinketask-session=${'a'.repeat(43)}` },
    });
    expect(api500.status).toBe(500);
    expect(await api500.json()).toEqual({ error: 'internal_error' });
    assertSecurityHeaders(api500);
    expect(api500.headers.get('cache-control')).toBe('no-store');

    const route500App = createApp({
      logger,
      staticDir: emptyStaticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl,
    });
    route500App.get('/boom', () => {
      throw new Error('simulated unhandled route error');
    });
    const nonApi500 = await route500App.request('/boom');
    expect(nonApi500.status).toBe(500);
    expect(await nonApi500.json()).toEqual({ error: 'internal_error' });
    assertSecurityHeaders(nonApi500);
  });
});
