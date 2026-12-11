import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';

export type Sql = postgres.Sql;

export function createSql(
  databaseUrl: string,
  options: postgres.Options<Record<string, never>> = {},
): Sql {
  return postgres(databaseUrl, {
    connection: { application_name: 'brinketask' },
    onnotice: () => {},
    ...options,
  });
}

export function createDb(sql: Sql) {
  return drizzle(sql, { schema });
}

export type Db = ReturnType<typeof createDb>;

/** The database did not answer a readiness probe in time. */
export class DatabaseTimeoutError extends Error {
  override name = 'DatabaseTimeoutError';
}

/**
 * Wraps `query` into a readiness probe that fails if it does not settle within `timeoutMs`.
 *
 * At most one query is outstanding at any time: callers that arrive while one is still running
 * (including after earlier callers have already timed out) wait for that same query instead of
 * starting another one. A database that stops answering therefore holds one pool connection,
 * not one per probe, and the next query is only sent once the previous one has settled.
 */
export function createProbe(
  query: () => PromiseLike<unknown>,
  timeoutMs = 2000,
): () => Promise<void> {
  let inFlight: Promise<unknown> | undefined;

  return async () => {
    if (inFlight === undefined) {
      let started: Promise<unknown>;
      try {
        started = Promise.resolve(query());
      } catch (error) {
        started = Promise.reject(error instanceof Error ? error : new Error(String(error)));
      }
      const current = started.finally(() => {
        if (inFlight === current) inFlight = undefined;
      });
      inFlight = current;
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new DatabaseTimeoutError(`database did not answer within ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      await Promise.race([inFlight, timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Readiness probe running `SELECT 1` on `sql` (see {@link createProbe}). */
export function createDatabasePing(sql: Sql, timeoutMs = 2000): () => Promise<void> {
  return createProbe(() => sql`SELECT 1`, timeoutMs);
}
