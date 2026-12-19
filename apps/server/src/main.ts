import './ensure-temporal.js';
import type { PushPlatform } from '@brinketask/core';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.js';
import { OidcProvider } from './auth/oidc.js';
import { startPurge } from './auth/purge.js';
import { ConfigError, loadConfig, migrationsFolder, type Config } from './config.js';
import { createDatabasePing, createDb, createSql } from './db/client.js';
import { runHealthcheck } from './healthcheck.js';
import { createClientIpResolver } from './http/client-ip.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';
import type { PushProvider } from './push/provider.js';
import { WebPushProvider } from './push/web-push-provider.js';
import { createSchedulerHealthProbe } from './scheduler/health.js';
import { ReminderScheduler } from './scheduler/scheduler.js';

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`brinketask: ${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

if (process.argv.includes('--healthcheck')) {
  const result = await runHealthcheck();
  if (!result.ok) {
    const detail =
      result.status !== undefined ? `HTTP ${result.status}` : (result.error ?? 'failed');
    process.stderr.write(`brinketask healthcheck failed: ${detail}\n`);
    process.exit(1);
  }
  process.exit(0);
}

const config = readConfig();
const logger = createLogger(config.logLevel);

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});

try {
  if (config.migrate) {
    await runMigrations(config.databaseUrl, migrationsFolder, logger);
  } else {
    logger.info('automatic migrations disabled (BRINKETASK_MIGRATE=false)');
  }
} catch (error) {
  logger.fatal({ err: error }, 'database migration failed');
  process.exit(1);
}

const sql = createSql(config.databaseUrl, { max: 10 });
const db = createDb(sql);

// Discovery runs in the background: an unreachable identity provider must not stop the server
// from starting; the next login retries it.
const oidc = config.oidc ? new OidcProvider(config.oidc, logger) : undefined;
if (oidc) {
  oidc.warmUp();
} else {
  logger.warn('BRINKETASK_OIDC_ISSUER is not set: login is disabled');
}

const webPushProvider = config.vapid ? new WebPushProvider({ vapid: config.vapid }) : undefined;
const pushProviders = new Map<PushPlatform, PushProvider>();
if (webPushProvider) {
  pushProviders.set('webpush', webPushProvider);
} else {
  logger.warn(
    'VAPID keys are not configured: Web Push delivery is disabled and the reminder scheduler will not claim jobs',
  );
}
if (!config.scheduler) {
  logger.info('reminder scheduler disabled (BRINKETASK_SCHEDULER=false)');
}

const clockNow = () => Temporal.Now.instant();
const scheduler = new ReminderScheduler({
  db,
  logger,
  providers: pushProviders,
  enabled: config.scheduler,
  now: clockNow,
});

const resolveClientIp = createClientIpResolver(config.trustProxy);
const app = createApp({
  logger,
  staticDir: config.staticDir,
  checkDatabase: createDatabasePing(sql),
  checkScheduler: createSchedulerHealthProbe({ db, scheduler, now: clockNow }),
  publicUrl: config.publicUrl,
  auth: {
    db,
    oidc,
    defaultTimeZone: config.defaultTimeZone,
    clientIp: (c) =>
      resolveClientIp(getConnInfo(c).remote.address, c.req.header('x-forwarded-for')),
    now: () => new Date(),
  },
  push:
    config.vapid && webPushProvider
      ? {
          vapidPublicKey: config.vapid.publicKey,
          provider: webPushProvider,
          outboundPolicy: webPushProvider.policy,
        }
      : undefined,
});

const stopPurge = startPurge(db, logger, {
  intervalMs: config.purgeIntervalMs,
  now: clockNow,
});
scheduler.start();

const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
  logger.info(
    { address: info.address, port: info.port, publicUrl: config.publicUrl },
    'BrinkeTask listening',
  );
});

let shuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'shutting down');
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out; exiting');
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  const closeHttp = new Promise<void>((resolve) => {
    server.close((error) => {
      if (error) logger.error({ err: error }, 'error while closing the HTTP server');
      resolve();
    });
  });
  // Let idle keep-alive connections go so that close() can finish.
  if ('closeIdleConnections' in server) server.closeIdleConnections();
  Promise.all([closeHttp, scheduler.stop(), stopPurge()])
    .then(() => sql.end({ timeout: 5 }))
    .catch((err: unknown) => logger.error({ err }, 'error while shutting down'))
    .finally(() => {
      logger.info('shutdown complete');
      process.exit(0);
    });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
