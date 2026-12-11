import { describe, expect, it } from 'vitest';
import {
  computePinnedDueAt,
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
    readonly now: string;
    readonly userTimeZone: string;
    readonly defaultTime?: string;
    readonly expected: string;
  }> = [
    {
      name: 'all-day task snoozes to tomorrow at default 06:00 in profile zone',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      now: '2026-01-15T05:05:00Z', // 06:05 Madrid
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-16T05:00:00Z',
    },
    {
      name: 'all-day task uses custom defaultAllDayReminderTime when provided',
      task: { dateKind: 'allday', dueDate: pd('2026-01-15') },
      now: '2026-01-15T08:00:00Z',
      userTimeZone: 'Europe/Madrid',
      defaultTime: '08:30',
      expected: '2026-01-16T07:30:00Z',
    },
    {
      name: 'floating datetime task snoozes to tomorrow at task dueTime in profile zone',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('09:30'),
        timeZone: null,
      },
      now: '2026-01-15T08:35:00Z',
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-16T08:30:00Z',
    },
    {
      name: 'floating datetime snooze across Europe/Madrid spring-forward gap shifts 02:30 -> 03:30+02:00',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-03-28'),
        dueTime: pt('02:30'),
        timeZone: null,
      },
      now: '2026-03-28T01:35:00Z',
      userTimeZone: 'Europe/Madrid',
      expected: '2026-03-29T01:30:00Z',
    },
    {
      name: 'floating datetime snooze into Europe/Madrid fall-back overlap picks first instant (00:30Z)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-10-24'),
        dueTime: pt('02:30'),
        timeZone: null,
      },
      now: '2026-10-24T00:35:00Z',
      userTimeZone: 'Europe/Madrid',
      expected: '2026-10-25T00:30:00Z',
    },
    {
      name: 'pinned NY 21:00 task snoozed at 03:05 Madrid (21:05 NY) snoozes 24h later, not 48h later',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-01-15'),
        dueTime: pt('21:00'),
        timeZone: 'America/New_York',
      },
      now: '2026-01-16T02:05:00Z', // 03:05 Jan 16 Madrid = 21:05 Jan 15 NY
      userTimeZone: 'Europe/Madrid',
      expected: '2026-01-17T02:00:00Z', // 2026-01-16 21:00 NY = 03:00 Jan 17 Madrid
    },
  ];

  it.each(tomorrowCases)('$name', ({ task, now, userTimeZone, defaultTime, expected }) => {
    const result = computeSnoozeTomorrow(task, inst(now), {
      userTimeZone,
      ...(defaultTime ? { defaultAllDayReminderTime: pt(defaultTime) } : {}),
    });
    expect(result.toString()).toBe(expected);
    expect(
      computeSnoozeFireAt(task, { kind: 'tomorrow' }, inst(now), {
        userTimeZone,
        ...(defaultTime ? { defaultAllDayReminderTime: pt(defaultTime) } : {}),
      }).toString(),
    ).toBe(expected);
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
      computeSnoozeTomorrow({ dateKind: 'none' }, now, { userTimeZone: 'Europe/Madrid' }),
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
