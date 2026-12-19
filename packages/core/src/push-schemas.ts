import { z } from 'zod';
import { isoPlainDateSchema } from './schemas.js';
import { uuidSchema } from './task-schemas.js';

function strictObjectError(invalidObjectCode: string) {
  return (issue: { readonly code: string }): string =>
    issue.code === 'unrecognized_keys' ? 'unknown_field' : invalidObjectCode;
}

export const MAX_PUSH_ENDPOINT_LENGTH = 2048;
export const MAX_DEVICE_LABEL_LENGTH = 120;
export const MAX_USER_AGENT_LENGTH = 512;

export const pushPlatformSchema = z.enum(['webpush', 'fcm', 'unifiedpush'], {
  error: 'invalid_platform',
});
export type PushPlatform = z.infer<typeof pushPlatformSchema>;

export const NOTIFICATION_ACTIONS = [
  'complete',
  'snooze_10m',
  'snooze_1h',
  'snooze_tomorrow',
] as const;
export type NotificationAction = (typeof NOTIFICATION_ACTIONS)[number];

/** Actions the Service Worker should show when the platform only supports 2 buttons (SPEC §5.6). */
export const COMPACT_NOTIFICATION_ACTIONS: readonly NotificationAction[] = [
  'complete',
  'snooze_10m',
];

export const notificationActionSchema = z.enum(NOTIFICATION_ACTIONS, {
  error: 'unsupported_action',
});

export const SNOOZE_PRESETS = ['10m', '1h', 'tomorrow'] as const;
export type SnoozePreset = (typeof SNOOZE_PRESETS)[number];

export const snoozePresetSchema = z.enum(SNOOZE_PRESETS, {
  error: 'invalid_snooze_preset',
});

export const snoozeReminderInputSchema = z.strictObject(
  {
    preset: snoozePresetSchema,
    jobId: uuidSchema.optional(),
  },
  { error: strictObjectError('invalid_snooze_input') },
);
export type SnoozeReminderInput = z.infer<typeof snoozeReminderInputSchema>;

export const snoozeReminderResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('snoozed'),
    jobId: uuidSchema,
    snoozedFromJobId: uuidSchema,
    fireAt: z.string(),
  }),
  z.object({
    status: z.literal('already_handled'),
    jobId: uuidSchema,
    fireAt: z.string(),
  }),
]);
export type SnoozeReminderResponse = z.infer<typeof snoozeReminderResponseSchema>;

export const pushConfigResponseSchema = z.object({
  configured: z.boolean(),
  publicKey: z.string().nullable(),
});
export type PushConfigResponse = z.infer<typeof pushConfigResponseSchema>;

export const pushSubscriptionKeysInputSchema = z.strictObject(
  {
    p256dh: z
      .string({ error: 'invalid_subscription_keys' })
      .trim()
      .min(1, { error: 'invalid_subscription_keys' })
      .max(256, { error: 'invalid_subscription_keys' }),
    auth: z
      .string({ error: 'invalid_subscription_keys' })
      .trim()
      .min(1, { error: 'invalid_subscription_keys' })
      .max(128, { error: 'invalid_subscription_keys' }),
  },
  { error: strictObjectError('invalid_subscription_keys') },
);

export const createPushSubscriptionInputSchema = z.strictObject(
  {
    endpoint: z
      .string({ error: 'invalid_endpoint' })
      .trim()
      .min(1, { error: 'invalid_endpoint' })
      .max(MAX_PUSH_ENDPOINT_LENGTH, { error: 'endpoint_too_long' }),
    keys: pushSubscriptionKeysInputSchema,
    deviceLabel: z
      .string({ error: 'invalid_device_label' })
      .trim()
      .min(1, { error: 'invalid_device_label' })
      .max(MAX_DEVICE_LABEL_LENGTH, { error: 'device_label_too_long' })
      .nullable()
      .optional()
      .default(null),
    userAgent: z
      .string({ error: 'invalid_user_agent' })
      .trim()
      .max(MAX_USER_AGENT_LENGTH, { error: 'user_agent_too_long' })
      .optional(),
  },
  { error: strictObjectError('invalid_subscription') },
);
export type CreatePushSubscriptionInput = z.infer<typeof createPushSubscriptionInputSchema>;

