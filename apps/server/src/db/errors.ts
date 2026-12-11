import { DrizzleQueryError } from 'drizzle-orm/errors';

/**
 * Names of the database operations whose failures may be logged. Only these names and an error
 * code ever reach the log: a driver or Drizzle error message can contain the bound parameters of
 * the query (login state, nonce, PKCE verifier, token hashes...) or row values.
 */
export const DB_OPERATIONS = [
  'login_state.save',
  'login_state.consume',
  'login_state.purge',
  'session.create',
  'session.delete',
  'session.resolve',
  'session.bump',
  'session.purge',
  'user.upsert_on_login',
  'login.transaction',
] as const;

export type DbOperation = (typeof DB_OPERATIONS)[number];

/** A failed database operation, stripped of the driver error (no message, no parameters). */
export class DatabaseOperationError extends Error {
  override name = 'DatabaseOperationError';

  constructor(
    readonly operation: DbOperation,
    /** SQLSTATE (e.g. `23505`) or a driver code (e.g. `ECONNREFUSED`), when known. */
    readonly code: string | undefined,
  ) {
    super(`database operation ${operation} failed${code === undefined ? '' : ` (${code})`}`);
  }
}

/** Runs `fn`; a failure is rethrown as a {@link DatabaseOperationError} for `operation`. */
export async function dbOperation<T>(operation: DbOperation, fn: () => PromiseLike<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof DatabaseOperationError) throw error;
    throw new DatabaseOperationError(operation, databaseErrorCode(error));
  }
}

const CODE = /^[A-Za-z0-9_]{1,40}$/;
const CONSTRAINT_NAME = /^[A-Za-z0-9_]{1,63}$/;

/** The SQLSTATE or driver code found in an error or its causes, if any. */
export function databaseErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const code = (current as Error & { code?: unknown }).code;
    if (typeof code === 'string' && CODE.test(code)) return code;
    current = current.cause;
  }
  return undefined;
}

/** The PostgreSQL constraint name found in an error or its causes, if any. */
export function databaseErrorConstraint(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    const record = current as Error & { constraint_name?: unknown; constraint?: unknown };
    const name = record.constraint_name ?? record.constraint;
    if (typeof name === 'string' && CONSTRAINT_NAME.test(name)) return name;
    current = current.cause;
  }
  return undefined;
}

/** Whether an error (or one of its causes) comes from the database layer. */
export function isDatabaseError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof DatabaseOperationError || current instanceof DrizzleQueryError) {
      return true;
    }
    // postgres.js errors: PostgresError (server, SQLSTATE) and connection errors.
    if (current.name === 'PostgresError' || 'query' in current || 'parameters' in current) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

/**
 * A loggable summary of any error. Database failures are reduced to the allowlisted operation
 * name and the error code; other errors keep their name, message and stack.
 */
export function summarizeError(error: unknown): Record<string, unknown> {
  if (error instanceof DatabaseOperationError) {
    return { type: 'database', operation: error.operation, code: error.code };
  }
  if (isDatabaseError(error)) {
    return { type: 'database', operation: 'unknown', code: databaseErrorCode(error) };
  }
  if (error instanceof Error) {
    return { type: error.name, message: error.message, stack: error.stack };
  }
  return { type: typeof error };
}
