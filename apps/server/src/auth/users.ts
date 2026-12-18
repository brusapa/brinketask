import { sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { dbOperation } from '../db/errors.js';
import { listMembers, lists, users } from '../db/schema.js';

type Executor = Pick<Db, 'insert'>;

/** Sort key of the Inbox: the first key of the fractional-indexing sequence. */
const INBOX_SORT_KEY = 'a0';
/** Stored name of the Inbox; the web app shows a translated label for lists of kind `inbox`. */
const INBOX_NAME = 'Inbox';

export interface LoginIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  displayName: string | null;
}

/**
 * Creates or updates the user identified by (issuer, subject) and, on the first login, their Inbox
 * and its owner membership. Must run inside a transaction. Email and display name are refreshed
 * on every login; the time zone is only set for new users. Idempotent and safe under concurrent
 * first logins (the Inbox is guarded by its partial unique index).
 */
export async function upsertUserOnLogin(
  tx: Executor,
  identity: LoginIdentity,
  options: { defaultTimeZone: string; now: Date },
): Promise<{ userId: string; created: boolean }> {
  return dbOperation('user.upsert_on_login', () => upsert(tx, identity, options));
}

async function upsert(
  tx: Executor,
  identity: LoginIdentity,
  options: { defaultTimeZone: string; now: Date },
): Promise<{ userId: string; created: boolean }> {
  const [user] = await tx
    .insert(users)
    .values({
      oidcIssuer: identity.issuer,
      oidcSubject: identity.subject,
      email: identity.email,
      displayName: identity.displayName,
      timeZone: options.defaultTimeZone,
      lastLoginAt: options.now,
      updatedAt: options.now,
    })
    .onConflictDoUpdate({
      target: [users.oidcIssuer, users.oidcSubject],
      set: {
        email: identity.email,
        displayName: identity.displayName,
        lastLoginAt: options.now,
      },
    })
    .returning({ id: users.id });
  if (!user) throw new Error('user upsert returned no row');

  const [inbox] = await tx
    .insert(lists)
    .values({
      ownerId: user.id,
      name: INBOX_NAME,
      kind: 'inbox',
      sortKey: INBOX_SORT_KEY,
      createdAt: options.now,
      updatedAt: options.now,
    })
    .onConflictDoNothing({ target: lists.ownerId, where: sql`kind = 'inbox'` })
    .returning({ id: lists.id });
  if (inbox) {
    await tx
      .insert(listMembers)
      .values({ listId: inbox.id, userId: user.id, role: 'owner', createdAt: options.now });
  }
  return { userId: user.id, created: inbox !== undefined };
}
