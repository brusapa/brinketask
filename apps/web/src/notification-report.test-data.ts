import type { NotificationReportResponse } from '@brinketask/core';

export const reportFixture = {
  range: { from: '2026-03-16', to: '2026-03-29', days: 14, timeZone: 'Europe/Paris' },
  counts: {
    scheduled: 12,
    expired: 1,
    cancelled: 2,
    clicked: 3,
    actioned: 4,
    accepted: 14,
    failed: 1,
    gone: 2,
    expiredDeliveries: 1,
    actionedByAction: { complete: 1, snooze_10m: 2, snooze_1h: 0, snooze_tomorrow: 1 },
  },
  latency: {
    sampleCount: 14,
    p50Ms: 1200,
    p95Ms: 3000,
    maxMs: 4500,
    slaThresholdMs: 60000,
    within60sCount: 14,
    eligibleCount: 16,
    within60sShare: 0.875,
    slaMet: false,
  },
  daily: Array.from({ length: 14 }, (_, index) => {
    const active = index === 13;
    return {
      date: `2026-03-${16 + index}`,
      scheduled: active ? 12 : 0,
      expired: active ? 1 : 0,
      cancelled: active ? 2 : 0,
      clicked: active ? 3 : 0,
      actioned: active ? 4 : 0,
      accepted: active ? 14 : 0,
      failed: active ? 1 : 0,
      gone: active ? 2 : 0,
      expiredDeliveries: active ? 1 : 0,
      within60sCount: active ? 14 : 0,
      eligibleCount: active ? 16 : 0,
    };
  }),
} satisfies NotificationReportResponse;

const zeroDay = reportFixture.daily[0]!;
export const emptyReport = {
  ...reportFixture,
  counts: {
    scheduled: 0,
    expired: 0,
    cancelled: 0,
    clicked: 0,
    actioned: 0,
    accepted: 0,
    failed: 0,
    gone: 0,
    expiredDeliveries: 0,
    actionedByAction: { complete: 0, snooze_10m: 0, snooze_1h: 0, snooze_tomorrow: 0 },
  },
  latency: {
    sampleCount: 0,
    p50Ms: null,
    p95Ms: null,
    maxMs: null,
    slaThresholdMs: 60000,
    within60sCount: 0,
    eligibleCount: 0,
    within60sShare: null,
    slaMet: null,
  },
  daily: reportFixture.daily.map(({ date }) => ({ ...zeroDay, date })),
} satisfies NotificationReportResponse;
