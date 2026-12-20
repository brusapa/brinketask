import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { LOGIN_BINDING_COOKIE, SESSION_COOKIE } from '../auth/cookies.js';
import { OidcProvider } from '../auth/oidc.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger } from '../logger.js';
import { WebPushProvider } from '../push/web-push-provider.js';
import { startFakeIdp, type FakeIdp, type FakeUser } from '../test/fake-idp.js';
import {
  createLoopbackTestOutboundPolicy,
  generateTestVapidConfig,
} from '../test/fake-push-provider.js';

const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';

const EXPECTED_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
    "img-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
    "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy':
    'accelerometer=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), ' +
    'fullscreen=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), ' +
    'midi=(), payment=(), picture-in-picture=(), serial=(), usb=()',
  'X-Frame-Options': 'DENY',
};

const alice: FakeUser = {
  sub: 'sec-headers-alice',
  email: 'alice@example.com',
  name: 'Alice Test',
  groups: ['brinketask'],
};
const bob: FakeUser = {
  sub: 'sec-headers-bob',
  email: 'bob@example.com',
  name: 'Bob Test',
  groups: [],
};

function assertSecurityHeaders(response: Response): void {
  for (const [name, value] of Object.entries(EXPECTED_SECURITY_HEADERS)) {
    expect(response.headers.get(name), `missing or mismatched ${name}`).toBe(value);
  }
  expect(response.headers.get('strict-transport-security')).toBeNull();
}

function cookieValue(response: Response, name: string): string | undefined {
  for (const header of response.headers.getSetCookie()) {
    const [pair = ''] = header.split(';');
    const index = pair.indexOf('=');
    if (pair.slice(0, index) === name) return pair.slice(index + 1);
  }
  return undefined;
}

