import { z } from './zod.js';
import { RecurrenceValidationError, RRuleParseError } from './errors.js';
import {
  dateFormatSchema,
  defaultAlldayReminderTimeSchema,
  userLocaleSchema,
  userThemeSchema,
  versionSchema,
  weekStartSchema,
} from './me.js';
import { validateRepeatFromRule } from './recurrence.js';
import {
  MAX_REMINDER_DAYS_BEFORE,
  MAX_REMINDER_OFFSET_MINUTES,
  MAX_REMINDERS_PER_TASK,
} from './reminders.js';
import { formatRRule, parseRRule } from './rrule.js';
import { isValidIsoPlainDateString, isValidIsoPlainTimeString } from './temporal.js';
import { regionTimeZoneSchema } from './time-zone-schema.js';

export { regionTimeZoneSchema };

const REMINDER_VARIANT_KEYS: ReadonlySet<string> = new Set([
  'offsetMinutes',
  'daysBefore',
  'atTime',
]);

function strictObjectError(
  invalidObjectCode: string,
  unrecognizedKeysCode: string | ((keys: readonly string[]) => string) = 'unknown_field',
) {
  return (issue: { readonly code: string; readonly keys?: readonly string[] }): string => {
    if (issue.code === 'unrecognized_keys') {
      return typeof unrecognizedKeysCode === 'function'
        ? unrecognizedKeysCode(issue.keys ?? [])
        : unrecognizedKeysCode;
    }
    return invalidObjectCode;
  };
}

const reminderStrictError = strictObjectError('invalid_reminder', (keys) =>
  keys.some((key) => REMINDER_VARIANT_KEYS.has(key)) ? 'invalid_reminder_shape' : 'unknown_field',
);

/**
 * Zod schema for a strict civil date string (`YYYY-MM-DD`).
 * Emits stable error code `'invalid_date'`.
 */
export const isoPlainDateSchema = z
  .string({ error: 'invalid_date' })
  .refine(isValidIsoPlainDateString, { error: 'invalid_date' });

/**
 * Zod schema for a strict wall-clock time string (`HH:MM` or `HH:MM:SS`).
 * Emits stable error code `'invalid_time'`.
 */
export const isoPlainTimeSchema = z
  .string({ error: 'invalid_time' })
  .refine(isValidIsoPlainTimeString, { error: 'invalid_time' });

/** Zod schema for `tasks.date_kind`. Emits stable error code `'invalid_date_kind'`. */
export const dateKindSchema = z.enum(['none', 'allday', 'datetime'], {
  error: 'invalid_date_kind',
});

/**
 * Zod schema for the task date fields accepted by the API (`dateKind` + civil date/time +
 * optional pinned IANA time zone). Enforces cross-field invariants per DATA-MODEL.md and
 * emits stable error codes only.
 */
export const taskDateInputSchema = z.discriminatedUnion(
  'dateKind',
  [
    z.strictObject(
      {
        dateKind: z.literal('none', { error: 'invalid_date_kind' }),
        dueDate: z.null({ error: 'unexpected_due_date' }).optional().default(null),
        dueTime: z.null({ error: 'unexpected_due_time' }).optional().default(null),
        timeZone: z.null({ error: 'unexpected_time_zone' }).optional().default(null),
      },
      { error: strictObjectError('invalid_task_date') },
    ),
    z.strictObject(
      {
        dateKind: z.literal('allday', { error: 'invalid_date_kind' }),
        dueDate: isoPlainDateSchema,
        dueTime: z.null({ error: 'unexpected_due_time' }).optional().default(null),
        timeZone: z.null({ error: 'unexpected_time_zone' }).optional().default(null),
      },
      { error: strictObjectError('invalid_task_date') },
    ),
    z.strictObject(
      {
        dateKind: z.literal('datetime', { error: 'invalid_date_kind' }),
        dueDate: isoPlainDateSchema,
        dueTime: isoPlainTimeSchema,
        timeZone: regionTimeZoneSchema.nullable().optional().default(null),
      },
      { error: strictObjectError('invalid_task_date') },
    ),
  ],
  { error: 'invalid_date_kind' },
);

export type TaskDateInput = z.infer<typeof taskDateInputSchema>;

/** Zod schema for `tasks.repeat_from`. Emits stable error code `'invalid_repeat_from'`. */
export const repeatFromSchema = z.enum(['due', 'completion'], {
  error: 'invalid_repeat_from',
});

/**
 * Zod schema for an RFC 5545 / RFC 7529 RRULE string (strict create/update mode),
 * normalized via {@link formatRRule}. Emits stable error code `'invalid_rrule'`.
 */
export const rruleStringSchema = z.string({ error: 'invalid_rrule' }).transform((value, ctx) => {
  try {
    return formatRRule(parseRRule(value));
  } catch (err) {
    if (err instanceof RRuleParseError) {
      ctx.addIssue({ code: 'custom', message: err.code });
      return z.NEVER;
    }
    throw err;
  }
});