export const pushSubscriptionResponseSchema = z.object({
  id: uuidSchema,
  platform: pushPlatformSchema,
  deviceLabel: z.string().nullable(),
  userAgent: z.string(),
  createdAt: z.string(),
  lastSuccessAt: z.string().nullable(),
  failureCount: z.number().int().min(0),
});
export type PushSubscriptionDto = z.infer<typeof pushSubscriptionResponseSchema>;

export const pushSubscriptionsResponseSchema = z.object({
  subscriptions: z.array(pushSubscriptionResponseSchema),
});
export type PushSubscriptionsResponse = z.infer<typeof pushSubscriptionsResponseSchema>;

export const revokePushSubscriptionResponseSchema = z.object({
  id: uuidSchema,
  revokedAt: z.string(),
});
export type RevokePushSubscriptionResponse = z.infer<typeof revokePushSubscriptionResponseSchema>;

export const pushDeliveryOutcomeSchema = z.enum(['accepted', 'gone', 'retryable', 'failed']);
export type PushDeliveryOutcome = z.infer<typeof pushDeliveryOutcomeSchema>;

export const pushTestResultItemSchema = z.object({
  subscriptionId: uuidSchema,
  outcome: pushDeliveryOutcomeSchema,
  statusCode: z.number().int().nullable(),
});
export type PushTestResultItem = z.infer<typeof pushTestResultItemSchema>;

export const pushTestResponseSchema = z.object({
  attempted: z.number().int().min(0),
  accepted: z.number().int().min(0),
  failed: z.number().int().min(0),
  gone: z.number().int().min(0),
  results: z.array(pushTestResultItemSchema),
});
export type PushTestResponse = z.infer<typeof pushTestResponseSchema>;

export const pushNotificationActionDescriptorSchema = z.object({
  action: notificationActionSchema,
  title: z.string().min(1),
});
export type PushNotificationActionDescriptor = z.infer<
  typeof pushNotificationActionDescriptorSchema
>;

/** Encrypted JSON payload delivered to the Service Worker. Contains no personal info beyond task title. */
export const pushNotificationPayloadSchema = z.object({
  title: z.string(),
  body: z.string(),
  tag: z.string().min(1),
  taskId: uuidSchema.nullable(),
  token: z.string().nullable(),
  actions: z.array(pushNotificationActionDescriptorSchema),
  compactActions: z.array(notificationActionSchema),
  url: z.string().min(1),
});
export type PushNotificationPayload = z.infer<typeof pushNotificationPayloadSchema>;

/** Raw request body shape for `POST /api/v1/notification-actions` (token/action semantics validated by server). */
export const notificationActionRequestSchema = z.strictObject(
  {
    token: z.string({ error: 'invalid_token' }),
    action: z.string({ error: 'unsupported_action' }),
  },
  { error: strictObjectError('invalid_notification_action') },
);
export type NotificationActionRequest = z.infer<typeof notificationActionRequestSchema>;

export const notificationActionResponseSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('handled'),
    action: notificationActionSchema,
    taskId: uuidSchema,
    snoozedUntil: z.string().optional(),
  }),
  z.object({
    status: z.literal('already_handled'),
  }),
  z.object({
    status: z.literal('stale'),
  }),
  z.object({
    status: z.literal('needs_app'),
    taskId: uuidSchema,
    url: z.string(),
  }),
]);
export type NotificationActionResponse = z.infer<typeof notificationActionResponseSchema>;

/** Request body for `POST /api/v1/notification-clicks` (body click opened the app). */
export const notificationClickRequestSchema = z.strictObject(
  {
    token: z.string({ error: 'invalid_token' }),
  },
  { error: strictObjectError('invalid_notification_click') },
);
export type NotificationClickRequest = z.infer<typeof notificationClickRequestSchema>;

