import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { meSchema } from '@brinketask/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { migrationsFolder } from '../config.js';
import { createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createLogger, type Logger } from '../logger.js';
import { captureLogger } from '../test/capture-logger.js';
import {
  startFakeIdp,
  type FakeIdp,
  type FakeUser,
  type IdTokenOverrides,
} from '../test/fake-idp.js';
import { LOGIN_BINDING_COOKIE, SESSION_COOKIE } from './cookies.js';
import { OidcProvider } from './oidc.js';
import { purgeExpired } from './purge.js';
import { resolveSession } from './sessions.js';
import { hashToken } from './tokens.js';

/**
 * Login flow against a real Postgres (BRINKETASK_TEST_DATABASE_URL, as the other integration
 * tests) and the in-process fake identity provider. Skipped without a database.
 */
const databaseUrl = process.env.BRINKETASK_TEST_DATABASE_URL;
const logger = createLogger(process.env.TEST_LOG_LEVEL ?? 'silent');
const PUBLIC_URL = 'http://localhost:8080';
const ORIGIN = { origin: PUBLIC_URL };
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const alice: FakeUser = {
  sub: 'alice-sub',
  email: 'alice@example.com',
  name: 'Alice Test',
  groups: ['brinketask', 'other'],
};
const bob: FakeUser = { sub: 'bob-sub', email: 'bob@example.com', name: 'Bob Test', groups: [] };

