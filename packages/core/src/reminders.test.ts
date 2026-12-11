import { describe, expect, it } from 'vitest';
import {
  assertReminderCompatibleWithDateKind,
  computeReminderFireAt,
  RecurrenceValidationError,
  ReminderValidationError,
} from './index.js';

const pd = (s: string) => Temporal.PlainDate.from(s);
const pt = (s: string) => Temporal.PlainTime.from(s);

describe('computeReminderFireAt', () => {
  const datetimeReminderCases: ReadonlyArray<{
    readonly name: string;
    readonly dueDate: string;
    readonly dueTime: string;
    readonly taskTimeZone: string | null;
    readonly userTimeZone: string;
    readonly offsetMinutes: number;
    readonly expectedFireAt: string;
  }> = [
    {
      name: 'at time (offset 0) floating in Europe/Madrid',
      dueDate: '2026-01-15',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 0,
      expectedFireAt: '2026-01-15T08:00:00Z',
    },
    {
      name: '15 minutes before floating in Europe/Madrid',
      dueDate: '2026-01-15',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 15,
      expectedFireAt: '2026-01-15T07:45:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward nonexistent 02:30 (resolved 03:30+02:00) minus 30 min -> 01:00Z',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      expectedFireAt: '2026-03-29T01:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward 03:30+02:00 minus 60 min crosses DST gap -> 00:30Z (01:30+01:00)',
      dueDate: '2026-03-29',
      dueTime: '03:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 60,
      expectedFireAt: '2026-03-29T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward 03:30+02:00 minus 90 min is exact elapsed minutes -> 00:00Z (01:00+01:00)',
      dueDate: '2026-03-29',
      dueTime: '03:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 90,
      expectedFireAt: '2026-03-29T00:00:00Z',
    },
    {
      name: 'Europe/Madrid fall-back 03:00+01:00 minus 90 min is exact elapsed minutes -> 00:30Z (02:30+02:00)',
      dueDate: '2026-10-25',
      dueTime: '03:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 90,
      expectedFireAt: '2026-10-25T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before (1440 min) 2026-03-29 09:00 stays 09:00+01:00 (08:00Z)',
      dueDate: '2026-03-29',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-28T08:00:00Z',
    },
    {
      name: 'Europe/Madrid fall-back: 1 day before (1440 min) 2026-10-25 09:00 stays 09:00+02:00 (07:00Z)',
      dueDate: '2026-10-25',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-10-24T07:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before (1440 min) due 2026-03-29 02:30 (in DST gap) uses civil parts -> 2026-03-28 02:30+01:00 (01:30Z)',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-28T01:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day + 30 min before (1470 min) due 2026-03-29 02:30 -> 2026-03-28 02:00+01:00 (01:00Z)',
      dueDate: '2026-03-29',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1470,
      expectedFireAt: '2026-03-28T01:00:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day before 2026-03-30 02:30 lands in gap -> 2026-03-29 03:30+02:00 (01:30Z)',
      dueDate: '2026-03-30',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-03-29T01:30:00Z',
    },
    {
      name: 'Europe/Madrid fall-back: 1 day before 2026-10-26 02:30 lands in overlap -> first instant 02:30+02:00 (00:30Z)',
      dueDate: '2026-10-26',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1440,
      expectedFireAt: '2026-10-25T00:30:00Z',
    },
    {
      name: 'Europe/Madrid spring-forward: 1 day + 90 min before (1530 min) 2026-03-29 09:00 -> 2026-03-28 07:30+01:00 (06:30Z)',
      dueDate: '2026-03-29',
      dueTime: '09:00',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 1530,
      expectedFireAt: '2026-03-28T06:30:00Z',
    },
    {
      name: 'Europe/Madrid fall-back ambiguous 02:30 (first instant 00:30Z) minus 30 min -> 00:00Z',
      dueDate: '2026-10-25',
      dueTime: '02:30',
      taskTimeZone: null,
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      expectedFireAt: '2026-10-25T00:00:00Z',
    },
    {
      name: 'America/New_York spring-forward nonexistent 02:30 (resolved 03:30-04:00 = 07:30Z) minus 15 min -> 07:15Z',
      dueDate: '2026-03-08',
      dueTime: '02:30',
      taskTimeZone: 'America/New_York',
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 15,
      expectedFireAt: '2026-03-08T07:15:00Z',
    },
    {
      name: 'pinned America/New_York task fires relative to NY zone even when user is in Europe/Madrid',
      dueDate: '2026-07-10',
      dueTime: '09:00',
      taskTimeZone: 'America/New_York',
      userTimeZone: 'Europe/Madrid',
      offsetMinutes: 30,
      expectedFireAt: '2026-07-10T12:30:00Z',
    },
  ];

  it.each(datetimeReminderCases)(
    'datetime: $name',
    ({ dueDate, dueTime, taskTimeZone, userTimeZone, offsetMinutes, expectedFireAt }) => {
      const fireAt = computeReminderFireAt(
        {
          dateKind: 'datetime',
          dueDate: pd(dueDate),
          dueTime: pt(dueTime),
          timeZone: taskTimeZone,
        },
        { kind: 'offset', offsetMinutes },
        { userTimeZone },
      );
      expect(fireAt.toString()).toBe(expectedFireAt);
    },
  );

  const allDayReminderCases: ReadonlyArray<{
    readonly name: string;
    readonly dueDate: string;
    readonly daysBefore: number;
    readonly atTime: string | null;
    readonly defaultTime?: string;
    readonly userTimeZone: string;
    readonly expectedFireAt: string;
  }> = [
    {
      name: 'on the day at default 06:00 Europe/Madrid (winter CET +01:00)',
      dueDate: '2026-01-15',
      daysBefore: 0,
      atTime: null,
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-01-15T05:00:00Z',
    },
    {
      name: 'on the day with custom user default 08:30',
      dueDate: '2026-01-15',
      daysBefore: 0,
      atTime: null,
      defaultTime: '08:30',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-01-15T07:30:00Z',
    },
    {
      name: '1 day before at 09:00 crossing year boundary (2027-01-01 -> 2026-12-31)',
      dueDate: '2027-01-01',
      daysBefore: 1,
      atTime: '09:00',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-12-31T08:00:00Z',
    },
    {
      name: '2 days before 2026-03-30 at 06:00 crosses DST back into CET (+01:00)',
      dueDate: '2026-03-30',
      daysBefore: 2,
      atTime: '06:00',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-03-28T05:00:00Z',
    },
    {
      name: '1 day before 2026-03-30 at 06:00 lands on DST spring-forward day (CEST +02:00)',
      dueDate: '2026-03-30',
      daysBefore: 1,
      atTime: '06:00',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-03-29T04:00:00Z',
    },
    {
      name: 'on the day at nonexistent 02:30 on Europe/Madrid spring-forward shifts to 03:30+02:00',
      dueDate: '2026-03-29',
      daysBefore: 0,
      atTime: '02:30',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-03-29T01:30:00Z',
    },
    {
      name: 'on the day at ambiguous 02:30 on Europe/Madrid fall-back picks first instant (+02:00 = 00:30Z)',
      dueDate: '2026-10-25',
      daysBefore: 0,
      atTime: '02:30',
      userTimeZone: 'Europe/Madrid',
      expectedFireAt: '2026-10-25T00:30:00Z',
    },
    {
      name: '1 day before 2026-03-09 at 07:00 in America/New_York (on spring-forward day EDT -04:00)',
      dueDate: '2026-03-09',
      daysBefore: 1,
      atTime: '07:00',
      userTimeZone: 'America/New_York',
      expectedFireAt: '2026-03-08T11:00:00Z',
    },
  ];

  it.each(allDayReminderCases)(
    'allday: $name',
    ({ dueDate, daysBefore, atTime, defaultTime, userTimeZone, expectedFireAt }) => {
      const fireAt = computeReminderFireAt(
        { dateKind: 'allday', dueDate: pd(dueDate) },
        { kind: 'allday', daysBefore, atTime: atTime ? pt(atTime) : null },
        {
          userTimeZone,
          ...(defaultTime ? { defaultAllDayReminderTime: pt(defaultTime) } : {}),
        },
      );
      expect(fireAt.toString()).toBe(expectedFireAt);
    },
  );

  it('rejects incompatible reminder types and invalid bounds with typed ReminderValidationError', () => {
    const assertReminderError = (fn: () => unknown, expectedCode: string) => {
      try {
        fn();
        expect.unreachable('expected ReminderValidationError');
      } catch (err) {
        expect(err).toBeInstanceOf(ReminderValidationError);
        expect((err as ReminderValidationError).code).toBe(expectedCode);
      }
    };

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'none' },
          { kind: 'offset', offsetMinutes: 0 },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'incompatible_reminder_kind',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'none' },
          { kind: 'allday', daysBefore: 0, atTime: null },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'incompatible_reminder_kind',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'allday', dueDate: pd('2026-01-15') },
          { kind: 'offset', offsetMinutes: 10 },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'incompatible_reminder_kind',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
          { kind: 'allday', daysBefore: 1, atTime: null },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'incompatible_reminder_kind',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
          { kind: 'offset', offsetMinutes: -5 },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'invalid_offset_minutes',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
          { kind: 'offset', offsetMinutes: 1.5 },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'invalid_offset_minutes',
    );

    assertReminderError(
      () =>
        computeReminderFireAt(
          { dateKind: 'allday', dueDate: pd('2026-01-15') },
          { kind: 'allday', daysBefore: -1, atTime: null },
          { userTimeZone: 'Europe/Madrid' },
        ),
      'invalid_days_before',
    );

    expect(() =>
      assertReminderCompatibleWithDateKind('datetime', { kind: 'offset', offsetMinutes: 0 }),
    ).not.toThrow();
    expect(() =>
      assertReminderCompatibleWithDateKind('allday', {
        kind: 'allday',
        daysBefore: 0,
        atTime: null,
      }),
    ).not.toThrow();
    expect(() =>
      computeReminderFireAt(
        { dateKind: 'allday', dueDate: pd('2026-01-15') },
        { kind: 'allday', daysBefore: 0, atTime: null },
        { userTimeZone: '+01:00' },
      ),
    ).toThrow(RecurrenceValidationError);
  });
});
