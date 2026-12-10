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

/** Runs `SELECT 1`, failing if the database does not answer within `timeoutMs`. */
export async function pingDatabase(sql: Sql, timeoutMs = 2000): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    await Promise.race([sql`SELECT 1`, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
