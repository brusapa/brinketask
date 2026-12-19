// Test-only HTTP runner exposing the existing `createApp({ nowInstant })` clock injection hook
// and loopback FakeIdp / FakePushServer for deterministic Playwright E2E specs (e.g. smart lists
// across midnight and encrypted Web Push delivery + report). Not imported by `src/main.ts` and
// never bundled into production builds.
import '../ensure-temporal.js';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { PushPlatform } from '@brinketask/core';
import { getRequestListener } from '@hono/node-server';
import { createApp } from '../app.js';
import { OidcProvider } from '../auth/oidc.js';
import { migrationsFolder } from '../config.js';
import { createDatabasePing, createDb, createSql } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import type { PushProvider } from '../push/provider.js';
import { WebPushProvider } from '../push/web-push-provider.js';
import { createSchedulerHealthProbe } from '../scheduler/health.js';
import { ReminderScheduler } from '../scheduler/scheduler.js';
import { captureLogger } from './capture-logger.js';
import { startFakeIdp, type FakeUser } from './fake-idp.js';
import {
  createLoopbackTestOutboundPolicy,
  decryptAes128GcmPayload,
  generateFakeDeviceKeys,
  generateTestVapidConfig,
  startFakePushServer,
} from './fake-push-provider.js';

const INITIAL_NOW = process.env.E2E_INITIAL_NOW ?? '2026-06-15T21:55:00Z';
const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const STATIC_DIR = resolve(REPO_ROOT, 'apps/web/dist');

const ALICE: FakeUser = {
  sub: 'alice-clock-e2e-sub',
  email: 'alice@example.com',
  name: 'Alice Test',
  groups: ['brinketask'],
};

const BOB: FakeUser = {
  sub: 'bob-clock-e2e-sub',
  email: 'bob@example.com',
  name: 'Bob Test',
  groups: [],
};

interface CommandMessage {
  readonly id: number;
  readonly cmd: 'setNow' | 'authorize' | 'runSchedulerTick' | 'getPushPayloads' | 'resetPush';
  readonly iso?: string;
  readonly url?: string;
  readonly role?: 'alice' | 'bob';
}

function writeJsonLine(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function startThrowawayPostgres(): {
  readonly databaseUrl: string;
  readonly stop: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), 'brinketask-e2e-pg-'));
  chmodSync(dir, 0o700);
  const pgData = join(dir, 'pgdata');
  const pgSock = join(dir, 'pgsock');
  mkdirSync(pgSock, { mode: 0o700 });
  const pgEnv = { ...process.env, PGDATA: pgData, PGHOST: pgSock };

  const stop = () => {
    try {
      execFileSync('pg_ctl', ['-w', 'stop', '-m', 'fast'], {
        env: pgEnv,
        stdio: 'ignore',
      });
    } catch {
      // Ignore if already stopped.
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  };

  try {
    execFileSync(
      'initdb',
      [
        '--auth=trust',
        '--username=postgres',
        '--encoding=UTF8',
        '--locale-provider=builtin',
        '--builtin-locale=C.UTF-8',
      ],
      { env: pgEnv, stdio: 'ignore' },
    );
    execFileSync(
      'pg_ctl',
      [
        '-w',
        '-l',
        join(dir, 'postgres.log'),
        '-o',
        `-c listen_addresses= -c unix_socket_directories=${pgSock}`,
        'start',
      ],
      { env: pgEnv, stdio: 'ignore' },
    );
    execFileSync('createdb', ['--username=postgres', 'brinketask_e2e_clock'], {
      env: pgEnv,
      stdio: 'ignore',
    });
  } catch (error) {
    stop();
    throw error;
  }

  return {
    databaseUrl: `postgres://postgres@/brinketask_e2e_clock?host=${encodeURIComponent(pgSock)}`,
    stop,
  };
}

