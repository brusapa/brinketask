import {
  COMPACT_NOTIFICATION_ACTIONS,
  type PushNotificationActionDescriptor,
  type PushNotificationPayload,
} from '@brinketask/core';
import { uuidv7 } from '../db/uuid.js';

const MAX_TITLE_CHARS = 200;

export const REMINDER_NOTIFICATION_ACTIONS: readonly PushNotificationActionDescriptor[] = [
  { action: 'complete', title: 'Complete' },
  { action: 'snooze_10m', title: 'Snooze 10 min' },
  { action: 'snooze_1h', title: 'Snooze 1 h' },
  { action: 'snooze_tomorrow', title: 'Tomorrow' },
];

function truncatePlainText(value: string, maxChars: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars - 1)}…`;
}

/**
 * Builds the encrypted push notification payload for a reminder job.
 * Contains ONLY task title (plain text), body label, stable tag, task id, single-use token,
 * action descriptors (plus compact 2-button hint), and relative URL path — nothing else personal.
 */
export function buildReminderPushPayload(params: {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly tag: string;
  readonly token: string;
}): PushNotificationPayload {
  return {
    title: truncatePlainText(params.taskTitle, MAX_TITLE_CHARS),
    body: 'Task reminder',
    tag: params.tag,
    taskId: params.taskId,
    token: params.token,
    actions: [...REMINDER_NOTIFICATION_ACTIONS],
    compactActions: [...COMPACT_NOTIFICATION_ACTIONS],
    url: `/tasks/${params.taskId}`,
  };
}

/** Builds a test push payload (no reminder job, no action token). */
export function buildTestPushPayload(): PushNotificationPayload {
  return {
    title: 'BrinkeTask test notification',
    body: 'Push notifications are working on this device.',
    tag: `test:${uuidv7()}`,
    taskId: null,
    token: null,
    actions: [],
    compactActions: [],
    url: '/settings',
  };
}
