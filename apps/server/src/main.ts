import './ensure-temporal.js';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createApp } from './app.js';
import { OidcProvider } from './auth/oidc.js';
import { startPurge } from './auth/purge.js';
import { ConfigError, loadConfig, migrationsFolder, type Config } from './config.js';
import { createDatabasePing, createDb, createSql } from './db/client.js';
import { createClientIpResolver } from './http/client-ip.js';
import { runMigrations } from './db/migrate.js';
import { createLogger } from './logger.js';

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

const resolveClientIp = createClientIpResolver(config.trustProxy);
const app = createApp({
  logger,
  staticDir: config.staticDir,
  checkDatabase: createDatabasePing(sql),
  publicUrl: config.publicUrl,
  auth: {
    db,
    oidc,
    defaultTimeZone: config.defaultTimeZone,
    clientIp: (c) =>
      resolveClientIp(getConnInfo(c).remote.address, c.req.header('x-forwarded-for')),
    now: () => new Date(),
  },
});

const stopPurge = startPurge(db, logger);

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
  stopPurge();
  const forceExit = setTimeout(() => {
    logger.error('graceful shutdown timed out; exiting');
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close((error) => {
    if (error) logger.error({ err: error }, 'error while closing the HTTP server');
    sql
      .end({ timeout: 5 })
      .catch((err: unknown) => logger.error({ err }, 'error while closing the database pool'))
      .finally(() => {
        logger.info('shutdown complete');
        process.exit(0);
      });
  });
  // Let idle keep-alive connections go so that close() can finish.
  if ('closeIdleConnections' in server) server.closeIdleConnections();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
