const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** Session lifetime rules (SPEC-MVP.md §4, DECISIONS.md "Confirmations"). */
export interface SessionPolicy {
  /** Sliding expiry: the session ends this long after the last activity... */
  idleTtlMs: number;
  /** ...but never later than this long after the login (forces re-login and group revalidation). */
  absoluteTtlMs: number;
  /** Activity is recorded (last_seen_at, sliding expiry) at most once per this interval. */
  bumpIntervalMs: number;
}

export const DEFAULT_SESSION_POLICY: SessionPolicy = {
  idleTtlMs: 30 * DAY,
  absoluteTtlMs: 30 * DAY,
  bumpIntervalMs: 5 * MINUTE,
};

export interface SessionTimes {
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  absoluteExpiresAt: Date;
}

const earliest = (a: Date, b: Date) => (a.getTime() <= b.getTime() ? a : b);

/** Times of a session created at `now`. */
export function newSessionTimes(now: Date, policy = DEFAULT_SESSION_POLICY): SessionTimes {
  const absoluteExpiresAt = new Date(now.getTime() + policy.absoluteTtlMs);
  return {
    createdAt: now,
    lastSeenAt: now,
    expiresAt: earliest(new Date(now.getTime() + policy.idleTtlMs), absoluteExpiresAt),
    absoluteExpiresAt,
  };
}

/** A session is valid strictly before both its sliding and its absolute expiry. */
export function isSessionActive(
  times: Pick<SessionTimes, 'expiresAt' | 'absoluteExpiresAt'>,
  now: Date,
): boolean {
  return (
    now.getTime() < times.expiresAt.getTime() && now.getTime() < times.absoluteExpiresAt.getTime()
  );
}

/**
 * The new `last_seen_at` and sliding `expires_at` after activity at `now`, or `null` when the last
 * bump is more recent than the bump interval (no write needed). The sliding expiry is capped by
 * the absolute one.
 */
export function bumpSessionTimes(
  times: Pick<SessionTimes, 'lastSeenAt' | 'absoluteExpiresAt'>,
  now: Date,
  policy = DEFAULT_SESSION_POLICY,
): { lastSeenAt: Date; expiresAt: Date } | null {
  if (now.getTime() - times.lastSeenAt.getTime() < policy.bumpIntervalMs) return null;
  return {
    lastSeenAt: now,
    expiresAt: earliest(new Date(now.getTime() + policy.idleTtlMs), times.absoluteExpiresAt),
  };
}