describe.skipIf(!databaseUrl)('HTTP security headers (integration)', () => {
  const appSql = createSql(databaseUrl ?? '', { max: 5 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 2 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-sec-headers-int-'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>BrinkeTask</title>');
  writeFileSync(join(staticDir, 'sw.js'), '// worker');

  let idp: FakeIdp;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    await runMigrations(databaseUrl ?? '', migrationsFolder, logger);
    idp = await startFakeIdp();
  });

  afterAll(async () => {
    await idp.close();
    await sql.end({ timeout: 5 });
    await appSql.end({ timeout: 5 });
    rmSync(staticDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    idp.available = true;
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members, tags, tasks CASCADE`;
    const oidc = new OidcProvider(
      {
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        redirectUri: `${PUBLIC_URL}/auth/callback`,
        allowedGroup: 'brinketask',
      },
      logger,
    );
    const vapid = generateTestVapidConfig();
    const outboundPolicy = createLoopbackTestOutboundPolicy();
    const provider = new WebPushProvider({ vapid, outboundPolicy });
    app = createApp({
      logger,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.10',
        now: () => new Date(),
      },
      push: {
        vapidPublicKey: vapid.publicKey,
        provider,
        outboundPolicy,
      },
    });
  });

  it('sets security headers and Cache-Control: no-store across OIDC auth flows and error pages', async () => {
    // 1. IdP unavailable -> 503 HTML error page
    idp.available = false;
    const unavailable = await app.request('/auth/login');
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('content-type')).toContain('text/html');
    assertSecurityHeaders(unavailable);
    expect(unavailable.headers.get('cache-control')).toBe('no-store');
    idp.available = true;

    // 2. Invalid/missing state -> 400 HTML error page
    const badCallback = await app.request('/auth/callback?state=invalid&code=abc');
    expect(badCallback.status).toBe(400);
    expect(badCallback.headers.get('content-type')).toContain('text/html');
    assertSecurityHeaders(badCallback);
    expect(badCallback.headers.get('cache-control')).toBe('no-store');

    // 3. Denied user (bob) -> 302 login redirect, then 403 HTML error page
    const bobLogin = await app.request('/auth/login');
    expect(bobLogin.status).toBe(302);
    assertSecurityHeaders(bobLogin);
    expect(bobLogin.headers.get('cache-control')).toBe('no-store');
    const bobBinding = cookieValue(bobLogin, LOGIN_BINDING_COOKIE)!;
    const bobCallbackUrl = idp.authorize(bobLogin.headers.get('location')!, bob);
    const bobCallback = await app.request(bobCallbackUrl.pathname + bobCallbackUrl.search, {
      headers: { cookie: `${LOGIN_BINDING_COOKIE}=${bobBinding}` },
    });
    expect(bobCallback.status).toBe(403);
    expect(bobCallback.headers.get('content-type')).toContain('text/html');
    assertSecurityHeaders(bobCallback);
    expect(bobCallback.headers.get('cache-control')).toBe('no-store');

    // 4. Allowed user (alice) -> 302 login redirect, 302 callback redirect, 204 logout
    const aliceLogin = await app.request('/auth/login');
    expect(aliceLogin.status).toBe(302);
    assertSecurityHeaders(aliceLogin);
    expect(aliceLogin.headers.get('cache-control')).toBe('no-store');
    const aliceBinding = cookieValue(aliceLogin, LOGIN_BINDING_COOKIE)!;
    const aliceCallbackUrl = idp.authorize(aliceLogin.headers.get('location')!, alice);
    const aliceCallback = await app.request(aliceCallbackUrl.pathname + aliceCallbackUrl.search, {
      headers: { cookie: `${LOGIN_BINDING_COOKIE}=${aliceBinding}` },
    });
    expect(aliceCallback.status).toBe(302);
    assertSecurityHeaders(aliceCallback);
    expect(aliceCallback.headers.get('cache-control')).toBe('no-store');

    const sessionToken = cookieValue(aliceCallback, SESSION_COOKIE)!;
    const logout = await app.request('/auth/logout', {
      method: 'POST',
      headers: {
        origin: PUBLIC_URL,
        cookie: `${SESSION_COOKIE}=${sessionToken}`,
      },
    });
    expect(logout.status).toBe(204);
    assertSecurityHeaders(logout);
    expect(logout.headers.get('cache-control')).toBe('no-store');
  });

  it('sets security headers and Cache-Control: no-store on all authenticated user-data API JSON responses', async () => {
    const login = await app.request('/auth/login');
    const binding = cookieValue(login, LOGIN_BINDING_COOKIE)!;
    const callbackUrl = idp.authorize(login.headers.get('location')!, alice);
    const callback = await app.request(callbackUrl.pathname + callbackUrl.search, {
      headers: { cookie: `${LOGIN_BINDING_COOKIE}=${binding}` },
    });
    const sessionToken = cookieValue(callback, SESSION_COOKIE)!;
    const cookie = { cookie: `${SESSION_COOKIE}=${sessionToken}` };

    const apiPaths = [
      '/api/v1/me',
      '/api/v1/folders',
      '/api/v1/lists',
      '/api/v1/tags',
      '/api/v1/views/today',
      '/api/v1/views/tomorrow',
      '/api/v1/views/next7',
      '/api/v1/views/completed',
      '/api/v1/search?q=inbox',
      '/api/v1/push/config',
      '/api/v1/push/subscriptions',
      '/api/v1/notifications/report',
    ];

    for (const path of apiPaths) {
      const response = await app.request(path, { headers: cookie });
      expect(response.status, path).toBe(200);
      expect(response.headers.get('content-type'), path).toContain('application/json');
      assertSecurityHeaders(response);
      expect(response.headers.get('cache-control'), path).toBe('no-store');
    }

    // Also verify SPA, /sw.js, 400 validation error, and 404 responses on the same fully wired app.
    const spa = await app.request('/', { headers: cookie });
    expect(spa.status).toBe(200);
    assertSecurityHeaders(spa);
    expect(spa.headers.get('cache-control')).toBeNull();

    const sw = await app.request('/sw.js', { headers: cookie });
    expect(sw.status).toBe(200);
    assertSecurityHeaders(sw);
    expect(sw.headers.get('cache-control')).toBe('no-cache');

    const badSearch = await app.request('/api/v1/search?q=', { headers: cookie });
    expect(badSearch.status).toBe(400);
    assertSecurityHeaders(badSearch);
    expect(badSearch.headers.get('cache-control')).toBe('no-store');

    const notFound = await app.request('/api/v1/does-not-exist', { headers: cookie });
    expect(notFound.status).toBe(404);
    assertSecurityHeaders(notFound);
    expect(notFound.headers.get('cache-control')).toBe('no-store');
  });
});
