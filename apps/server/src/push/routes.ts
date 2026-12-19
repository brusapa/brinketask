import {
  createPushSubscriptionInputSchema,
  notificationActionRequestSchema,
  notificationClickRequestSchema,
  notificationReportQuerySchema,
  uuidSchema,
  type NotificationReportQuery,
  type PushConfigResponse,
} from '@brinketask/core';
import { Hono, type Context } from 'hono';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import type { AppEnv } from '../http/env.js';
import type { Logger } from '../logger.js';
import type { InstantClock } from '../tasks/clock.js';
import { ApiError, badRequest } from '../tasks/errors.js';
import { executeNotificationAction, recordNotificationClick } from './action-tokens.js';
import type { OutboundPolicy } from './outbound-policy.js';
import type { PushProvider } from './provider.js';
import { getNotificationReport } from './report.js';
import {
  listPushSubscriptions,
  revokePushSubscription,
  sendTestPushNotification,
  upsertPushSubscription,
} from './subscriptions.js';

export interface PushRoutesDeps {
  readonly db: Db;
  readonly now: InstantClock;
  readonly logger: Logger;
  /** Present when VAPID is configured; `undefined` disables push endpoints with 503 `push_not_configured`. */
  readonly push?:
    | {
        readonly vapidPublicKey: string;
        readonly provider: PushProvider;
        readonly outboundPolicy: OutboundPolicy;
      }
    | undefined;
}

function requireUserId(c: Context<AppEnv>): string {
  const session = c.get('session');
  if (!session) {
    throw new ApiError(401, 'unauthenticated');
  }
  return session.user.id;
}

function parseUuidParam(raw: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    throw badRequest('invalid_uuid');
  }
  return parsed.data;
}

async function parseJsonBody<T>(c: Context<AppEnv>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw badRequest('invalid_json');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw badRequest(first?.message ?? 'invalid_request');
  }
  return parsed.data;
}

function parseNotificationReportQuery(c: Context<AppEnv>): NotificationReportQuery {
  const raw: Record<string, unknown> = {};
  for (const [key, value] of new URL(c.req.url).searchParams.entries()) {
    const nextValue = Object.hasOwn(raw, key)
      ? Array.isArray(raw[key])
        ? [...(raw[key] as string[]), value]
        : [raw[key], value]
      : value;
    Object.defineProperty(raw, key, {
      value: nextValue,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  const parsed = notificationReportQuerySchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw badRequest(first?.message ?? 'invalid_report_query');
  }
  return parsed.data;
}

export function createPushApiRoutes({ db, now, logger, push }: PushRoutesDeps): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    await next();
  });

  // --- Push configuration & device subscriptions (session-authenticated) ---

  router.get('/push/config', (c) => {
    requireUserId(c);
    const body: PushConfigResponse = push
      ? { configured: true, publicKey: push.vapidPublicKey }
      : { configured: false, publicKey: null };
    return c.json(body, 200);
  });

  router.post('/push/subscriptions', async (c) => {
    const userId = requireUserId(c);
    if (!push) {
      throw new ApiError(503, 'push_not_configured');
    }
    const input = await parseJsonBody(c, createPushSubscriptionInputSchema);
    const fallbackUserAgent = c.req.header('user-agent') ?? '';
    const { subscription, created } = await upsertPushSubscription(
      db,
      userId,
      input,
      fallbackUserAgent,
      push.outboundPolicy,
      now(),
    );
    return c.json({ subscription }, created ? 201 : 200);
  });

  router.get('/push/subscriptions', async (c) => {
    const userId = requireUserId(c);
    if (!push) {
      throw new ApiError(503, 'push_not_configured');
    }
    const subscriptions = await listPushSubscriptions(db, userId);
    return c.json({ subscriptions }, 200);
  });

  router.delete('/push/subscriptions/:id', async (c) => {
    const userId = requireUserId(c);
    if (!push) {
      throw new ApiError(503, 'push_not_configured');
    }
    const subscriptionId = parseUuidParam(c.req.param('id'));
    const revoked = await revokePushSubscription(db, userId, subscriptionId, now());
    return c.json(revoked, 200);
  });

  router.post('/push/test', async (c) => {
    const userId = requireUserId(c);
    if (!push) {
      throw new ApiError(503, 'push_not_configured');
    }
    const result = await sendTestPushNotification(db, userId, push.provider, now(), logger);
    return c.json(result, 200);
  });

  // --- Notification delivery report (session-authenticated, caller's data only) ---

  router.get('/notifications/report', async (c) => {
    const userId = requireUserId(c);
    const query = parseNotificationReportQuery(c);
    const report = await getNotificationReport(db, userId, query, now(), logger);
    return c.json(report, 200);
  });

  // --- Cookie-free notification action & click endpoints (authenticated by action token) ---

  router.post('/notification-clicks', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw badRequest('invalid_json');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw badRequest('invalid_notification_click');
    }
    const parsed = notificationClickRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      if (first?.path[0] === 'token') {
        throw new ApiError(401, 'invalid_token');
      }
      throw badRequest(first?.message ?? 'invalid_notification_click');
    }
    const session = c.get('session');
    const result = await recordNotificationClick(
      db,
      {
        token: parsed.data.token,
        sessionUserId: session?.user.id ?? null,
      },
      now(),
    );
    return c.json(result, 200);
  });

  router.post('/notification-actions', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      throw badRequest('invalid_json');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw badRequest('invalid_notification_action');
    }
    const parsed = notificationActionRequestSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      // Unknown/malformed token returns 401; unknown fields or bad action return 400.
      if (first?.path[0] === 'token') {
        throw new ApiError(401, 'invalid_token');
      }
      throw badRequest(first?.message ?? 'invalid_notification_action');
    }
    const session = c.get('session');
    const result = await executeNotificationAction(
      db,
      {
        token: parsed.data.token,
        action: parsed.data.action,
        sessionUserId: session?.user.id ?? null,
      },
      now(),
    );
    return c.json(result, 200);
  });

  return router;
}