export const notificationClickResponseSchema = z.strictObject(
  {
    status: z.enum(['recorded', 'already_recorded']),
  },
  { error: strictObjectError('invalid_notification_click_response') },
);
export type NotificationClickResponse = z.infer<typeof notificationClickResponseSchema>;

// --- Notification delivery report (`GET /api/v1/notifications/report`) --------------------------

export const NOTIFICATION_REPORT_DEFAULT_DAYS = 14;
export const NOTIFICATION_REPORT_MAX_DAYS = 90;
export const NOTIFICATION_SLA_THRESHOLD_MS = 60_000;

export const notificationReportQuerySchema = z.strictObject(
  {
    from: isoPlainDateSchema.optional(),
    to: isoPlainDateSchema.optional(),
  },
  { error: strictObjectError('invalid_report_query') },
);
export type NotificationReportQuery = z.infer<typeof notificationReportQuerySchema>;

export const notificationActionCountsSchema = z.strictObject(
  {
    complete: z.number().int().min(0),
    snooze_10m: z.number().int().min(0),
    snooze_1h: z.number().int().min(0),
    snooze_tomorrow: z.number().int().min(0),
  },
  { error: strictObjectError('invalid_action_counts') },
);
export type NotificationActionCountsDto = z.infer<typeof notificationActionCountsSchema>;

export const notificationReportCountsSchema = z.strictObject(
  {
    scheduled: z.number().int().min(0),
    accepted: z.number().int().min(0),
    failed: z.number().int().min(0),
    gone: z.number().int().min(0),
    expired: z.number().int().min(0),
    cancelled: z.number().int().min(0),
    clicked: z.number().int().min(0),
    actioned: z.number().int().min(0),
    actionedByAction: notificationActionCountsSchema,
  },
  { error: strictObjectError('invalid_report_counts') },
);
export type NotificationReportCountsDto = z.infer<typeof notificationReportCountsSchema>;

export const notificationReportLatencySchema = z.strictObject(
  {
    sampleCount: z.number().int().min(0),
    p50Ms: z.number().int().min(0).nullable(),
    p95Ms: z.number().int().min(0).nullable(),
    maxMs: z.number().int().min(0).nullable(),
    slaThresholdMs: z.literal(NOTIFICATION_SLA_THRESHOLD_MS),
    within60sCount: z.number().int().min(0),
    eligibleCount: z.number().int().min(0),
    within60sShare: z.number().min(0).max(1).nullable(),
    slaMet: z.boolean().nullable(),
  },
  { error: strictObjectError('invalid_report_latency') },
);
export type NotificationReportLatencyDto = z.infer<typeof notificationReportLatencySchema>;

export const notificationReportDailyEntrySchema = z.strictObject(
  {
    date: isoPlainDateSchema,
    scheduled: z.number().int().min(0),
    accepted: z.number().int().min(0),
    failed: z.number().int().min(0),
    gone: z.number().int().min(0),
    expired: z.number().int().min(0),
    cancelled: z.number().int().min(0),
    clicked: z.number().int().min(0),
    actioned: z.number().int().min(0),
    within60sCount: z.number().int().min(0),
    eligibleCount: z.number().int().min(0),
  },
  { error: strictObjectError('invalid_report_daily_entry') },
);
export type NotificationReportDailyEntryDto = z.infer<typeof notificationReportDailyEntrySchema>;

export const notificationReportRangeSchema = z.strictObject(
  {
    from: isoPlainDateSchema,
    to: isoPlainDateSchema,
    timeZone: z.string().min(1),
    days: z.number().int().min(1).max(NOTIFICATION_REPORT_MAX_DAYS),
  },
  { error: strictObjectError('invalid_report_range') },
);
export type NotificationReportRangeDto = z.infer<typeof notificationReportRangeSchema>;

export const notificationReportResponseSchema = z.strictObject(
  {
    range: notificationReportRangeSchema,
    counts: notificationReportCountsSchema,
    latency: notificationReportLatencySchema,
    daily: z.array(notificationReportDailyEntrySchema),
  },
  { error: strictObjectError('invalid_report_response') },
);
export type NotificationReportResponse = z.infer<typeof notificationReportResponseSchema>;
