import { z } from './zod.js';

/** Supported display date formats shared between server and web (default `'dd/MM/yyyy'`). */
export const DATE_FORMATS = ['dd/MM/yyyy', 'MM/dd/yyyy', 'yyyy-MM-dd'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const DEFAULT_DATE_FORMAT: DateFormat = 'dd/MM/yyyy';

/** Supported UI themes (`SPEC-MVP.md` §5.8). */
export const USER_THEMES = ['system', 'light', 'dark'] as const;
export type UserTheme = (typeof USER_THEMES)[number];

/** Locales accepted in the MVP (`SPEC-MVP.md` §2 / §5.8). */
export const SUPPORTED_LOCALES = ['en'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

const HH_MM_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** Optimistic-concurrency version integer (>= 1). */
export const versionSchema = z
  .number({ error: 'invalid_version' })
  .int({ error: 'invalid_version' })
  .min(1, { error: 'invalid_version' });

/** ISO weekday for week start (1 = Monday .. 7 = Sunday). */
export const weekStartSchema = z
  .number({ error: 'invalid_week_start' })
  .int({ error: 'invalid_week_start' })
  .min(1, { error: 'invalid_week_start' })
  .max(7, { error: 'invalid_week_start' });

/** Closed enum of supported date formats. Emits `'invalid_date_format'`. */
export const dateFormatSchema = z.enum(DATE_FORMATS, {
  error: 'invalid_date_format',
});

/** Closed enum of supported themes. Emits `'invalid_theme'`. */
export const userThemeSchema = z.enum(USER_THEMES, {
  error: 'invalid_theme',
});

/** Closed enum of MVP-supported locales (`'en'`). Emits `'invalid_locale'`. */
export const userLocaleSchema = z.enum(SUPPORTED_LOCALES, {
  error: 'invalid_locale',
});

/** Strict 24-hour wall-clock `HH:MM` time string (`00:00`..`23:59`). Emits `'invalid_default_allday_reminder_time'`. */
export const defaultAlldayReminderTimeSchema = z
  .string({ error: 'invalid_default_allday_reminder_time' })
  .regex(HH_MM_TIME_RE, { error: 'invalid_default_allday_reminder_time' });

/**
 * Response body of `GET /api/v1/me` and `PATCH /api/v1/me`: the signed-in user's profile
 * and preferences.
 *
 * Accepts `timeZone`, `locale`, `dateFormat`, `theme`, and `weekStart` loosely on read so
 * browser clients do not reject future server-added enum/preference values or suffer ICU skew,
 * while {@link meInputSchema} enforces the strict write enums and bounds.
 */
export const meResponseSchema = z.object({
  id: z.uuid(),
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  timeZone: z.string().min(1),
  locale: z.string().min(1),
  weekStart: z.union([z.number().int(), z.string().min(1)]),
  dateFormat: z.string().min(1),
  timeFormat24h: z.boolean(),
  defaultAlldayReminderTime: defaultAlldayReminderTimeSchema,
  theme: z.string().min(1),
  version: versionSchema,
});

/** Alias for {@link meResponseSchema}. */
export const meSchema = meResponseSchema;

export type Me = z.infer<typeof meResponseSchema>;
