import { createECDH } from 'node:crypto';
import type {
  CreatePushSubscriptionInput,
  PushPlatform,
  PushSubscriptionDto,
  PushTestResponse,
  PushTestResultItem,
  RevokePushSubscriptionResponse,
} from '@brinketask/core';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { databaseErrorCode, databaseErrorConstraint } from '../db/errors.js';
import { pushSubscriptions } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { formatDbTimestampIso, instantToDbTimestamp } from '../tasks/clock.js';
import { badRequest, notFound } from '../tasks/errors.js';
import type { OutboundPolicy } from './outbound-policy.js';
import { buildTestPushPayload } from './payload.js';
import type { PushProvider, PushSendResult } from './provider.js';

type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

const BASE64URL_WITH_OPT_PADDING = /^[A-Za-z0-9_-]+={0,2}$/;

function normalizeBase64UrlKey(
  raw: string,
  expectedBytes: number,
): { buf: Buffer; encoded: string } | null {
  if (!BASE64URL_WITH_OPT_PADDING.test(raw)) return null;
  const unpadded = raw.replace(/=+$/, '');
  const buf = Buffer.from(unpadded, 'base64url');
  if (buf.length !== expectedBytes) return null;
  if (buf.toString('base64url') !== unpadded) return null;
  return { buf, encoded: unpadded };
}

function validateWebPushKeys(p256dh: string, auth: string): { p256dh: string; auth: string } {
  const pub = normalizeBase64UrlKey(p256dh, 65);
  if (!pub || pub.buf[0] !== 0x04) {
    throw badRequest('invalid_subscription_keys');
  }
  const authKey = normalizeBase64UrlKey(auth, 16);
  if (!authKey) {
    throw badRequest('invalid_subscription_keys');
  }
  try {
    const probe = createECDH('prime256v1');
    probe.generateKeys();
    probe.computeSecret(pub.buf);
  } catch {
    throw badRequest('invalid_subscription_keys');
  }
  return { p256dh: pub.encoded, auth: authKey.encoded };
}

function toSubscriptionDto(row: PushSubscriptionRow): PushSubscriptionDto {
  return {
    id: row.id,
    platform: row.platform as PushPlatform,
    deviceLabel: row.deviceLabel,
    userAgent: row.userAgent,
    createdAt: formatDbTimestampIso(row.createdAt),
    lastSuccessAt: row.lastSuccessAt ? formatDbTimestampIso(row.lastSuccessAt) : null,
    failureCount: row.failureCount,
  };
}

/**
 * Registers or updates a Web Push subscription for `userId`.
 * - Idempotent on active `endpoint` for the same user (updates keys/label/userAgent, returns `created: false`).
 * - If another user previously held an active subscription for `endpoint`, that previous row is
 *   revoked (`revoked_at = now`, never deleted so delivery history stays intact) and a fresh row
 *   is created for `userId` (`created: true`).
 */
export async function upsertPushSubscription(
  db: Db,
  userId: string,
  input: CreatePushSubscriptionInput,
  fallbackUserAgent: string,
  outboundPolicy: OutboundPolicy,
  now: Temporal.Instant,
): Promise<{ subscription: PushSubscriptionDto; created: boolean }> {
  const syntax = outboundPolicy.validateEndpointSyntax(input.endpoint);
  if (!syntax.ok) {
    throw badRequest('invalid_endpoint');
  }
  const keys = validateWebPushKeys(input.keys.p256dh, input.keys.auth);
  const userAgent = (input.userAgent ?? fallbackUserAgent).trim().slice(0, 512);
  const nowTs = instantToDbTimestamp(now);

  const attempt = () =>
    db.transaction(async (tx) => {
      const [active] = await tx
        .select()
        .from(pushSubscriptions)
        .where(
          and(eq(pushSubscriptions.endpoint, input.endpoint), isNull(pushSubscriptions.revokedAt)),
        )
        .for('update')
        .limit(1);

      if (active && active.userId === userId) {
        const [updated] = await tx
          .update(pushSubscriptions)
          .set({
            p256dh: keys.p256dh,
            auth: keys.auth,
            userAgent,
            deviceLabel: input.deviceLabel,
            failureCount: 0,
          })
          .where(eq(pushSubscriptions.id, active.id))
          .returning();
        if (!updated) throw new Error('push_subscriptions update returned no row');
        return { subscription: toSubscriptionDto(updated), created: false };
      }

      if (active && active.userId !== userId) {
        await tx
          .update(pushSubscriptions)
          .set({ revokedAt: nowTs })
          .where(eq(pushSubscriptions.id, active.id));
      }

      const [inserted] = await tx
        .insert(pushSubscriptions)
        .values({
          userId,
          endpoint: input.endpoint,
          p256dh: keys.p256dh,
          auth: keys.auth,
          userAgent,
          deviceLabel: input.deviceLabel,
          platform: 'webpush',
          createdAt: nowTs,
          failureCount: 0,
          revokedAt: null,
        })
        .returning();
      if (!inserted) throw new Error('push_subscriptions insert returned no row');
      return { subscription: toSubscriptionDto(inserted), created: true };
    });

  try {
    return await attempt();
  } catch (error) {
    if (
      databaseErrorCode(error) === '23505' &&
      databaseErrorConstraint(error) === 'push_subscriptions_active_endpoint_key'
    ) {
      return attempt();
    }
    throw error;
  }
}

