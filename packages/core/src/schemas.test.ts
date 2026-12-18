import { describe, expect, it } from 'vitest';
import {
  allDayReminderInputSchema,
  computePinnedDueAt,
  computeReminderFireAt,
  dateKindSchema,
  isOverdue,
  isoPlainDateSchema,
  isoPlainTimeSchema,
  meInputSchema,
  meResponseSchema,
  meSchema,
  offsetReminderInputSchema,
  parseIsoPlainDate,
  parseIsoPlainTime,
  regionTimeZoneSchema,
  reminderInputSchema,
  remindersListInputSchema,
  repeatFromSchema,
  resolveTaskInstant,
  rruleStringSchema,
  taskCivilDateInProfileZone,
  taskDateInputSchema,
  taskRecurrenceInputSchema,
} from './index.js';

const STABLE_CODE_RE = /^[a-z][a-z0-9_]*$/;

function expectErrorCodes(
  result:
    { success: true } | { success: false; error: { issues: ReadonlyArray<{ message: string }> } },
  expectedCodes: readonly string[],
) {
  expect(result.success).toBe(false);
  if (result.success) return;
  const codes = result.error.issues.map((i) => i.message);
  for (const code of codes) {
    expect(code).toMatch(STABLE_CODE_RE);
  }
  expect(codes).toEqual(expect.arrayContaining([...expectedCodes]));
}

