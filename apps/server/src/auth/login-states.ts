import { and, eq, gt, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { dbOperation } from '../db/errors.js';
import { oidcLoginStates } from '../db/schema.js';
import { LOGIN_STATE_TTL_SECONDS } from './cookies.js';

type Executor = Pick<Db, 'insert' | 'delete'>;

export interface LoginState {
  state: string;
  browserBindingHash: string;
  nonce: string;
  pkceVerifier: string;
  redirectTo: string;
}

export async function saveLoginState(db: Executor, input: LoginState, now: Date): Promise<void> {
  await dbOperation('login_state.save', () =>
    db.insert(oidcLoginStates).values({
      ...input,
      expiresAt: new Date(now.getTime() + LOGIN_STATE_TTL_SECONDS * 1000),
    }),
  );
}

/**
 * Consumes a login state: deletes and returns it only if it exists, is unexpired and was created
 * by the same browser (same binding hash). The single DELETE makes consumption atomic: of several
 * concurrent callbacks with the same state, at most one gets the row. A request from another
 * browser or with an expired state gets `null` and cannot burn a pending login.
 */
export async function consumeLoginState(
  db: Executor,
  state: string,
  browserBindingHash: string,
  now: Date,
): Promise<LoginState | null> {
  const [row] = await dbOperation('login_state.consume', () =>
    db
      .delete(oidcLoginStates)
      .where(
        and(
          eq(oidcLoginStates.state, state),
          eq(oidcLoginStates.browserBindingHash, browserBindingHash),
          gt(oidcLoginStates.expiresAt, now),
        ),
      )
      .returning({
        state: oidcLoginStates.state,
        browserBindingHash: oidcLoginStates.browserBindingHash,
        nonce: oidcLoginStates.nonce,
        pkceVerifier: oidcLoginStates.pkceVerifier,
        redirectTo: oidcLoginStates.redirectTo,
      }),
  );
  return row ?? null;
}

export async function purgeExpiredLoginStates(db: Executor, now: Date): Promise<number> {
  const deleted = await dbOperation('login_state.purge', () =>
    db
      .delete(oidcLoginStates)
      .where(lte(oidcLoginStates.expiresAt, now))
      .returning({ state: oidcLoginStates.state }),
  );
  return deleted.length;
}
