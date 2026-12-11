import { DrizzleQueryError } from 'drizzle-orm/errors';
import { describe, expect, it } from 'vitest';
import {
  databaseErrorCode,
  DatabaseOperationError,
  dbOperation,
  summarizeError,
} from './errors.js';

const SECRET = 'pkce-verifier-that-must-not-be-logged';

function postgresError(code: string): Error {
  return Object.assign(new Error(`duplicate key value (state)=(${SECRET})`), {
    name: 'PostgresError',
    code,
    detail: `Key (state)=(${SECRET}) already exists.`,
  });
}

describe('database errors', () => {
  it('rethrows a failure as the operation and code only, without the cause', async () => {
    const failure = dbOperation('login_state.save', () =>
      Promise.reject(
        new DrizzleQueryError(
          'insert into "oidc_login_states" ...',
          [SECRET],
          postgresError('23505'),
        ),
      ),
    );
    const error = await failure.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DatabaseOperationError);
    expect(error).toMatchObject({ operation: 'login_state.save', code: '23505' });
    expect((error as Error).cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect(String((error as Error).stack)).not.toContain(SECRET);
  });

  it('does not wrap an operation error twice', async () => {
    const inner = new DatabaseOperationError('session.create', '23503');
    await expect(dbOperation('login.transaction', () => Promise.reject(inner))).rejects.toBe(inner);
  });

  it('summarizes an unwrapped Drizzle error without its message or parameters', () => {
    const error = new DrizzleQueryError('select ...', [SECRET], postgresError('42P01'));
    expect(summarizeError(error)).toEqual({
      type: 'database',
      operation: 'unknown',
      code: '42P01',
    });
    expect(summarizeError(new Error('wrapper', { cause: error }))).toEqual({
      type: 'database',
      operation: 'unknown',
      code: '42P01',
    });
  });

  it('keeps the message of other errors', () => {
    expect(summarizeError(new TypeError('boom'))).toMatchObject({
      type: 'TypeError',
      message: 'boom',
    });
  });

  it('only accepts code-shaped codes', () => {
    expect(databaseErrorCode(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(
      'ECONNREFUSED',
    );
    expect(databaseErrorCode(Object.assign(new Error('x'), { code: `x ${SECRET}` }))).toBe(
      undefined,
    );
  });
});
