import { describe, expect, it } from 'vitest';
import {
  computePinnedDueAt,
  computeReminderFireAt,
  computeSnoozeFireAt,
  computeSnoozeTomorrow,
  isOverdue,
  parseIsoPlainDate,
  parseIsoPlainTime,
  RecurrenceValidationError,
  ReminderValidationError,
  resolveTaskInstant,
  taskCivilDateInProfileZone,
  type TaskDateSpec,
} from './index.js';

const pd = (s: string) => Temporal.PlainDate.from(s);
const pt = (s: string) => Temporal.PlainTime.from(s);
const inst = (s: string) => Temporal.Instant.from(s);

describe('computePinnedDueAt & resolveTaskInstant', () => {
  it('computes due_at only for pinned tasks and returns null for floating tasks', () => {
    expect(computePinnedDueAt(pd('2026-01-15'), pt('09:00'), null)).toBeNull();
    expect(computePinnedDueAt(pd('2026-01-15'), pt('09:00'), undefined)).toBeNull();
    expect(computePinnedDueAt(pd('2026-01-15'), pt('09:00'), 'America/New_York')?.toString()).toBe(
      '2026-01-15T14:00:00Z',
    );
    expect(computePinnedDueAt(pd('2026-03-29'), pt('02:30'), 'Europe/Madrid')?.toString()).toBe(
      '2026-03-29T01:30:00Z',
    );
  });

  it('resolveTaskInstant resolves floating in profileZone and pinned in task zone', () => {
    expect(resolveTaskInstant({ dateKind: 'none' }, 'Europe/Madrid')).toBeNull();
    expect(
      resolveTaskInstant({ dateKind: 'allday', dueDate: pd('2026-01-15') }, 'Europe/Madrid'),
    ).toBeNull();
    expect(
      resolveTaskInstant(
        { dateKind: 'datetime', dueDate: pd('2026-01-15'), dueTime: pt('09:00'), timeZone: null },
        'Europe/Madrid',
      )?.toString(),
    ).toBe('2026-01-15T08:00:00Z');
    expect(
      resolveTaskInstant(
        {
          dateKind: 'datetime',
          dueDate: pd('2026-01-15'),
          dueTime: pt('09:00'),
          timeZone: 'US/Eastern',
        },
        'Europe/Madrid',
      )?.toString(),
    ).toBe('2026-01-15T14:00:00Z');
  });
});

describe('taskCivilDateInProfileZone', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly task: TaskDateSpec;
    readonly profileZone: string;
    readonly expected: string | null;
  }> = [
    {
      name: 'none returns null',
      task: { dateKind: 'none' },
      profileZone: 'Europe/Madrid',
      expected: null,
    },
    {
      name: 'allday returns its civil date directly',
      task: { dateKind: 'allday', dueDate: pd('2026-05-10') },
      profileZone: 'America/New_York',
      expected: '2026-05-10',
    },
    {
      name: 'floating datetime returns civil date in profile zone',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-03-29'),
        dueTime: pt('02:30'),
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      expected: '2026-03-29',
    },
    {
      name: 'pinned NY 22:00 converts to next civil day in Europe/Madrid (04:00+01:00)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('22:00'),
        timeZone: 'America/New_York',
      },
      profileZone: 'Europe/Madrid',
      expected: '2026-01-16',
    },
    {
      name: 'pinned Tokyo 01:00 converts to previous civil day in Europe/Madrid (17:00+01:00)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('01:00'),
        timeZone: 'Asia/Tokyo',
      },
      profileZone: 'Europe/Madrid',
      expected: '2026-01-14',
    },
  ];

  it.each(cases)('$name', ({ task, profileZone, expected }) => {
    expect(taskCivilDateInProfileZone(task, profileZone)?.toString() ?? null).toBe(expected);
  });
});