describe('Zod schemas (stable error codes, zero English UI strings)', () => {
  it('regionTimeZoneSchema normalizes links/aliases and emits invalid_time_zone on failure', () => {
    expect(regionTimeZoneSchema.parse('europe/madrid')).toBe('Europe/Madrid');
    expect(regionTimeZoneSchema.parse('US/Eastern')).toBe('America/New_York');
    expect(regionTimeZoneSchema.parse('Etc/UTC')).toBe('UTC');
    expectErrorCodes(regionTimeZoneSchema.safeParse('+01:00'), ['invalid_time_zone']);
    expectErrorCodes(regionTimeZoneSchema.safeParse('Etc/GMT+5'), ['invalid_time_zone']);
    expectErrorCodes(regionTimeZoneSchema.safeParse(123), ['invalid_time_zone']);
  });

  it('meResponseSchema accepts timeZone/locale as plain non-empty strings while meInputSchema validates preferences strictly', () => {
    const baseMe = {
      id: '01950000-0000-7000-8000-000000000001',
      displayName: 'Bruno',
      email: 'bruno@example.test',
      timeZone: 'Future/New_Zone',
      locale: 'en',
      weekStart: 1,
      dateFormat: 'dd/MM/yyyy' as const,
      timeFormat24h: true,
      defaultAlldayReminderTime: '06:00',
      theme: 'system' as const,
      version: 1,
    };

    const parsedResponse = meResponseSchema.parse(baseMe);
    expect(parsedResponse.timeZone).toBe('Future/New_Zone');
    expect(parsedResponse.dateFormat).toBe('dd/MM/yyyy');
    expect(parsedResponse.version).toBe(1);
    expect(meSchema).toBe(meResponseSchema);

    // Does not rewrite server-returned zone identifiers or reject future locales on read
    expect(
      meResponseSchema.parse({
        ...baseMe,
        displayName: null,
        email: null,
        timeZone: 'Asia/Calcutta',
        locale: 'en-GB',
        weekStart: 7,
        dateFormat: 'yyyy-MM-dd',
        timeFormat24h: false,
        defaultAlldayReminderTime: '23:59',
        theme: 'dark',
        version: 4,
      }),
    ).toMatchObject({
      timeZone: 'Asia/Calcutta',
      locale: 'en-GB',
      weekStart: 7,
      dateFormat: 'yyyy-MM-dd',
      timeFormat24h: false,
      defaultAlldayReminderTime: '23:59',
      theme: 'dark',
      version: 4,
    });

    // Accepts unknown future dateFormat, theme, and weekStart values on read so older clients stay compatible
    expect(
      meResponseSchema.parse({
        ...baseMe,
        dateFormat: 'dd.MM.yyyy',
        theme: 'high-contrast',
        weekStart: 'auto',
      }),
    ).toMatchObject({
      dateFormat: 'dd.MM.yyyy',
      theme: 'high-contrast',
      weekStart: 'auto',
    });
    expect(
      meResponseSchema.parse({
        ...baseMe,
        weekStart: 0,
      }).weekStart,
    ).toBe(0);

    // Empty strings or malformed defaultAlldayReminderTime / non-integer weekStart are rejected on response
    expect(meResponseSchema.safeParse({ ...baseMe, timeZone: '' }).success).toBe(false);
    expect(meResponseSchema.safeParse({ ...baseMe, dateFormat: '' }).success).toBe(false);
    expect(meResponseSchema.safeParse({ ...baseMe, theme: '' }).success).toBe(false);
    expect(meResponseSchema.safeParse({ ...baseMe, weekStart: '' }).success).toBe(false);
    expect(meResponseSchema.safeParse({ ...baseMe, weekStart: 1.5 }).success).toBe(false);
    expect(
      meResponseSchema.safeParse({ ...baseMe, defaultAlldayReminderTime: '06:00:00' }).success,
    ).toBe(false);

    // Input schema validates and canonicalizes timeZone and every preference field
    expect(
      meInputSchema.parse({
        version: 1,
        timeZone: 'Asia/Calcutta',
        locale: 'en',
        weekStart: 7,
        dateFormat: 'MM/dd/yyyy',
        timeFormat24h: false,
        defaultAlldayReminderTime: '08:30',
        theme: 'light',
      }),
    ).toEqual({
      version: 1,
      timeZone: 'Asia/Kolkata',
      locale: 'en',
      weekStart: 7,
      dateFormat: 'MM/dd/yyyy',
      timeFormat24h: false,
      defaultAlldayReminderTime: '08:30',
      theme: 'light',
    });

    // Partial updates with version succeed
    expect(meInputSchema.parse({ version: 2, theme: 'dark' })).toEqual({
      version: 2,
      theme: 'dark',
    });
    expect(meInputSchema.parse({ version: 3, dateFormat: 'yyyy-MM-dd' })).toEqual({
      version: 3,
      dateFormat: 'yyyy-MM-dd',
    });

    // Validation errors emit stable snake_case error codes only
    expectErrorCodes(meInputSchema.safeParse({ timeZone: 'Europe/Madrid' }), ['invalid_version']);
    expectErrorCodes(meInputSchema.safeParse({ version: 0, theme: 'dark' }), ['invalid_version']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1.5, theme: 'dark' }), ['invalid_version']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1 }), ['empty_patch']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, timeZone: '+01:00' }), [
      'invalid_time_zone',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, timeZone: 'SystemV/EST5' }), [
      'invalid_time_zone',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, locale: '' }), ['invalid_locale']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, locale: 'es' }), ['invalid_locale']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, weekStart: 0 }), ['invalid_week_start']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, weekStart: 8 }), ['invalid_week_start']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, weekStart: 1.5 }), [
      'invalid_week_start',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, weekStart: 'auto' }), [
      'invalid_week_start',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, dateFormat: 'DD/MM/YYYY' }), [
      'invalid_date_format',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, dateFormat: 'dd.MM.yyyy' }), [
      'invalid_date_format',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, timeFormat24h: 'yes' }), [
      'invalid_time_format_24h',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, defaultAlldayReminderTime: '6:00' }), [
      'invalid_default_allday_reminder_time',
    ]);
    expectErrorCodes(
      meInputSchema.safeParse({ version: 1, defaultAlldayReminderTime: '06:00:00' }),
      ['invalid_default_allday_reminder_time'],
    );
    expectErrorCodes(meInputSchema.safeParse({ version: 1, defaultAlldayReminderTime: '24:00' }), [
      'invalid_default_allday_reminder_time',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, theme: 'blue' }), ['invalid_theme']);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, theme: 'high-contrast' }), [
      'invalid_theme',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, timezone: 'Europe/Madrid' }), [
      'unknown_field',
    ]);
    expectErrorCodes(meInputSchema.safeParse({ version: 1, email: 'a@example.com' }), [
      'unknown_field',
    ]);
    expectErrorCodes(meInputSchema.safeParse(null), ['invalid_me_input']);
  });

  it('isoPlainDateSchema and isoPlainTimeSchema validate civil dates and wall-clock times', () => {
    expect(isoPlainDateSchema.parse('2024-02-29')).toBe('2024-02-29');
    expectErrorCodes(isoPlainDateSchema.safeParse('2026-02-29'), ['invalid_date']);
    expectErrorCodes(isoPlainDateSchema.safeParse('2026-02-30'), ['invalid_date']);
    expectErrorCodes(isoPlainDateSchema.safeParse(null), ['invalid_date']);

    expect(isoPlainTimeSchema.parse('06:00')).toBe('06:00');
    expect(isoPlainTimeSchema.parse('23:59:59')).toBe('23:59:59');
    expectErrorCodes(isoPlainTimeSchema.safeParse('24:00'), ['invalid_time']);
    expectErrorCodes(isoPlainTimeSchema.safeParse('09:00Z'), ['invalid_time']);
    expectErrorCodes(isoPlainTimeSchema.safeParse(42), ['invalid_time']);
  });

  it('dateKindSchema and taskDateInputSchema enforce date_kind invariants with stable codes', () => {
    expect(dateKindSchema.parse('allday')).toBe('allday');
    expectErrorCodes(dateKindSchema.safeParse('floating'), ['invalid_date_kind']);

    expect(taskDateInputSchema.parse({ dateKind: 'none' })).toEqual({
      dateKind: 'none',
      dueDate: null,
      dueTime: null,
      timeZone: null,
    });
    expect(taskDateInputSchema.parse({ dateKind: 'allday', dueDate: '2026-03-15' })).toEqual({
      dateKind: 'allday',
      dueDate: '2026-03-15',
      dueTime: null,
      timeZone: null,
    });
    expect(
      taskDateInputSchema.parse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
      }),
    ).toEqual({
      dateKind: 'datetime',
      dueDate: '2026-03-15',
      dueTime: '09:00',
      timeZone: null,
    });
    expect(
      taskDateInputSchema.parse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
        timeZone: 'US/Eastern',
      }),
    ).toEqual({
      dateKind: 'datetime',
      dueDate: '2026-03-15',
      dueTime: '09:00',
      timeZone: 'America/New_York',
    });

    expectErrorCodes(taskDateInputSchema.safeParse({ dateKind: 'bogus' }), ['invalid_date_kind']);
    expectErrorCodes(taskDateInputSchema.safeParse({ dateKind: 'none', dueDate: '2026-03-15' }), [
      'unexpected_due_date',
    ]);
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'allday',
        dueDate: '2026-03-15',
        dueTime: '09:00',
      }),
      ['unexpected_due_time'],
    );
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'allday',
        dueDate: '2026-03-15',
        timeZone: 'Europe/Madrid',
      }),
      ['unexpected_time_zone'],
    );
    expectErrorCodes(
      taskDateInputSchema.safeParse({ dateKind: 'datetime', dueDate: '2026-03-15' }),
      ['invalid_time'],
    );
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
        timeZone: '+02:00',
      }),
      ['invalid_time_zone'],
    );
    expectErrorCodes(regionTimeZoneSchema.safeParse('SystemV/EST5'), ['invalid_time_zone']);
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
        timeZone: 'SystemV/EST5',
      }),
      ['invalid_time_zone'],
    );
  });

  it('carries parsed zones from taskDateInputSchema through computePinnedDueAt and profile-zone helpers', () => {
    const parsedZones = [
      ['Asia/Calcutta', 'Asia/Kolkata'],
      ['Europe/Kiev', 'Europe/Kyiv'],
      ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
      ['US/Eastern', 'America/New_York'],
      ['EST5EDT', 'America/New_York'],
      ['CST6CDT', 'America/Chicago'],
      ['MST7MDT', 'America/Denver'],
      ['PST8PDT', 'America/Los_Angeles'],
      ['Etc/UTC', 'UTC'],
    ] as const;

    const now = Temporal.Instant.from('2026-03-15T12:00:00Z');
    for (const [rawZone, expectedZone] of parsedZones) {
      const parsed = taskDateInputSchema.parse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
        timeZone: rawZone,
      });
      expect(parsed.dateKind).toBe('datetime');
      if (parsed.dateKind !== 'datetime') continue;
      expect(parsed.timeZone).toBe(expectedZone);

      const dueDate = parseIsoPlainDate(parsed.dueDate);
      const dueTime = parseIsoPlainTime(parsed.dueTime);
      const pinnedDueAt = computePinnedDueAt(dueDate, dueTime, parsed.timeZone);
      expect(pinnedDueAt).not.toBeNull();

      const taskSpec = {
        dateKind: 'datetime' as const,
        dueDate,
        dueTime,
        timeZone: parsed.timeZone,
      };
      expect(resolveTaskInstant(taskSpec, 'Europe/Madrid')?.equals(pinnedDueAt!)).toBe(true);
      expect(taskCivilDateInProfileZone(taskSpec, parsed.timeZone!)?.toString()).toBe('2026-03-15');
      expect(typeof isOverdue(taskSpec, now, parsed.timeZone!)).toBe('boolean');

      const reminderFireAt = computeReminderFireAt(
        taskSpec,
        { kind: 'offset', offsetMinutes: 30 },
        { userTimeZone: 'Europe/Madrid' },
      );
      expect(reminderFireAt.equals(pinnedDueAt!.subtract({ minutes: 30 }))).toBe(true);
    }
  });

  it('rruleStringSchema and taskRecurrenceInputSchema canonicalize valid rules and reject disallowed completion parts', () => {
    expect(repeatFromSchema.parse('due')).toBe('due');
    expectErrorCodes(repeatFromSchema.safeParse('other'), ['invalid_repeat_from']);

    expect(rruleStringSchema.parse('freq=weekly;byday=mo,we,fr')).toBe(
      'FREQ=WEEKLY;BYDAY=MO,WE,FR',
    );
    expectErrorCodes(rruleStringSchema.safeParse('FREQ=HOURLY'), ['invalid_rrule']);
    expectErrorCodes(rruleStringSchema.safeParse('FREQ=YEARLY;INTERVAL=201'), ['invalid_rrule']);
    expectErrorCodes(rruleStringSchema.safeParse(123), ['invalid_rrule']);

    expect(
      taskRecurrenceInputSchema.parse({
        rrule: 'freq=daily;interval=3',
        repeatFrom: 'completion',
      }),
    ).toEqual({
      rrule: 'FREQ=DAILY;INTERVAL=3',
      repeatFrom: 'completion',
    });

    // Rejects default-valued WKST=MO and RSCALE=GREGORIAN;SKIP=OMIT before canonicalization strips them
    expectErrorCodes(
      taskRecurrenceInputSchema.safeParse({
        rrule: 'FREQ=WEEKLY;WKST=MO',
        repeatFrom: 'completion',
      }),
      ['invalid_rrule_for_completion_mode'],
    );
    expectErrorCodes(
      taskRecurrenceInputSchema.safeParse({
        rrule: 'RSCALE=GREGORIAN;SKIP=OMIT;FREQ=MONTHLY',
        repeatFrom: 'completion',
      }),
      ['invalid_rrule_for_completion_mode'],
    );
    expectErrorCodes(
      taskRecurrenceInputSchema.safeParse({
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=31',
        repeatFrom: 'completion',
      }),
      ['invalid_rrule_for_completion_mode'],
    );
    expectErrorCodes(
      taskRecurrenceInputSchema.safeParse({
        rrule: 'NOT_VALID',
        repeatFrom: 'due',
      }),
      ['invalid_rrule'],
    );
  });

  it('reminderInputSchema and remindersListInputSchema validate reminder bounds and max 5', () => {
    expect(reminderInputSchema.parse({ kind: 'offset', offsetMinutes: 0 })).toEqual({
      kind: 'offset',
      offsetMinutes: 0,
    });
    expect(reminderInputSchema.parse({ kind: 'allday', daysBefore: 1 })).toEqual({
      kind: 'allday',
      daysBefore: 1,
      atTime: null,
    });
    expect(reminderInputSchema.parse({ kind: 'allday', daysBefore: 0, atTime: '08:30' })).toEqual({
      kind: 'allday',
      daysBefore: 0,
      atTime: '08:30',
    });

    expectErrorCodes(reminderInputSchema.safeParse({ kind: 'location' }), [
      'invalid_reminder_kind',
    ]);
    expectErrorCodes(reminderInputSchema.safeParse({ kind: 'offset', offsetMinutes: -1 }), [
      'invalid_offset_minutes',
    ]);
    expectErrorCodes(reminderInputSchema.safeParse({ kind: 'offset', offsetMinutes: 999_999 }), [
      'offset_minutes_too_large',
    ]);
    expectErrorCodes(reminderInputSchema.safeParse({ kind: 'allday', daysBefore: -1 }), [
      'invalid_days_before',
    ]);
    expectErrorCodes(reminderInputSchema.safeParse({ kind: 'allday', daysBefore: 400 }), [
      'days_before_too_large',
    ]);
    expectErrorCodes(
      reminderInputSchema.safeParse({ kind: 'allday', daysBefore: 0, atTime: '99:00' }),
      ['invalid_time'],
    );

    const fiveReminders = Array.from({ length: 5 }, (_, i) => ({
      kind: 'offset' as const,
      offsetMinutes: i * 15,
    }));
    expect(remindersListInputSchema.parse(fiveReminders)).toHaveLength(5);

    const sixReminders = [...fiveReminders, { kind: 'offset' as const, offsetMinutes: 90 }];
    expectErrorCodes(remindersListInputSchema.safeParse(sixReminders), ['too_many_reminders']);
  });

  it('rejects unknown/misspelled keys and mixed reminder shapes with stable codes', () => {
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'datetime',
        dueDate: '2026-03-15',
        dueTime: '09:00',
        timezone: 'US/Eastern',
      }),
      ['unknown_field'],
    );
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'allday',
        dueDate: '2026-03-15',
        bogus: 1,
      }),
      ['unknown_field'],
    );
    expectErrorCodes(
      taskDateInputSchema.safeParse({
        dateKind: 'none',
        bogus: true,
      }),
      ['unknown_field'],
    );
    expectErrorCodes(
      taskRecurrenceInputSchema.safeParse({
        rrule: 'FREQ=DAILY',
        repeatFrom: 'due',
        bogus: 1,
      }),
      ['unknown_field'],
    );
    expectErrorCodes(
      reminderInputSchema.safeParse({
        kind: 'offset',
        offsetMinutes: 0,
        daysBefore: 2,
      }),
      ['invalid_reminder_shape'],
    );
    expectErrorCodes(
      reminderInputSchema.safeParse({
        kind: 'offset',
        offsetMinutes: 10,
        atTime: '09:00',
      }),
      ['invalid_reminder_shape'],
    );
    expectErrorCodes(
      reminderInputSchema.safeParse({
        kind: 'allday',
        daysBefore: 1,
        offsetMinutes: 15,
      }),
      ['invalid_reminder_shape'],
    );
    expectErrorCodes(
      reminderInputSchema.safeParse({
        kind: 'offset',
        offsetMinutes: 10,
        bogus: 1,
      }),
      ['unknown_field'],
    );
  });

  it('directly exported reminder schemas emit stable error codes without leaking English Zod defaults', () => {
    expectErrorCodes(offsetReminderInputSchema.safeParse({ kind: 'allday', offsetMinutes: 10 }), [
      'invalid_reminder_kind',
    ]);
    expectErrorCodes(allDayReminderInputSchema.safeParse({ kind: 'offset', daysBefore: 1 }), [
      'invalid_reminder_kind',
    ]);
    expectErrorCodes(offsetReminderInputSchema.safeParse(null), ['invalid_reminder']);
    expectErrorCodes(allDayReminderInputSchema.safeParse('bad'), ['invalid_reminder']);
    expectErrorCodes(
      offsetReminderInputSchema.safeParse({ kind: 'offset', offsetMinutes: Number.NaN }),
      ['invalid_offset_minutes'],
    );
    expectErrorCodes(offsetReminderInputSchema.safeParse({ kind: 'offset', offsetMinutes: 1.5 }), [
      'invalid_offset_minutes',
    ]);
    expectErrorCodes(allDayReminderInputSchema.safeParse({ kind: 'allday', daysBefore: 1.5 }), [
      'invalid_days_before',
    ]);
    expectErrorCodes(taskDateInputSchema.safeParse(null), ['invalid_date_kind']);
    expectErrorCodes(taskRecurrenceInputSchema.safeParse(null), ['invalid_recurrence']);
    expectErrorCodes(remindersListInputSchema.safeParse('not-an-array'), ['invalid_reminders']);
  });

  it('works without touching globalThis.Temporal for date, time, and time zone schemas', () => {
    const savedTemporal = globalThis.Temporal;
    (globalThis as unknown as { Temporal: unknown }).Temporal = undefined;
    try {
      expect(regionTimeZoneSchema.parse('US/Eastern')).toBe('America/New_York');
      expect(
        taskDateInputSchema.parse({
          dateKind: 'datetime',
          dueDate: '2026-03-29',
          dueTime: '02:30',
          timeZone: 'europe/madrid',
        }),
      ).toEqual({
        dateKind: 'datetime',
        dueDate: '2026-03-29',
        dueTime: '02:30',
        timeZone: 'Europe/Madrid',
      });
    } finally {
      (globalThis as unknown as { Temporal: unknown }).Temporal = savedTemporal;
    }
  });
});
