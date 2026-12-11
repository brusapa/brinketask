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
 * At most one query is outstanding at any time, and its deadline-bound outcome is cached with it:
 * every caller that arrives while the query is still running gets that same outcome. Before the
 * deadline they all wait for the query (or the deadline, whichever comes first); after the
 * deadline they get the cached {@link DatabaseTimeoutError} at once. A stalled database therefore
 * costs one pool connection, one timer and one reaction on the query, however many probes arrive.
 * The cache is cleared when the query settles, successfully or not, so the next probe sends a
 * fresh query.
 */
export function createProbe(
  query: () => PromiseLike<unknown>,
  timeoutMs = 2000,
): () => Promise<void> {
  let pending: Promise<void> | undefined;

  const start = (): Promise<void> => {
    let started: Promise<unknown>;
    try {
      started = Promise.resolve(query());
    } catch (error) {
      started = Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }

    const outcome = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new DatabaseTimeoutError(`database did not answer within ${timeoutMs} ms`));
      }, timeoutMs);
      // The only reaction ever attached to the query. Once the deadline has rejected `outcome`,
      // the resolve/reject calls below are no-ops; they still clear the cache.
      started.then(
        () => {
          clearTimeout(timer);
          if (pending === outcome) pending = undefined;
          resolve();
        },
        (error: unknown) => {
          clearTimeout(timer);
          if (pending === outcome) pending = undefined;
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    });
    return outcome;
  };

  return () => (pending ??= start());
}

/** Readiness probe running `SELECT 1` on `sql` (see {@link createProbe}). */
export function createDatabasePing(sql: Sql, timeoutMs = 2000): () => Promise<void> {
  return createProbe(() => sql`SELECT 1`, timeoutMs);
}