describe('isOverdue', () => {
  const cases: ReadonlyArray<{
    readonly name: string;
    readonly task: TaskDateSpec;
    readonly now: string;
    readonly profileZone: string;
    readonly expected: boolean;
  }> = [
    {
      name: 'task without date is never overdue',
      task: { dateKind: 'none' },
      now: '2026-01-15T12:00:00Z',
      profileZone: 'Europe/Madrid',
      expected: false,
    },
    {
      name: 'all-day task yesterday is overdue',
      task: { dateKind: 'allday', dueDate: pd('2026-01-14') },
      now: '2026-01-15T00:01:00Z', // 01:01 Madrid on Jan 15
      profileZone: 'Europe/Madrid',
      expected: true,
    },
    {
      name: 'all-day task today is NOT overdue even at 23:59 local',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      now: '2026-01-15T22:59:59Z', // 23:59:59+01:00 Madrid
      profileZone: 'Europe/Madrid',
      expected: false,
    },
    {
      name: 'all-day task respects profile zone midnight boundary',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      now: '2026-01-15T23:00:00Z', // 00:00:00+01:00 Jan 16 in Madrid!
      profileZone: 'Europe/Madrid',
      expected: true,
    },
    {
      name: 'all-day task at same UTC instant is NOT overdue in America/New_York (18:00 Jan 15)',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      now: '2026-01-15T23:00:00Z',
      profileZone: 'America/New_York',
      expected: false,
    },
    {
      name: 'floating datetime task is NOT overdue before its instant',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      now: '2026-01-15T07:59:59Z',
      profileZone: 'Europe/Madrid',
      expected: false,
    },
    {
      name: 'floating datetime task is NOT overdue at exact instant equality',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      now: '2026-01-15T08:00:00Z',
      profileZone: 'Europe/Madrid',
      expected: false,
    },
    {
      name: 'floating datetime task IS overdue 1 second after its instant',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      now: '2026-01-15T08:00:01Z',
      profileZone: 'Europe/Madrid',
      expected: true,
    },
    {
      name: 'floating datetime task re-evaluates after profile zone changes',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      now: '2026-01-15T10:00:00Z', // 11:00 Madrid (overdue), 05:00 NY (not overdue)
      profileZone: 'America/New_York',
      expected: false,
    },
    {
      name: 'pinned datetime task uses pinned zone regardless of profile zone',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: 'America/New_York', // 14:00Z
      },
      now: '2026-01-15T13:59:00Z',
      profileZone: 'Europe/Madrid',
      expected: false,
    },
    {
      name: 'pinned datetime task is overdue after pinned instant passes',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: 'America/New_York', // 14:00Z
      },
      now: '2026-01-15T14:01:00Z',
      profileZone: 'Europe/Madrid',
      expected: true,
    },
    {
      name: 'Europe/Madrid fall-back ambiguous 02:30 uses first instant (00:30Z)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-10-25'),
        dueTime: pt('02:30'),
        timeZone: null,
      },
      now: '2026-10-25T00:31:00Z',
      profileZone: 'Europe/Madrid',
      expected: true,
    },
  ];

  it.each(cases)('$name', ({ task, now, profileZone, expected }) => {
    expect(isOverdue(task, inst(now), profileZone)).toBe(expected);
  });
});

