import { describe, expect, it } from 'vitest';
import {
  COMPACT_NOTIFICATION_ACTIONS,
  createPushSubscriptionInputSchema,
  NOTIFICATION_ACTIONS,
  notificationActionRequestSchema,
  pushNotificationPayloadSchema,
  snoozeReminderInputSchema,
} from './push-schemas.js';

describe('push and snooze schemas', () => {
  it('validates createPushSubscriptionInputSchema and rejects unknown fields', () => {
    const ok = createPushSubscriptionInputSchema.safeParse({
      endpoint: 'https://push.example.com/sub/1',
      keys: { p256dh: 'abc', auth: 'def' },
      deviceLabel: 'Laptop',
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.deviceLabel).toBe('Laptop');
    }

    const extra = createPushSubscriptionInputSchema.safeParse({
      endpoint: 'https://push.example.com/sub/1',
      keys: { p256dh: 'abc', auth: 'def' },
      unexpected: true,
    });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(extra.error.issues[0]?.message).toBe('unknown_field');
    }
  });

  it('validates snoozeReminderInputSchema presets and optional jobId', () => {
    for (const preset of ['10m', '1h', 'tomorrow'] as const) {
      expect(snoozeReminderInputSchema.safeParse({ preset }).success).toBe(true);
    }
    const invalid = snoozeReminderInputSchema.safeParse({ preset: '5m' });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.message).toBe('invalid_snooze_preset');
    }
  });

  it('validates notification action request and payload schemas', () => {
    expect(
      notificationActionRequestSchema.safeParse({ token: 'tok', action: 'complete' }).success,
    ).toBe(true);
    const payload = pushNotificationPayloadSchema.safeParse({
      title: 'Pay rent',
      body: 'Task reminder',
      tag: 'reminder:01950000-0000-7000-8000-000000000001',
      taskId: '01950000-0000-7000-8000-000000000002',
      token: 'secret-token',
      actions: NOTIFICATION_ACTIONS.map((action) => ({ action, title: action })),
      compactActions: [...COMPACT_NOTIFICATION_ACTIONS],
      url: '/tasks/01950000-0000-7000-8000-000000000002',
    });
    expect(payload.success).toBe(true);
  });
});
