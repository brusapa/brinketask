import { describe, expect, it } from 'vitest';
import {
  COMPACT_NOTIFICATION_ACTIONS,
  createPushSubscriptionInputSchema,
  NOTIFICATION_ACTIONS,
  NOTIFICATION_SLA_THRESHOLD_MS,
  notificationActionRequestSchema,
  notificationClickRequestSchema,
  notificationClickResponseSchema,
  notificationReportQuerySchema,
  notificationReportResponseSchema,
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

  it('validates notificationClickRequestSchema and notificationClickResponseSchema strictly', () => {
    expect(notificationClickRequestSchema.safeParse({ token: 'tok' }).success).toBe(true);
    const extra = notificationClickRequestSchema.safeParse({ token: 'tok', extra: 1 });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(extra.error.issues[0]?.message).toBe('unknown_field');
    }
    expect(notificationClickResponseSchema.safeParse({ status: 'recorded' }).success).toBe(true);
    expect(notificationClickResponseSchema.safeParse({ status: 'already_recorded' }).success).toBe(
      true,
    );
    expect(notificationClickResponseSchema.safeParse({ status: 'other' }).success).toBe(false);
  });

  it('validates notificationReportQuerySchema and notificationReportResponseSchema strictly', () => {
    expect(notificationReportQuerySchema.safeParse({}).success).toBe(true);
    expect(
      notificationReportQuerySchema.safeParse({ from: '2026-06-01', to: '2026-06-14' }).success,
    ).toBe(true);

    const badDate = notificationReportQuerySchema.safeParse({ from: '2026-02-30' });
    expect(badDate.success).toBe(false);
    if (!badDate.success) {
      expect(badDate.error.issues[0]?.message).toBe('invalid_date');
    }

    const extraQuery = notificationReportQuerySchema.safeParse({ from: '2026-06-01', foo: 'bar' });
    expect(extraQuery.success).toBe(false);
    if (!extraQuery.success) {
      expect(extraQuery.error.issues[0]?.message).toBe('unknown_field');
    }

    const validResponse = {
      range: { from: '2026-06-01', to: '2026-06-01', timeZone: 'Europe/Madrid', days: 1 },
      counts: {
        scheduled: 3,
        accepted: 2,
        failed: 0,
        gone: 1,
        expired: 0,
        expiredDeliveries: 1,
        cancelled: 0,
        clicked: 1,
        actioned: 1,
        actionedByAction: {
          complete: 1,
          snooze_10m: 0,
          snooze_1h: 0,
          snooze_tomorrow: 0,
        },
      },
      latency: {
        sampleCount: 2,
        p50Ms: 1200,
        p95Ms: 2400,
        maxMs: 2500,
        slaThresholdMs: NOTIFICATION_SLA_THRESHOLD_MS,
        within60sCount: 2,
        eligibleCount: 2,
        within60sShare: 1,
        slaMet: true,
      },
      daily: [
        {
          date: '2026-06-01',
          scheduled: 3,
          accepted: 2,
          failed: 0,
          gone: 1,
          expired: 0,
          expiredDeliveries: 1,
          cancelled: 0,
          clicked: 1,
          actioned: 1,
          within60sCount: 2,
          eligibleCount: 2,
        },
      ],
    };
    expect(notificationReportResponseSchema.safeParse(validResponse).success).toBe(true);
    expect(
      notificationReportResponseSchema.safeParse({ ...validResponse, extraField: true }).success,
    ).toBe(false);
  });
});