describe('computeSnoozeTomorrow & computeSnoozeFireAt', () => {
  const tomorrowCases: ReadonlyArray<{
    readonly name: string;
    readonly task: TaskDateSpec;
    readonly reminderFireAt: string;
    readonly now?: string;
    readonly userTimeZone: string;
    readonly defaultTime?: string;
    readonly expected: string;
  }> = [
    {
      name: 'all-day task snoozes to tomorrow at default 06:00 in profile zone',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      reminderFireAt: '2026-01-15T05:00:00Z', // 06:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-16T05:00:00Z',
    },
    {
      name: 'all-day task uses custom defaultAllDayReminderTime when provided',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      reminderFireAt: '2026-01-15T07:30:00Z', // 08:30 Madrid
      userTimeZone: 'Europe/Madrid',
      defaultTime: '08:30',
      expected: '2026-01-16T07:30:00Z',
    },
    {
      name: 'all-day reminder fired March 1 06:00 UTC, acted March 2 08:00 UTC -> March 3 06:00 UTC (never in the past)',
      task: { dateKind: 'allday', dueDate: pd('2026-03-01') },
      reminderFireAt: '2026-03-01T06:00:00Z',
      now: '2026-03-02T08:00:00Z',
      userTimeZone: 'UTC',
      expected: '2026-03-03T06:00:00Z',
    },
    {
      name: 'floating datetime task at-time reminder snoozes to tomorrow at the same wall-clock time',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:30'),
        timeZone: null,
      },
      reminderFireAt: '2026-01-15T08:30:00Z', // 09:30+01:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-16T08:30:00Z',
    },
    {
      name: '30 min before 09:00 reminder snoozed to Tomorrow fires at 08:30 the next day',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-01-15T07:30:00Z', // 08:30+01:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-16T07:30:00Z', // 08:30+01:00 Madrid (NOT 09:00)
    },
    {
      name: 'timed reminder fired 23:50 and acted on at 00:10 the next civil day -> civil day after action at 23:50',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('23:50'),
        timeZone: null,
      },
      reminderFireAt: '2026-01-15T22:50:00Z', // 23:50+01:00 Jan 15 Madrid
      now: '2026-01-15T23:10:00Z', // 00:10+01:00 Jan 16 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-17T22:50:00Z', // 23:50+01:00 Jan 17 Madrid
    },
    {
      name: 'timed reminder fired March 1 08:30 and acted on March 2 10:00 -> March 3 08:30 (never in the past)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-03-01'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-03-01T07:30:00Z', // 08:30+01:00 Mar 1 Madrid
      now: '2026-03-02T09:00:00Z', // 10:00+01:00 Mar 2 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-03-03T07:30:00Z', // 08:30+01:00 Mar 3 Madrid
    },
    {
      name: 'non-zero offset (30 min before 09:00) across Europe/Madrid spring-forward keeps 08:30 local',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-03-28'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-03-28T07:30:00Z', // 08:30+01:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-03-29T06:30:00Z', // 08:30+02:00 Madrid (23h day)
    },
    {
      name: 'non-zero offset (30 min before 03:00) landing in Europe/Madrid spring-forward gap shifts 02:30 -> 03:30+02:00',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-03-28'),
        dueTime: pt('03:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-03-28T01:30:00Z', // 02:30+01:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-03-29T01:30:00Z', // 03:30+02:00 Madrid (gap shifted forward)
    },
    {
      name: 'non-zero offset (30 min before 09:00) across Europe/Madrid fall-back keeps 08:30 local',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-10-24'),
        dueTime: pt('09:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-10-24T06:30:00Z', // 08:30+02:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-10-25T07:30:00Z', // 08:30+01:00 Madrid (25h day)
    },
    {
      name: 'non-zero offset (30 min before 03:00) landing in Europe/Madrid fall-back overlap picks first instant (00:30Z)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-10-24'),
        dueTime: pt('03:00'),
        timeZone: null,
      },
      reminderFireAt: '2026-10-24T00:30:00Z', // 02:30+02:00 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-10-25T00:30:00Z', // 02:30+02:00 Madrid (first instant)
    },
    {
      name: 'pinned NY 21:00 task with 30-min reminder (20:30 NY = 02:30 Madrid) snoozes to next day 20:30 NY',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('21:00'),
        timeZone: 'America/New_York',
      },
      reminderFireAt: '2026-01-16T01:30:00Z', // 20:30 Jan 15 NY = 02:30 Jan 16 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-17T01:30:00Z', // 20:30 Jan 16 NY = 02:30 Jan 17 Madrid
    },
    {
      name: 'pinned NY reminder fired 23:50 NY and acted 00:10 next day NY -> civil day after action in NY at 23:50 NY',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('23:50'),
        timeZone: 'America/New_York',
      },
      reminderFireAt: '2026-01-16T04:50:00Z', // 23:50 Jan 15 NY
      now: '2026-01-16T05:10:00Z', // 00:10 Jan 16 NY
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-18T04:50:00Z', // 23:50 Jan 17 NY
    },
    {
      name: 'timed reminder across cross-midnight fall-back (America/St_Johns 2009-11-01 00:00) resolves to later instant (03:30Z)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2009-11-01'),
        dueTime: pt('00:00'),
        timeZone: null,
      },
      reminderFireAt: '2009-11-01T02:30:00Z', // first 2009-11-01 00:00-02:30 St. John's
      now: '2009-11-01T02:40:00Z', // 2009-10-31 23:10-03:30 St. John's (after 00:01 -> 23:01 fall-back)
      userTimeZone: 'America/St_Johns',
      expected: '2009-11-01T03:30:00Z', // second 2009-11-01 00:00-03:30 St. John's (> now)
    },
    {
      name: 'all-day reminder across cross-midnight fall-back (America/St_Johns 2009-11-01 00:00 default) resolves to later instant (03:30Z)',
      task: {
        dateKind: 'allday',
        dueDate: pd('2009-11-01'),
      },
      reminderFireAt: '2009-11-01T02:30:00Z', // first 2009-11-01 00:00-02:30 St. John's
      now: '2009-11-01T02:40:00Z', // 2009-10-31 23:10-03:30 St. John's
      userTimeZone: 'America/St_Johns',
      defaultTime: '00:00',
      expected: '2009-11-01T03:30:00Z', // second 2009-11-01 00:00-03:30 St. John's (> now)
    },
  ];

  it.each(tomorrowCases)(
    '$name',
    ({ task, reminderFireAt, now: nowStr, userTimeZone, defaultTime, expected }) => {
      const fired = inst(reminderFireAt);
      const now = nowStr ? inst(nowStr) : fired.add({ minutes: 5 });
      const ctx = {
        userTimeZone,
        ...(defaultTime ? { defaultAllDayReminderTime: pt(defaultTime) } : {}),
      };
      const result = computeSnoozeTomorrow(task, now, fired, ctx);
      expect(result.toString()).toBe(expected);
      expect(Temporal.Instant.compare(result, now)).toBeGreaterThan(0);

      const viaUnified = computeSnoozeFireAt(
        task,
        { kind: 'tomorrow', reminderFireAt: fired },
        now,
        ctx,
      );
      expect(viaUnified.toString()).toBe(expected);
      expect(Temporal.Instant.compare(viaUnified, now)).toBeGreaterThan(0);
    },
  );

  it('end-to-end: computeReminderFireAt (30 min before 09:00) -> computeSnoozeTomorrow across both Madrid DST transitions', () => {
    const ctx = { userTimeZone: 'Europe/Madrid' };
    const reminder = { kind: 'offset' as const, offsetMinutes: 30 };

    // Normal day: 09:00 - 30 min -> 08:30 -> tomorrow 08:30
    const winterTask: TaskDateSpec = {
      dateKind: 'datetime',
      dueDate: pd('2026-01-15'),
      dueTime: pt('09:00'),
      timeZone: null,
    };
    const winterFireAt = computeReminderFireAt(winterTask, reminder, ctx);
    expect(winterFireAt.toZonedDateTimeISO('Europe/Madrid').toPlainTime().toString()).toBe(
      '08:30:00',
    );
    const winterNow = winterFireAt.add({ minutes: 5 });
    const winterSnoozed = computeSnoozeTomorrow(winterTask, winterNow, winterFireAt, ctx);
    expect(Temporal.Instant.compare(winterSnoozed, winterNow)).toBeGreaterThan(0);
    expect(winterSnoozed.toZonedDateTimeISO('Europe/Madrid').toString()).toBe(
      '2026-01-16T08:30:00+01:00[Europe/Madrid]',
    );

    // Spring-forward: 2026-03-28 09:00 - 30 min -> 08:30+01:00 -> 2026-03-29 08:30+02:00
    const springTask: TaskDateSpec = {
      dateKind: 'datetime',
      dueDate: pd('2026-03-28'),
      dueTime: pt('09:00'),
      timeZone: null,
    };
    const springFireAt = computeReminderFireAt(springTask, reminder, ctx);
    const springNow = springFireAt.add({ minutes: 5 });
    const springSnoozed = computeSnoozeTomorrow(springTask, springNow, springFireAt, ctx);
    expect(Temporal.Instant.compare(springSnoozed, springNow)).toBeGreaterThan(0);
    expect(springSnoozed.toZonedDateTimeISO('Europe/Madrid').toString()).toBe(
      '2026-03-29T08:30:00+02:00[Europe/Madrid]',
    );

    // Fall-back: 2026-10-24 09:00 - 30 min -> 08:30+02:00 -> 2026-10-25 08:30+01:00
    const fallTask: TaskDateSpec = {
      dateKind: 'datetime',
      dueDate: pd('2026-10-24'),
      dueTime: pt('09:00'),
      timeZone: null,
    };
    const fallFireAt = computeReminderFireAt(fallTask, reminder, ctx);
    const fallNow = fallFireAt.add({ minutes: 5 });
    const fallSnoozed = computeSnoozeTomorrow(fallTask, fallNow, fallFireAt, ctx);
    expect(Temporal.Instant.compare(fallSnoozed, fallNow)).toBeGreaterThan(0);
    expect(fallSnoozed.toZonedDateTimeISO('Europe/Madrid').toString()).toBe(
      '2026-10-25T08:30:00+01:00[Europe/Madrid]',
    );
  });

  it('supports +10 min and +1 h snooze targets and rejects invalid snooze inputs', () => {
    const task: TaskDateSpec = {
      dateKind: 'datetime',
      dueDate: pd('2026-01-15'),
      dueTime: pt('09:00'),
      timeZone: null,
    };
    const now = inst('2026-01-15T08:00:00Z');
    expect(
      computeSnoozeFireAt(task, { kind: 'minutes', minutes: 10 }, now, {
        userTimeZone: 'Europe/Madrid',
      }).toString(),
    ).toBe('2026-01-15T08:10:00Z');
    expect(
      computeSnoozeFireAt(task, { kind: 'minutes', minutes: 60 }, now, {
        userTimeZone: 'Europe/Madrid',
      }).toString(),
    ).toBe('2026-01-15T09:00:00Z');

    expect(() =>
      computeSnoozeTomorrow({ dateKind: 'none' }, now, now, { userTimeZone: 'Europe/Madrid' }),
    ).toThrow(ReminderValidationError);
    expect(() =>
      computeSnoozeFireAt({ dateKind: 'none' }, { kind: 'minutes', minutes: 10 }, now, {
        userTimeZone: 'Europe/Madrid',
      }),
    ).toThrow(ReminderValidationError);
    expect(() =>
      computeSnoozeFireAt(task, { kind: 'minutes', minutes: 0 }, now, {
        userTimeZone: 'Europe/Madrid',
      }),
    ).toThrow(ReminderValidationError);
  });
});

describe('parseIsoPlainDate & parseIsoPlainTime', () => {
  it('parses valid ISO civil dates and wall-clock times', () => {
    expect(parseIsoPlainDate('2024-02-29').toString()).toBe('2024-02-29');
    expect(parseIsoPlainTime('09:30').toString()).toBe('09:30:00');
    expect(parseIsoPlainTime('23:59:59').toString()).toBe('23:59:59');
  });

  it('rejects invalid dates and times with RecurrenceValidationError', () => {
    for (const badDate of [
      '2026-02-29',
      '2026-02-30',
      '2026-13-01',
      '2026-1-1',
      '2026-01-01T00:00Z',
    ]) {
      expect(() => parseIsoPlainDate(badDate)).toThrow(RecurrenceValidationError);
    }
    for (const badTime of ['24:00', '12:60', '9:00', '09:00Z', '09:00+01:00', '09:00:00.5']) {
      expect(() => parseIsoPlainTime(badTime)).toThrow(RecurrenceValidationError);
    }
  });
});