/** Lists all active (non-revoked) push subscriptions owned by `userId`. */
export async function listPushSubscriptions(
  db: Db,
  userId: string,
): Promise<PushSubscriptionDto[]> {
  const rows = await db
    .select()
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt)))
    .orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id));
  return rows.map(toSubscriptionDto);
}

/**
 * Revokes an active subscription owned by `userId` (`revoked_at = now`, never deleted).
 * Foreign or nonexistent subscriptions return 404.
 */
export async function revokePushSubscription(
  db: Db,
  userId: string,
  subscriptionId: string,
  now: Temporal.Instant,
): Promise<RevokePushSubscriptionResponse> {
  const nowTs = instantToDbTimestamp(now);
  const [revoked] = await db
    .update(pushSubscriptions)
    .set({ revokedAt: nowTs })
    .where(
      and(
        eq(pushSubscriptions.id, subscriptionId),
        eq(pushSubscriptions.userId, userId),
        isNull(pushSubscriptions.revokedAt),
      ),
    )
    .returning({ id: pushSubscriptions.id, revokedAt: pushSubscriptions.revokedAt });
  if (!revoked || !revoked.revokedAt) {
    throw notFound();
  }
  return {
    id: revoked.id,
    revokedAt: formatDbTimestampIso(revoked.revokedAt),
  };
}

/** Records provider send outcome on `push_subscriptions` (shared by scheduler and `/push/test`). */
export async function applySubscriptionSendOutcome(
  tx: Pick<Db, 'update'>,
  subscriptionId: string,
  result: PushSendResult,
  now: Temporal.Instant,
): Promise<void> {
  const nowTs = instantToDbTimestamp(now);
  const nowIso = now.toString();
  if (result.outcome === 'accepted') {
    await tx
      .update(pushSubscriptions)
      .set({ lastSuccessAt: nowTs, failureCount: 0 })
      .where(eq(pushSubscriptions.id, subscriptionId));
  } else if (result.outcome === 'gone') {
    await tx
      .update(pushSubscriptions)
      .set({
        revokedAt: sql`COALESCE(${pushSubscriptions.revokedAt}, ${nowIso}::timestamptz)`,
        failureCount: sql`LEAST(${pushSubscriptions.failureCount} + 1, 32767)`,
      })
      .where(eq(pushSubscriptions.id, subscriptionId));
  } else {
    await tx
      .update(pushSubscriptions)
      .set({
        failureCount: sql`LEAST(${pushSubscriptions.failureCount} + 1, 32767)`,
      })
      .where(eq(pushSubscriptions.id, subscriptionId));
  }
}

/**
 * Sends a test push notification to all active subscriptions of `userId` through the same
 * delivery pipeline (provider + outbound policy + 404/410 revocation), without creating a job.
 */
export async function sendTestPushNotification(
  db: Db,
  userId: string,
  provider: PushProvider,
  now: Temporal.Instant,
  logger: Logger,
): Promise<PushTestResponse> {
  const activeSubs = await db
    .select()
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), isNull(pushSubscriptions.revokedAt)))
    .orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id));

  const payload = JSON.stringify(buildTestPushPayload());
  const results: PushTestResultItem[] = [];
  let accepted = 0;
  let failed = 0;
  let gone = 0;

  for (const sub of activeSubs) {
    const result = await provider.send(
      {
        id: sub.id,
        platform: sub.platform as PushPlatform,
        endpoint: sub.endpoint,
        p256dh: sub.p256dh,
        auth: sub.auth,
      },
      payload,
      { ttlSeconds: 300, urgency: 'normal' },
    );

    await applySubscriptionSendOutcome(db, sub.id, result, now);
    logger.info(
      {
        subscriptionId: sub.id,
        outcome: result.outcome,
        statusCode: result.statusCode,
        ...(result.error ? { error: result.error } : {}),
      },
      'test push notification sent',
    );

    if (result.outcome === 'accepted') accepted += 1;
    else if (result.outcome === 'gone') gone += 1;
    else failed += 1;

    results.push({
      subscriptionId: sub.id,
      outcome: result.outcome,
      statusCode: result.statusCode,
    });
  }

  return {
    attempted: activeSubs.length,
    accepted,
    failed,
    gone,
    results,
  };
}