describe.skipIf(!databaseUrl)('OIDC login (integration)', () => {
  // Drizzle changes the type parsers of the client it wraps (timestamps become strings), so the
  // assertions use a separate client.
  const appSql = createSql(databaseUrl ?? '', { max: 5 });
  const db = createDb(appSql);
  const sql = createSql(databaseUrl ?? '', { max: 2 });
  const staticDir = mkdtempSync(join(tmpdir(), 'brinketask-web-'));
  let idp: FakeIdp;
  let clockOffset = 0;
  const now = () => new Date(Date.now() + clockOffset);
  let app: ReturnType<typeof createApp>;

  function buildApp(log: Logger = logger) {
    const oidc = new OidcProvider(
      {
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        redirectUri: `${PUBLIC_URL}/auth/callback`,
        allowedGroup: 'brinketask',
      },
      log,
    );
    return createApp({
      logger: log,
      staticDir,
      checkDatabase: () => Promise.resolve(),
      publicUrl: PUBLIC_URL,
      auth: {
        db,
        oidc,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.10',
        now,
      },
    });
  }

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
    clockOffset = 0;
    idp.available = true;
    idp.metadataOverrides = {};
    await sql`TRUNCATE users, sessions, oidc_login_states, folders, lists, list_members CASCADE`;
    app = buildApp();
  });

  afterEach(() => {
    clockOffset = 0;
  });

  function cookieValue(response: Response, name: string): string | undefined {
    for (const header of response.headers.getSetCookie()) {
      const [pair = ''] = header.split(';');
      const index = pair.indexOf('=');
      if (pair.slice(0, index) === name) return pair.slice(index + 1);
    }
    return undefined;
  }

  /** GET /auth/login → { authorization URL, binding cookie }. */
  async function startLogin(redirectTo?: string) {
    const query = redirectTo === undefined ? '' : `?redirect_to=${encodeURIComponent(redirectTo)}`;
    const response = await app.request(`/auth/login${query}`);
    expect(response.status).toBe(302);
    const binding = cookieValue(response, LOGIN_BINDING_COOKIE);
    expect(binding).toBeDefined();
    return { authorizationUrl: response.headers.get('location') ?? '', binding: binding ?? '' };
  }

  async function callback(callbackUrl: URL, cookies: Record<string, string | undefined>) {
    const cookie = Object.entries(cookies)
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
    return app.request(`${callbackUrl.pathname}${callbackUrl.search}`, {
      headers: { ...(cookie ? { cookie } : {}), 'user-agent': 'vitest' },
    });
  }

  /** The whole browser flow: login → identity provider → callback. */
  async function login(
    user: FakeUser,
    options: {
      overrides?: IdTokenOverrides;
      sessionToken?: string | undefined;
      redirectTo?: string;
    } = {},
  ) {
    const { authorizationUrl, binding } = await startLogin(options.redirectTo);
    const callbackUrl = idp.authorize(authorizationUrl, user, options.overrides);
    const response = await callback(callbackUrl, {
      [LOGIN_BINDING_COOKIE]: binding,
      [SESSION_COOKIE]: options.sessionToken,
    });
    return { response, sessionToken: cookieValue(response, SESSION_COOKIE), callbackUrl, binding };
  }

  function me(sessionToken: string | undefined) {
    return app.request('/api/v1/me', {
      headers: sessionToken ? { cookie: `${SESSION_COOKIE}=${sessionToken}` } : {},
    });
  }

  async function counts() {
    const [row] = await sql<
      { users: number; sessions: number; lists: number; inboxes: number; members: number }[]
    >`
      SELECT (SELECT count(*)::int FROM users) AS users,
             (SELECT count(*)::int FROM sessions) AS sessions,
             (SELECT count(*)::int FROM lists) AS lists,
             (SELECT count(*)::int FROM lists WHERE kind = 'inbox') AS inboxes,
             (SELECT count(*)::int FROM list_members) AS members
    `;
    return row;
  }

  describe('GET /auth/login', () => {
    it('stores state, nonce and PKCE verifier bound to the browser and redirects to the IdP', async () => {
      const { authorizationUrl, binding } = await startLogin('/lists/inbox?x=1');
      const url = new URL(authorizationUrl);
      expect(`${url.origin}${url.pathname}`).toBe(`${idp.issuer}/authorize`);
      expect(url.searchParams.get('scope')).toBe('openid profile email groups');
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.get('redirect_uri')).toBe(`${PUBLIC_URL}/auth/callback`);
      const state = url.searchParams.get('state') ?? '';
      const rows = await sql`SELECT * FROM oidc_login_states`;
      expect(rows).toHaveLength(1);
      const row = rows[0] ?? {};
      expect(row.state).toBe(state);
      expect(row.nonce).toBe(url.searchParams.get('nonce'));
      expect(row.browser_binding_hash).toBe(hashToken(binding));
      expect(row.redirect_to).toBe('/lists/inbox?x=1');
      const ttl = (row.expires_at as Date).getTime() - Date.now();
      expect(ttl).toBeGreaterThan(9 * MINUTE);
      expect(ttl).toBeLessThanOrEqual(10 * MINUTE);
    });

    it('replaces an unsafe redirect_to with /', async () => {
      await startLogin('//evil.example/');
      const [row] = await sql`SELECT redirect_to FROM oidc_login_states`;
      expect(row?.redirect_to).toBe('/');
    });

    it('answers 503 while the IdP is down and retries discovery on the next login', async () => {
      idp.available = false;
      const down = await app.request('/auth/login');
      expect(down.status).toBe(503);
      expect(await down.text()).toContain('temporarily unavailable');
      idp.available = true;
      const before = idp.discoveryRequests;
      expect((await app.request('/auth/login')).status).toBe(302);
      expect((await app.request('/auth/login')).status).toBe(302);
      expect(idp.discoveryRequests).toBe(before + 1); // cached after the first success
    });

    it.each([
      ['token_endpoint', 'http://idp.example/token'],
      ['authorization_endpoint', 'http://idp.example/authorize'],
      ['userinfo_endpoint', 'http://192.0.2.1/userinfo'],
      ['jwks_uri', 'http://idp.example/jwks'],
    ])(
      'refuses a loopback discovery document advertising a remote http %s (503, logged)',
      async (endpoint, url) => {
        idp.metadataOverrides = { [endpoint]: url };
        const captured = captureLogger();
        app = buildApp(captured.logger);
        const response = await app.request('/auth/login');
        expect(response.status).toBe(503);
        expect(await sql`SELECT * FROM oidc_login_states`).toHaveLength(0);
        expect(cookieValue(response, LOGIN_BINDING_COOKIE)).toBeUndefined();
        const refused = captured.lines
          .map((line) => JSON.parse(line) as { msg: string; reason?: string })
          .find((line) => line.msg.startsWith('OIDC provider configuration refused'));
        expect(refused?.reason).toContain(endpoint);
        // Still refused on the next attempt: nothing insecure is cached.
        expect((await app.request('/auth/login')).status).toBe(503);
      },
    );
  });

  describe('GET /auth/callback', () => {
    it('creates the user, exactly one Inbox, the owner membership and a session', async () => {
      const { response, sessionToken } = await login(alice, { redirectTo: '/lists/inbox' });
      expect(response.status).toBe(302);
      expect(response.headers.get('location')).toBe('/lists/inbox');
      expect(sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // The binding cookie is cleared.
      expect(cookieValue(response, LOGIN_BINDING_COOKIE)).toBe('');

      expect(await counts()).toEqual({ users: 1, sessions: 1, lists: 1, inboxes: 1, members: 1 });
      const [user] = await sql`SELECT * FROM users`;
      expect(user).toMatchObject({
        oidc_issuer: idp.issuer,
        oidc_subject: 'alice-sub',
        email: 'alice@example.com',
        display_name: 'Alice Test',
        time_zone: 'Europe/Madrid',
        locale: 'en',
      });
      const userId = user?.id as string;
      expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/);
      expect(user?.last_login_at).toBeInstanceOf(Date);
      const [inbox] = await sql`SELECT * FROM lists`;
      expect(inbox).toMatchObject({ owner_id: userId, kind: 'inbox', folder_id: null });
      const [member] = await sql`SELECT * FROM list_members`;
      expect(member).toMatchObject({
        list_id: inbox?.id as string,
        user_id: userId,
        role: 'owner',
      });

      // Only the token's hash is stored.
      const [session] = await sql`SELECT * FROM sessions`;
      expect(session?.id).toBe(hashToken(sessionToken ?? ''));
      expect(session?.id).not.toBe(sessionToken);
      expect(session).toMatchObject({ user_id: userId, ip: '192.0.2.10', user_agent: 'vitest' });
      expect((session?.absolute_expires_at as Date).getTime()).toBe(
        (session?.created_at as Date).getTime() + 30 * DAY,
      );
      expect(await sql`SELECT * FROM oidc_login_states`).toHaveLength(0);

      const profile = await me(sessionToken);
      expect(profile.status).toBe(200);
      expect(meSchema.parse(await profile.json())).toEqual({
        id: userId,
        displayName: 'Alice Test',
        email: 'alice@example.com',
        timeZone: 'Europe/Madrid',
        locale: 'en',
        weekStart: 1,
        dateFormat: 'dd/MM/yyyy',
        timeFormat24h: true,
        defaultAlldayReminderTime: '06:00',
        theme: 'system',
        version: 1,
      });
    });

    it.each([
      '/a/..//evil.example',
      '/.//evil.example',
      '/..//evil.example',
      '/%2e%2e//evil.example',
      '/%2E%2E//evil.example/x?y=1#z',
      '/.%2e//evil.example',
      '//evil.example',
      '/\\evil.example',
    ])('never redirects outside the app after login (redirect_to %j)', async (redirectTo) => {
      const { response } = await login(alice, { redirectTo });
      expect(response.status).toBe(302);
      const location = response.headers.get('location') ?? '';
      const target = new URL(location, PUBLIC_URL);
      expect(target.origin).toBe(new URL(PUBLIC_URL).origin);
      expect(location).toBe('/');
    });

    it('refreshes email and name on the next login without a second Inbox, rotating the session', async () => {
      const first = await login(alice);
      const second = await login(
        { ...alice, email: 'alice@new.example', name: 'Alice Renamed' },
        { sessionToken: first.sessionToken },
      );
      expect(second.response.status).toBe(302);
      expect(second.sessionToken).not.toBe(first.sessionToken);
      expect(await counts()).toEqual({ users: 1, sessions: 1, lists: 1, inboxes: 1, members: 1 });
      const [user] = await sql`SELECT email, display_name, time_zone FROM users`;
      expect(user).toEqual({
        email: 'alice@new.example',
        display_name: 'Alice Renamed',
        time_zone: 'Europe/Madrid',
      });
      expect((await me(first.sessionToken)).status).toBe(401);
      expect((await me(second.sessionToken)).status).toBe(200);
    });

    it('answers 403 to a user outside the allowed group and writes nothing', async () => {
      const { response, sessionToken } = await login(bob);
      expect(response.status).toBe(403);
      expect(await response.text()).toContain('Access denied');
      expect(sessionToken).toBeUndefined();
      expect(await counts()).toEqual({ users: 0, sessions: 0, lists: 0, inboxes: 0, members: 0 });
    });

    it('leaves an existing session untouched when a non-member signs in on the same browser', async () => {
      const { sessionToken } = await login(alice);
      const sessionRow = async () =>
        (await sql`SELECT id, last_seen_at, expires_at, absolute_expires_at FROM sessions`)[0];
      const before = await sessionRow();
      clockOffset = 10 * MINUTE; // the session is due for an activity bump
      const denied = await login(bob, { sessionToken });
      expect(denied.response.status).toBe(403);
      expect(await sessionRow()).toEqual(before);
      expect(await sql`SELECT * FROM oidc_login_states`).toHaveLength(0); // state consumed
      expect((await counts())?.users).toBe(1);
    });

    it('answers 403 when neither the ID token nor userinfo has a groups claim', async () => {
      const { response } = await login({ ...alice, groups: undefined });
      expect(response.status).toBe(403);
      expect((await counts())?.users).toBe(0);
    });

    it('reads the groups from userinfo when the ID token has none', async () => {
      const before = idp.userinfoRequests;
      const { response } = await login(alice, { overrides: { groupsOnlyInUserinfo: true } });
      expect(response.status).toBe(302);
      expect((await counts())?.users).toBe(1);
      expect(idp.userinfoRequests).toBe(before + 1);
    });

    it('does not call userinfo when the ID token has a groups claim', async () => {
      const before = idp.userinfoRequests;
      expect((await login(alice)).response.status).toBe(302);
      expect(idp.userinfoRequests).toBe(before);
    });

    it.each<[string, unknown]>([
      ['null', null],
      ['an object', { 0: 'brinketask' }],
      ['an array with a non-string item', ['brinketask', 7]],
      ['a number', 1],
    ])(
      'answers 403 to a present but malformed groups claim (%s) without asking userinfo',
      async (_case, value) => {
        const before = idp.userinfoRequests;
        // userinfo would admit the user: it must not be consulted.
        const { response } = await login(alice, {
          overrides: { idTokenGroups: value, userinfoGroups: ['brinketask'] },
        });
        expect(response.status).toBe(403);
        expect(idp.userinfoRequests).toBe(before);
        expect(await counts()).toEqual({ users: 0, sessions: 0, lists: 0, inboxes: 0, members: 0 });
      },
    );

    it('answers 403 when the ID token has no groups claim and userinfo has a malformed one', async () => {
      const { response } = await login(alice, {
        overrides: { idTokenGroups: undefined, userinfoGroups: null },
      });
      expect(response.status).toBe(403);
      expect((await counts())?.users).toBe(0);
    });

    it('rejects a replayed callback', async () => {
      const first = await login(alice);
      expect(first.response.status).toBe(302);
      const replay = await callback(first.callbackUrl, { [LOGIN_BINDING_COOKIE]: first.binding });
      expect(replay.status).toBe(400);
      expect(await replay.text()).toContain('Sign-in expired');
      expect((await counts())?.sessions).toBe(1);
    });

    it('consumes a state exactly once under concurrent replays', async () => {
      const { authorizationUrl, binding } = await startLogin();
      const callbackUrl = idp.authorize(authorizationUrl, alice);
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => callback(callbackUrl, { [LOGIN_BINDING_COOKIE]: binding })),
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([302, 400, 400, 400, 400, 400, 400, 400]);
      expect((await counts())?.sessions).toBe(1);
    });

    it('rejects a state started in another browser without burning it', async () => {
      const { authorizationUrl, binding } = await startLogin();
      const callbackUrl = idp.authorize(authorizationUrl, alice);
      const other = await startLogin(); // another browser's binding cookie
      const foreign = await callback(callbackUrl, { [LOGIN_BINDING_COOKIE]: other.binding });
      expect(foreign.status).toBe(400);
      const missing = await callback(callbackUrl, {});
      expect(missing.status).toBe(400);
      expect((await counts())?.users).toBe(0);
      // The browser that started the login can still finish it.
      const own = await callback(callbackUrl, { [LOGIN_BINDING_COOKIE]: binding });
      expect(own.status).toBe(302);
    });

    it('rejects an expired state', async () => {
      const { authorizationUrl, binding } = await startLogin();
      const callbackUrl = idp.authorize(authorizationUrl, alice);
      clockOffset = 10 * MINUTE + 1000;
      const response = await callback(callbackUrl, { [LOGIN_BINDING_COOKIE]: binding });
      expect(response.status).toBe(400);
      expect((await counts())?.users).toBe(0);
    });

    it.each<[string, IdTokenOverrides]>([
      ['a wrong nonce', { nonce: 'not-the-nonce' }],
      ['a wrong audience', { aud: 'another-client' }],
      ['a wrong issuer', { iss: 'http://127.0.0.1:1/' }],
      ['an expired ID token', { expiresIn: -600 }],
      ['an ID token signed with an unknown key', { foreignKey: true }],
    ])('rejects %s', async (_case, overrides) => {
      const { response } = await login(alice, { overrides });
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toContain('Sign-in failed');
      expect(body).not.toMatch(/at .+\.(ts|js):\d+/); // no stack trace
      expect(await counts()).toEqual({ users: 0, sessions: 0, lists: 0, inboxes: 0, members: 0 });
    });

    it('shows a friendly page for an error returned by the IdP and consumes the state', async () => {
      const { authorizationUrl, binding } = await startLogin();
      const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
      const response = await callback(
        new URL(
          `${PUBLIC_URL}/auth/callback?error=access_denied&error_description=%3Cb%3Eno%3C%2Fb%3E&state=${state}`,
        ),
        { [LOGIN_BINDING_COOKIE]: binding },
      );
      expect(response.status).toBe(400);
      const body = await response.text();
      expect(body).toContain('access_denied');
      expect(body).not.toContain('<b>no</b>');
      expect(await sql`SELECT * FROM oidc_login_states`).toHaveLength(0);
      expect(cookieValue(response, LOGIN_BINDING_COOKIE)).toBe(''); // cleared once consumed
    });

    it('shows the invalid-state page, not the IdP error page, for an error without a bound state', async () => {
      const { authorizationUrl, binding } = await startLogin();
      const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
      const forged = [
        `${PUBLIC_URL}/auth/callback?error=access_denied`,
        `${PUBLIC_URL}/auth/callback?error=access_denied&state=unknown-state`,
        `${PUBLIC_URL}/auth/callback?error=access_denied&state=${state}`, // without the cookie
      ];
      for (const [index, url] of forged.entries()) {
        const response = await callback(
          new URL(url),
          index < 2 ? { [LOGIN_BINDING_COOKIE]: binding } : {},
        );
        expect(response.status).toBe(400);
        const body = await response.text();
        expect(body).toContain('Sign-in expired');
        expect(body).not.toContain('access_denied');
        expect(response.headers.getSetCookie()).toEqual([]);
      }
      // The pending login is intact.
      expect(await sql`SELECT * FROM oidc_login_states`).toHaveLength(1);
    });

    it('lets a stale or foreign callback neither clear the binding cookie nor cancel the login', async () => {
      // An older login of this browser whose binding cookie was since replaced.
      const stale = await startLogin();
      const staleCallback = idp.authorize(stale.authorizationUrl, alice);
      const { authorizationUrl, binding } = await startLogin();
      const callbackUrl = idp.authorize(authorizationUrl, alice);
      const other = await startLogin(); // another browser's pending login
      const foreignCallback = idp.authorize(other.authorizationUrl, alice);

      for (const url of [staleCallback, foreignCallback]) {
        const response = await callback(url, { [LOGIN_BINDING_COOKIE]: binding });
        expect(response.status).toBe(400);
        expect(await response.text()).toContain('Sign-in expired');
        expect(response.headers.getSetCookie()).toEqual([]);
      }
      const own = await callback(callbackUrl, { [LOGIN_BINDING_COOKIE]: binding });
      expect(own.status).toBe(302);
      expect(cookieValue(own, SESSION_COOKIE)).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect((await counts())?.sessions).toBe(1);
    });
  });

  describe('sessions', () => {
    it('POST /auth/logout deletes the session and clears the cookie', async () => {
      const { sessionToken } = await login(alice);
      const response = await app.request('/auth/logout', {
        method: 'POST',
        headers: { ...ORIGIN, cookie: `${SESSION_COOKIE}=${sessionToken}` },
      });
      expect(response.status).toBe(204);
      expect(cookieValue(response, SESSION_COOKIE)).toBe('');
      expect((await counts())?.sessions).toBe(0);
      expect((await me(sessionToken)).status).toBe(401);
    });

    it('POST /auth/logout without Origin or from another origin answers 403 and keeps the session', async () => {
      const { sessionToken } = await login(alice);
      for (const headers of [{}, { origin: 'http://evil.example' }]) {
        const response = await app.request('/auth/logout', {
          method: 'POST',
          headers: { ...headers, cookie: `${SESSION_COOKIE}=${sessionToken}` },
        });
        expect(response.status).toBe(403);
      }
      expect((await counts())?.sessions).toBe(1);
      expect((await me(sessionToken)).status).toBe(200);
    });

    it('enforces the absolute expiry even with constant activity', async () => {
      const { sessionToken } = await login(alice);
      const [created] = await sql`SELECT created_at, absolute_expires_at FROM sessions`;
      const loginAt = (created?.created_at as Date).getTime();
      const realNow = Date.now();
      // Activity every 6 hours for 30 days: always 200, and last_seen_at keeps moving.
      for (let t = 6 * 60 * MINUTE; t < 30 * DAY; t += 6 * 60 * MINUTE) {
        clockOffset = loginAt + t - realNow;
        expect((await me(sessionToken)).status).toBe(200);
      }
      const [bumped] =
        await sql`SELECT last_seen_at, expires_at, absolute_expires_at FROM sessions`;
      expect((bumped?.last_seen_at as Date).getTime()).toBeGreaterThan(loginAt + 29 * DAY);
      expect(bumped?.expires_at).toEqual(bumped?.absolute_expires_at);
      clockOffset = loginAt + 30 * DAY - realNow;
      expect((await me(sessionToken)).status).toBe(401);
    });

    it('records activity at most once per 5 minutes', async () => {
      const { sessionToken } = await login(alice);
      const lastSeen = async () =>
        ((await sql`SELECT last_seen_at FROM sessions`)[0]?.last_seen_at as Date).getTime();
      const initial = await lastSeen();
      clockOffset = 4 * MINUTE;
      await me(sessionToken);
      expect(await lastSeen()).toBe(initial);
      clockOffset = 5 * MINUTE + 1000;
      await me(sessionToken);
      expect(await lastSeen()).toBeGreaterThan(initial);
    });

    it('writes activity once when two eligible requests race', async () => {
      const { sessionToken } = await login(alice);
      const sessionId = hashToken(sessionToken ?? '');
      const [{ created_at: createdAt } = {}] = await sql`SELECT created_at FROM sessions`;
      const loginAt = (createdAt as Date).getTime();

      const waitForBlockedUpdates = async (lockPid: number, expected: number): Promise<void> => {
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const [row] = await sql<{ count: number }[]>`
            WITH RECURSIVE blocked(pid) AS (
              SELECT a.pid
              FROM pg_stat_activity a
              WHERE a.datname = current_database()
                AND ${lockPid}::int = ANY(pg_blocking_pids(a.pid))
              UNION
              SELECT a.pid
              FROM pg_stat_activity a
              JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
              WHERE a.datname = current_database()
            )
            SELECT count(*)::int AS count
            FROM blocked b
            JOIN pg_stat_activity a ON a.pid = b.pid
            WHERE a.state = 'active'
              AND a.wait_event_type = 'Lock'
              AND EXISTS (SELECT 1 FROM pg_locks l WHERE l.pid = b.pid AND NOT l.granted)
          `;
          if ((row?.count ?? 0) >= expected) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        throw new Error(`timed out waiting for ${expected} blocked session UPDATE(s)`);
      };

      // Count actual UPDATE writes without relying on sleeps to overlap the two requests.
      await sql.unsafe(`
        CREATE TABLE IF NOT EXISTS brinketask_test_bumps (at timestamptz);
        TRUNCATE brinketask_test_bumps;
        CREATE OR REPLACE FUNCTION brinketask_test_count_bump() RETURNS trigger AS $$
        BEGIN INSERT INTO brinketask_test_bumps VALUES (NEW.last_seen_at); RETURN NULL; END
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER brinketask_test_count_bump AFTER UPDATE ON sessions
          FOR EACH ROW EXECUTE FUNCTION brinketask_test_count_bump();
      `);
      try {
        let first: ReturnType<typeof resolveSession> | undefined;
        let second: ReturnType<typeof resolveSession> | undefined;
        // Hold a row lock on the session so both requests read the stale last_seen_at and block
        // at their UPDATE statements before we release them to race on the SQL cutoff predicate.
        try {
          await sql.begin(async (tx) => {
            const [locked] = await tx<{ pid: number }[]>`
              SELECT pg_backend_pid() AS pid FROM sessions WHERE id = ${sessionId} FOR UPDATE
            `;
            const lockPid = locked?.pid;
            if (lockPid === undefined) throw new Error('session row not found for locking');

            first = resolveSession(db, sessionToken, new Date(loginAt + 6 * MINUTE));
            await waitForBlockedUpdates(lockPid, 1);

            second = resolveSession(db, sessionToken, new Date(loginAt + 7 * MINUTE));
            await waitForBlockedUpdates(lockPid, 2);
          });
        } catch (error) {
          // sql.begin has rolled back and released the row lock, so started calls settle cleanly.
          await Promise.allSettled([first, second]);
          throw error;
        }

        const results = await Promise.all([first, second]);
        expect(results.every((result) => result !== null)).toBe(true);
        const bumps = await sql`SELECT at FROM brinketask_test_bumps`;
        expect(bumps).toHaveLength(1);
        expect((bumps[0]?.at as Date).getTime()).toBe(loginAt + 6 * MINUTE);
      } finally {
        await sql.unsafe(`
          DROP TRIGGER IF EXISTS brinketask_test_count_bump ON sessions;
          DROP FUNCTION IF EXISTS brinketask_test_count_bump();
          DROP TABLE IF EXISTS brinketask_test_bumps;
        `);
      }
    });

    it('ignores unknown or malformed session cookies', async () => {
      expect((await me('x'.repeat(43))).status).toBe(401);
      expect((await me('not a token')).status).toBe(401);
    });

    it('purges expired sessions and login states', async () => {
      await login(alice);
      await startLogin();
      expect(await purgeExpired(db, now())).toEqual({ sessions: 0, loginStates: 0 });
      expect(await purgeExpired(db, new Date(Date.now() + 30 * DAY))).toEqual({
        sessions: 1,
        loginStates: 1,
      });
    });
  });

  describe('database failures', () => {
    // A trigger makes a real statement fail, so the error comes from Postgres through Drizzle,
    // whose message includes the bound parameters of the query.
    async function failOn(table: string, event: 'INSERT' | 'UPDATE' | 'DELETE') {
      await sql.unsafe(`
        CREATE OR REPLACE FUNCTION brinketask_test_fail() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'forced failure'; END $$ LANGUAGE plpgsql;
        CREATE TRIGGER brinketask_test_fail BEFORE ${event} ON ${table}
          FOR EACH ROW EXECUTE FUNCTION brinketask_test_fail();
      `);
    }

    afterEach(async () => {
      for (const table of ['oidc_login_states', 'sessions']) {
        await sql.unsafe(`DROP TRIGGER IF EXISTS brinketask_test_fail ON ${table}`);
      }
    });

    const tokenShaped = /[A-Za-z0-9_-]{43}/;

    it('logs only the operation and SQLSTATE when saving a login state fails', async () => {
      await failOn('oidc_login_states', 'INSERT');
      const captured = captureLogger();
      app = buildApp(captured.logger);
      const response = await app.request('/auth/login?redirect_to=/secret-path');
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: 'internal_error' });
      const errors = captured.lines
        .map((line) => JSON.parse(line) as { msg: string; error?: unknown })
        .filter((line) => line.msg === 'unhandled error');
      expect(errors).toHaveLength(1);
      expect(errors[0]?.error).toEqual({
        type: 'database',
        operation: 'login_state.save',
        code: 'P0001',
      });
      const text = captured.text();
      expect(text).not.toMatch(tokenShaped); // state, nonce, PKCE verifier, binding hash
      expect(text).not.toContain('Failed query');
      expect(text).not.toContain('params');
      expect(text).not.toContain('/secret-path');
    });

    it('keeps the state, nonce, PKCE verifier and session token out of the log when the callback fails', async () => {
      const existing = await login(alice);
      const { authorizationUrl, binding } = await startLogin();
      const callbackUrl = idp.authorize(authorizationUrl, alice);
      const [row] = await sql`SELECT state, nonce, pkce_verifier FROM oidc_login_states`;
      const secrets = [
        row?.state as string,
        row?.nonce as string,
        row?.pkce_verifier as string,
        binding,
        hashToken(binding),
        existing.sessionToken ?? '',
        hashToken(existing.sessionToken ?? ''),
        callbackUrl.searchParams.get('code') ?? '',
      ];
      expect(secrets.every((secret) => secret.length >= 16)).toBe(true);
      await failOn('oidc_login_states', 'DELETE');
      const captured = captureLogger();
      app = buildApp(captured.logger);
      const response = await callback(callbackUrl, {
        [LOGIN_BINDING_COOKIE]: binding,
        [SESSION_COOKIE]: existing.sessionToken,
      });
      expect(response.status).toBe(500);
      const text = captured.text();
      expect(text).toContain('login_state.consume');
      expect(text).toContain('P0001');
      for (const secret of secrets) expect(text).not.toContain(secret);
    });

    it('keeps the session token and its hash out of the log when recording activity fails', async () => {
      const { sessionToken } = await login(alice);
      await failOn('sessions', 'UPDATE');
      const captured = captureLogger();
      app = buildApp(captured.logger);
      clockOffset = 10 * MINUTE;
      expect((await me(sessionToken)).status).toBe(500);
      const text = captured.text();
      expect(text).toContain('session.bump');
      expect(text).not.toContain(sessionToken ?? '');
      expect(text).not.toContain(hashToken(sessionToken ?? ''));
    });
  });

  describe('schema', () => {
    it('allows exactly one Inbox per user, outside any folder', async () => {
      await login(alice);
      const [user] = await sql`SELECT id FROM users`;
      await expect(
        sql`INSERT INTO lists (id, owner_id, name, sort_key, kind)
            VALUES (gen_random_uuid(), ${user?.id as string}, 'Inbox 2', 'a1', 'inbox')`,
      ).rejects.toThrow(/lists_one_inbox_per_owner_key/);
      const [folder] = await sql`
        INSERT INTO folders (id, owner_id, name, sort_key)
        VALUES (gen_random_uuid(), ${user?.id as string}, 'Folder', 'a0') RETURNING id`;
      await expect(
        sql`UPDATE lists SET folder_id = ${folder?.id as string} WHERE kind = 'inbox'`,
      ).rejects.toThrow(/lists_inbox_not_in_folder_check/);
    });
  });
});