async function main(): Promise<void> {
  let currentInstant = Temporal.Instant.from(INITIAL_NOW);
  const nowInstant = () => currentInstant;

  const pg = startThrowawayPostgres();
  const { logger } = captureLogger('warn');
  let sql: ReturnType<typeof createSql> | undefined;
  let idp: Awaited<ReturnType<typeof startFakeIdp>> | undefined;
  let pushServer: Awaited<ReturnType<typeof startFakePushServer>> | undefined;
  let httpServer: ReturnType<typeof createServer> | undefined;

  let cleaning = false;
  const cleanup = async () => {
    if (cleaning) return;
    cleaning = true;
    await new Promise<void>((done) => {
      if (!httpServer) return done();
      httpServer.closeAllConnections();
      httpServer.close(() => done());
    });
    if (pushServer) await pushServer.close().catch(() => {});
    if (idp) await idp.close().catch(() => {});
    if (sql) await sql.end({ timeout: 5 }).catch(() => {});
    pg.stop();
  };

  process.on('SIGTERM', () => {
    void cleanup().finally(() => process.exit(0));
  });
  process.on('SIGINT', () => {
    void cleanup().finally(() => process.exit(0));
  });

  try {
    await runMigrations(pg.databaseUrl, migrationsFolder, logger);
    sql = createSql(pg.databaseUrl, { max: 10 });
    const db = createDb(sql);

    idp = await startFakeIdp();
    pushServer = await startFakePushServer();
    const vapid = generateTestVapidConfig();
    const outboundPolicy = createLoopbackTestOutboundPolicy();
    const webPushProvider = new WebPushProvider({ vapid, outboundPolicy });
    const pushProviders = new Map<PushPlatform, PushProvider>([['webpush', webPushProvider]]);
    const deviceKeys = generateFakeDeviceKeys();
    const deviceEndpoint = pushServer.endpointFor('e2e-clock-device');

    // Reserve an ephemeral port on IPv4 loopback so publicUrl and OIDC redirectUri match exactly.
    httpServer = createServer();
    await new Promise<void>((done) => httpServer!.listen(0, '127.0.0.1', done));
    const { port } = httpServer.address() as AddressInfo;
    const publicUrl = `http://localhost:${port}`;

    const oidc = new OidcProvider(
      {
        issuer: idp.issuer,
        clientId: idp.clientId,
        clientSecret: idp.clientSecret,
        redirectUri: `${publicUrl}/auth/callback`,
        allowedGroup: 'brinketask',
      },
      logger,
    );

    const scheduler = new ReminderScheduler({
      db,
      logger,
      providers: pushProviders,
      // Enabled so explicit `tick()` calls run deterministically without starting the background interval.
      enabled: true,
      now: nowInstant,
    });

    const app = createApp({
      logger,
      staticDir: STATIC_DIR,
      checkDatabase: createDatabasePing(sql),
      checkScheduler: createSchedulerHealthProbe({ db, scheduler, now: nowInstant }),
      publicUrl,
      nowInstant,
      auth: {
        db,
        oidc,
        defaultTimeZone: 'Europe/Madrid',
        clientIp: () => '192.0.2.10',
        // Real wall clock for OIDC/session cookie expiry so real browser cookies never expire early.
        now: () => new Date(),
      },
      push: {
        vapidPublicKey: vapid.publicKey,
        provider: webPushProvider,
        outboundPolicy,
      },
    });
    const listener = getRequestListener(app.fetch);
    httpServer.on('request', (req, res) => {
      void listener(req, res);
    });

    writeJsonLine({
      ready: true,
      port,
      publicUrl,
      idpIssuer: idp.issuer,
      now: currentInstant.toString(),
      fakeDevice: {
        endpoint: deviceEndpoint,
        p256dh: deviceKeys.p256dh,
        auth: deviceKeys.auth,
      },
    });

    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let msg: CommandMessage;
      try {
        msg = JSON.parse(line) as CommandMessage;
      } catch (error) {
        writeJsonLine({ id: -1, ok: false, error: String(error) });
        continue;
      }
      try {
        switch (msg.cmd) {
          case 'setNow': {
            if (!msg.iso) throw new Error('missing iso');
            currentInstant = Temporal.Instant.from(msg.iso);
            writeJsonLine({ id: msg.id, ok: true, now: currentInstant.toString() });
            break;
          }
          case 'authorize': {
            if (!msg.url) throw new Error('missing url');
            const user = msg.role === 'bob' ? BOB : ALICE;
            const callbackUrl = idp.authorize(msg.url, user).toString();
            writeJsonLine({ id: msg.id, ok: true, callbackUrl });
            break;
          }
          case 'runSchedulerTick': {
            const summary = await scheduler.tick();
            writeJsonLine({ id: msg.id, ok: true, summary });
            break;
          }
          case 'getPushPayloads': {
            const payloads = pushServer.requests.map((req) => ({
              path: req.path,
              payload: JSON.parse(decryptAes128GcmPayload(req.body, deviceKeys)) as unknown,
            }));
            writeJsonLine({ id: msg.id, ok: true, payloads });
            break;
          }
          case 'resetPush': {
            pushServer.reset();
            writeJsonLine({ id: msg.id, ok: true });
            break;
          }
          default:
            writeJsonLine({ id: msg.id, ok: false, error: `unknown cmd` });
        }
      } catch (error) {
        writeJsonLine({ id: msg.id, ok: false, error: (error as Error).message });
      }
    }
  } finally {
    await cleanup();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`e2e-clock-server failed: ${(error as Error).stack ?? String(error)}\n`);
  process.exit(1);
});
