export const jobs = ['scheduled', 'expired', 'cancelled', 'clicked', 'actioned'] as const;
export const deliveries = ['accepted', 'failed', 'gone', 'expiredDeliveries'] as const;
export const actions = ['complete', 'snooze_10m', 'snooze_1h', 'snooze_tomorrow'] as const;
export const percentiles = ['p50Ms', 'p95Ms', 'maxMs'] as const;
export const dailyColumns = [...jobs, ...deliveries, 'within60sCount', 'eligibleCount'] as const;

export const reportMetrics = [...dailyColumns, ...actions, ...percentiles] as const;