/**
 * Zod schema for recurrence fields (`rrule` + `repeatFrom`).
 *
 * Validates `repeatFrom = 'completion'` against the raw parsed RRULE BEFORE canonicalization,
 * so explicit default-valued parts like `WKST=MO` or `RSCALE=GREGORIAN;SKIP=OMIT` are
 * rejected with `'invalid_rrule_for_completion_mode'` per DECISIONS.md.
 */
export const taskRecurrenceInputSchema = z
  .strictObject(
    {
      rrule: z.string({ error: 'invalid_rrule' }),
      repeatFrom: repeatFromSchema,
    },
    { error: strictObjectError('invalid_recurrence') },
  )
  .transform((value, ctx) => {
    let parsed;
    try {
      parsed = parseRRule(value.rrule);
    } catch (err) {
      if (err instanceof RRuleParseError) {
        ctx.addIssue({ code: 'custom', path: ['rrule'], message: err.code });
        return z.NEVER;
      }
      throw err;
    }
    try {
      validateRepeatFromRule(parsed, value.repeatFrom);
    } catch (err) {
      if (err instanceof RecurrenceValidationError) {
        ctx.addIssue({ code: 'custom', path: ['rrule'], message: err.code });
        return z.NEVER;
      }
      throw err;
    }
    return {
      rrule: formatRRule(parsed),
      repeatFrom: value.repeatFrom,
    };
  });

export type TaskRecurrenceInput = z.infer<typeof taskRecurrenceInputSchema>;

/** Zod schema for datetime task reminders (`offsetMinutes >= 0`). */
export const offsetReminderInputSchema = z.strictObject(
  {
    kind: z.literal('offset', { error: 'invalid_reminder_kind' }),
    offsetMinutes: z
      .number({ error: 'invalid_offset_minutes' })
      .int({ error: 'invalid_offset_minutes' })
      .min(0, { error: 'invalid_offset_minutes' })
      .max(MAX_REMINDER_OFFSET_MINUTES, { error: 'offset_minutes_too_large' }),
  },
  { error: reminderStrictError },
);

/** Zod schema for all-day task reminders (`daysBefore >= 0`, optional `atTime`). */
export const allDayReminderInputSchema = z.strictObject(
  {
    kind: z.literal('allday', { error: 'invalid_reminder_kind' }),
    daysBefore: z
      .number({ error: 'invalid_days_before' })
      .int({ error: 'invalid_days_before' })
      .min(0, { error: 'invalid_days_before' })
      .max(MAX_REMINDER_DAYS_BEFORE, { error: 'days_before_too_large' }),
    atTime: isoPlainTimeSchema.nullable().optional().default(null),
  },
  { error: reminderStrictError },
);

/** Zod schema for a single reminder definition accepted by the API. */
export const reminderInputSchema = z.discriminatedUnion(
  'kind',
  [offsetReminderInputSchema, allDayReminderInputSchema],
  { error: 'invalid_reminder_kind' },
);

export type ReminderInput = z.infer<typeof reminderInputSchema>;

/** Zod schema for the list of reminders on a task (max 5 per SPEC-MVP §5.5). */
export const remindersListInputSchema = z
  .array(reminderInputSchema, { error: 'invalid_reminders' })
  .max(MAX_REMINDERS_PER_TASK, { error: 'too_many_reminders' });

/**
 * Zod schema for `PATCH /api/v1/me` profile and preference partial updates.
 * Requires `version` for optimistic concurrency (`409 version_conflict`), requires at least
 * one mutable field (`400 empty_patch`), rejects unknown keys (`400 unknown_field`), and
 * validates/canonicalizes `timeZone` through {@link regionTimeZoneSchema}.
 */
export const meInputSchema = z
  .strictObject(
    {
      version: versionSchema,
      timeZone: regionTimeZoneSchema.optional(),
      locale: userLocaleSchema.optional(),
      weekStart: weekStartSchema.optional(),
      dateFormat: dateFormatSchema.optional(),
      timeFormat24h: z.boolean({ error: 'invalid_time_format_24h' }).optional(),
      defaultAlldayReminderTime: defaultAlldayReminderTimeSchema.optional(),
      theme: userThemeSchema.optional(),
    },
    { error: strictObjectError('invalid_me_input') },
  )
  .refine(
    (v) =>
      v.timeZone !== undefined ||
      v.locale !== undefined ||
      v.weekStart !== undefined ||
      v.dateFormat !== undefined ||
      v.timeFormat24h !== undefined ||
      v.defaultAlldayReminderTime !== undefined ||
      v.theme !== undefined,
    { error: 'empty_patch' },
  );

export type MeInput = z.infer<typeof meInputSchema>;
