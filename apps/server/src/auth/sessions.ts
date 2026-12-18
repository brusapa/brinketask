import type { DateFormat, UserTheme } from '@brinketask/core';
import { and, eq, lte } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { dbOperation } from '../db/errors.js';
import { sessions, users } from '../db/schema.js';
import { formatWallClockHhMm } from '../tasks/clock.js';
import {
  bumpSessionTimes,
  DEFAULT_SESSION_POLICY,
  isSessionActive,
  newSessionTimes,
  type SessionPolicy,
} from './expiry.js';
import { hashToken, isTokenShaped, randomToken } from './tokens.js';

type Executor = Pick<Db, 'insert' | 'delete' | 'select' | 'update'>;

export interface SessionUser {
  id: string;
  displayName: string | null;
  email: string | null;
  timeZone: string;
  locale: string;
  weekStart: number;
  dateFormat: DateFormat;
  timeFormat24h: boolean;
  defaultAlldayReminderTime: string;
  theme: UserTheme;
  version: number;
}

export interface ResolvedSession {
  /** Hash of the token (the `sessions.id` primary key). */
  id: string;
  user: SessionUser;
}

/** Creates a session for `userId` and returns its token (to be sent in the cookie only). */
export async function createSession(
  db: Executor,
  input: { userId: string; now: Date; userAgent: string | null; ip: string | null },
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<{ token: string; absoluteExpiresAt: Date }> {
  const token = randomToken();
  const times = newSessionTimes(input.now, policy);
  await dbOperation('session.create', () =>
    db.insert(sessions).values({
      id: hashToken(token),
      userId: input.userId,
      ...times,
      userAgent: input.userAgent,
      ip: input.ip,
    }),
  );
  return { token, absoluteExpiresAt: times.absoluteExpiresAt };
}

/** Deletes the session a cookie token refers to, if any. */
export async function deleteSessionByToken(db: Executor, token: string | undefined): Promise<void> {
  if (!isTokenShaped(token)) return;
  await dbOperation('session.delete', () =>
    db.delete(sessions).where(eq(sessions.id, hashToken(token))),
  );
}

/**
 * Resolves a cookie token to its user. Expired or absolutely expired sessions resolve to `null`
 * (anonymous). Activity is recorded at most once per {@link SessionPolicy.bumpIntervalMs}.
 */
export async function resolveSession(
  db: Executor,
  token: string | undefined,
  now: Date,
  policy: SessionPolicy = DEFAULT_SESSION_POLICY,
): Promise<ResolvedSession | null> {
  if (!isTokenShaped(token)) return null;
  const id = hashToken(token);
  const [row] = await dbOperation('session.resolve', () =>
    db
      .select({
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
        absoluteExpiresAt: sessions.absoluteExpiresAt,
        user: {
          id: users.id,
          displayName: users.displayName,
          email: users.email,
          timeZone: users.timeZone,
          locale: users.locale,
          weekStart: users.weekStart,
          dateFormat: users.dateFormat,
          timeFormat24h: users.timeFormat24h,
          defaultAlldayReminderTime: users.defaultAlldayReminderTime,
          theme: users.theme,
          version: users.version,
        },
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id))
      .limit(1),
  );
  if (!row || !isSessionActive(row, now)) return null;

  const bump = bumpSessionTimes(row, now, policy);
  if (bump) {
    // The whole bump interval is in the predicate, not only "older than now": of several
    // concurrent requests that all read the same old row, the first write wins and the others
    // match no row, so activity is written at most once per interval (and never backwards).
    const cutoff = new Date(now.getTime() - policy.bumpIntervalMs);
    await dbOperation('session.bump', () =>
      db
        .update(sessions)
        .set(bump)
        .where(and(eq(sessions.id, id), lte(sessions.lastSeenAt, cutoff))),
    );
  }
  return {
    id,
    user: {
      id: row.user.id,
      displayName: row.user.displayName,
      email: row.user.email,
      timeZone: row.user.timeZone,
      locale: row.user.locale,
      weekStart: row.user.weekStart,
      dateFormat: row.user.dateFormat as DateFormat,
      timeFormat24h: row.user.timeFormat24h,
      defaultAlldayReminderTime: formatWallClockHhMm(row.user.defaultAlldayReminderTime),
      theme: row.user.theme as UserTheme,
      version: row.user.version,
    },
  };
}

/** Deletes expired sessions (`expires_at` is never later than `absolute_expires_at`). */
export async function purgeExpiredSessions(db: Executor, now: Date): Promise<number> {
  const deleted = await dbOperation('session.purge', () =>
    db.delete(sessions).where(lte(sessions.expiresAt, now)).returning({ id: sessions.id }),
  );
  return deleted.length;
}
