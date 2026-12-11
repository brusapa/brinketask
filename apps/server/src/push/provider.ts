import type { PushDeliveryOutcome, PushPlatform } from '@brinketask/core';

export interface PushSubscriptionTarget {
  readonly id: string;
  readonly platform: PushPlatform;
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

export interface PushSendOptions {
  /** Message TTL in seconds (RFC 8030). Defaults to 3600 (1 hour). */
  readonly ttlSeconds?: number | undefined;
  readonly urgency?: 'very-low' | 'low' | 'normal' | 'high' | undefined;
  readonly topic?: string | undefined;
}

export interface PushSendResult {
  readonly outcome: PushDeliveryOutcome;
  readonly statusCode: number | null;
  readonly error?: string | undefined;
  /** Suggested retry delay in seconds (e.g. from Retry-After on 429/503). */
  readonly retryAfterSeconds?: number | undefined;
}

/**
 * Push delivery provider abstraction so Web Push, FCM, and UnifiedPush share the same
 * scheduler and delivery-tracking pipeline (DECISIONS.md).
 */
export interface PushProvider {
  readonly platform: PushPlatform;
  send(
    subscription: PushSubscriptionTarget,
    payload: string,
    options?: PushSendOptions,
  ): Promise<PushSendResult>;
}
