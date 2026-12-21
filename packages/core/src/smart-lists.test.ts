import { describe, expect, it } from 'vitest';
import {
  classifyTaskForSmartList,
  compareTasksForSort,
  completedItemResponseSchema,
  completedViewResponseSchema,
  countsResponseSchema,
  getNext7DaysDates,
  getProfileToday,
  isCivilDayInNext7Days,
  next7ViewResponseSchema,
  RecurrenceValidationError,
  sortTasksForView,
  tagTasksResponseSchema,
  taskSortModeSchema,
  todayViewResponseSchema,
  tomorrowViewResponseSchema,
  type SmartListBucket,
  type SmartListTaskDateInput,
  type SortableTask,
  type ViewTaskDto,
} from './index.js';

const pd = (s: string) => Temporal.PlainDate.from(s);
const pt = (s: string) => Temporal.PlainTime.from(s);
const inst = (s: string) => Temporal.Instant.from(s);

interface ClassificationCase {
  readonly name: string;
  readonly task: SmartListTaskDateInput;
  readonly profileZone: string;
  readonly now: string;
  readonly expectedBucket: SmartListBucket;
  readonly expectedCivilDay: string | null;
}

describe('classifyTaskForSmartList (table-driven)', () => {
  const cases: readonly ClassificationCase[] = [
    // --- Undated ---
    {
      name: 'undated task returns none / null',
      task: { dateKind: 'none', dueDate: null, dueTime: null, timeZone: null, dueAt: null },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T10:00:00Z',
      expectedBucket: 'none',
      expectedCivilDay: null,
    },

    // --- All-day tasks ---
    {
      name: 'all-day yesterday is overdue',
      task: {
        dateKind: 'allday',
        dueDate: '2026-05-31',
        dueTime: null,
        timeZone: null,
        dueAt: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T00:00:00+02:00',
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-05-31',
    },
    {
      name: 'all-day today at 00:00:00 local is today (not overdue)',
      task: {
        dateKind: 'allday',
        dueDate: pd('2026-06-01'),
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T00:00:00+02:00',
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'all-day today at 23:59:59 local is still today (never overdue same day)',
      task: {
        dateKind: 'allday',
        dueDate: '2026-06-01',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T23:59:59+02:00',
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'all-day flips from today to overdue right at midnight in profile zone',
      task: {
        dateKind: 'allday',
        dueDate: '2026-06-01',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-02T00:00:00+02:00',
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'all-day tomorrow is tomorrow',
      task: {
        dateKind: 'allday',
        dueDate: '2026-06-02',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T23:59:59+02:00',
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2026-06-02',
    },
    {
      name: 'all-day day+2 is later',
      task: {
        dateKind: 'allday',
        dueDate: '2026-06-03',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T12:00:00+02:00',
      expectedBucket: 'later',
      expectedCivilDay: '2026-06-03',
    },
    {
      name: 'all-day midnight boundary across month/year rollover (Dec 31 -> Jan 1)',
      task: {
        dateKind: 'allday',
        dueDate: '2027-01-01',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-12-31T22:59:59Z', // 23:59:59+01:00 in Madrid
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2027-01-01',
    },
    {
      name: 'all-day one second later across year rollover becomes today',
      task: {
        dateKind: 'allday',
        dueDate: '2027-01-01',
        dueTime: null,
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-12-31T23:00:00Z', // 2027-01-01 00:00:00+01:00 in Madrid
      expectedBucket: 'today',
      expectedCivilDay: '2027-01-01',
    },

    // --- Floating datetime tasks ---
    {
      name: 'floating timed task earlier today is overdue while civilDay stays today',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '09:00:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T09:00:01+02:00',
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'floating timed task at exact now instant is today (not overdue)',
      task: {
        dateKind: 'datetime',
        dueDate: pd('2026-06-01'),
        dueTime: pt('09:00:00'),
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T09:00:00+02:00',
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'floating timed task later today is today',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '23:59:59',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T14:00:00+02:00',
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'floating timed task at 00:00:00 tomorrow is tomorrow when now is 23:59:59 today',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '00:00:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T23:59:59+02:00',
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2026-06-02',
    },
    {
      name: 'floating timed task yesterday is overdue with yesterday civilDay',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-05-31',
        dueTime: '23:59:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T00:00:00+02:00',
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-05-31',
    },

    // --- DST spring-forward gap (Europe/Madrid 2026-03-29: 02:00 -> 03:00) ---
    {
      name: 'DST spring-forward gap: nonexistent 02:30 resolves to 03:30+02:00 (01:30Z), still today at 01:29:59Z',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-03-29',
        dueTime: '02:30:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-03-29T01:29:59Z', // 03:29:59+02:00
      expectedBucket: 'today',
      expectedCivilDay: '2026-03-29',
    },
    {
      name: 'DST spring-forward gap: nonexistent 02:30 becomes overdue at 01:30:01Z',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-03-29',
        dueTime: '02:30:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-03-29T01:30:01Z', // 03:30:01+02:00
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-03-29',
    },

    // --- DST fall-back overlap (Europe/Madrid 2026-10-25: 02:00..03:00 repeats) ---
    {
      name: 'DST fall-back overlap: ambiguous 02:30 resolves to FIRST instant (00:30Z), today at 00:30:00Z',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-10-25',
        dueTime: '02:30:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-10-25T00:30:00Z', // 02:30:00+02:00 (first)
      expectedBucket: 'today',
      expectedCivilDay: '2026-10-25',
    },
    {
      name: 'DST fall-back overlap: ambiguous 02:30 is overdue at second 02:15 (01:15Z)',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-10-25',
        dueTime: '02:30:00',
        timeZone: null,
      },
      profileZone: 'Europe/Madrid',
      now: '2026-10-25T01:15:00Z', // 02:15:00+01:00 (second)
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-10-25',
    },

    // --- Pinned zone different from profile zone (both directions) ---
    {
      name: 'pinned America/New_York 22:00 on Jun 1 is Jun 2 04:00 in Europe/Madrid -> tomorrow',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '22:00:00',
        timeZone: 'America/New_York',
        dueAt: '2026-06-02T02:00:00Z',
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T10:00:00+02:00',
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2026-06-02',
    },
    {
      name: 'pinned America/New_York 22:00 on Jun 1 (without dueAt) computes same instant -> tomorrow',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '22:00:00',
        timeZone: 'America/New_York',
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T10:00:00+02:00',
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2026-06-02',
    },
    {
      name: 'pinned Asia/Tokyo 01:00 on Jun 2 is Jun 1 18:00 in Europe/Madrid -> today',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '01:00:00',
        timeZone: 'Asia/Tokyo',
        dueAt: '2026-06-01T16:00:00Z',
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T12:00:00+02:00',
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'pinned Asia/Tokyo 01:00 on Jun 2 becomes overdue in Europe/Madrid after 18:00 local while civilDay is Jun 1',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-02',
        dueTime: '01:00:00',
        timeZone: 'Asia/Tokyo',
        dueAt: inst('2026-06-01T16:00:00Z'),
      },
      profileZone: 'Europe/Madrid',
      now: '2026-06-01T18:01:00+02:00',
      expectedBucket: 'overdue',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'extreme +2 day pinned shift: Pacific/Pago_Pago (-11) 23:30 Jun 1 -> Jun 3 00:30 in Pacific/Kiritimati (+14)',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '23:30:00',
        timeZone: 'Pacific/Pago_Pago',
        dueAt: '2026-06-02T10:30:00Z',
      },
      profileZone: 'Pacific/Kiritimati',
      now: '2026-06-02T00:00:00+14:00', // today is 2026-06-02 in Kiritimati
      expectedBucket: 'tomorrow',
      expectedCivilDay: '2026-06-03',
    },
    {
      name: 'extreme -2 day pinned shift: Pacific/Kiritimati (+14) 00:30 Jun 3 -> Jun 1 23:30 in Pacific/Pago_Pago (-11)',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-06-03',
        dueTime: '00:30:00',
        timeZone: 'Pacific/Kiritimati',
        dueAt: '2026-06-02T10:30:00Z',
      },
      profileZone: 'Pacific/Pago_Pago',
      now: '2026-06-01T10:00:00-11:00', // today is 2026-06-01 in Pago_Pago
      expectedBucket: 'today',
      expectedCivilDay: '2026-06-01',
    },
    {
      name: 'cross-midnight DST fall-back (America/Havana): future instant whose local day rolled back is still today, not overdue',
      task: {
        dateKind: 'datetime',
        dueDate: '2026-11-01',
        dueTime: '00:45:00',
        timeZone: 'UTC',
        // 2026-11-01T05:30:00Z in America/Havana is 2026-11-01 00:30-05:00 (after fall-back from 01:00-04:00 to 00:00-05:00)
        dueAt: '2026-11-01T05:30:00Z',
      },
      profileZone: 'America/Havana',
      // 2026-11-01T04:30:00Z in America/Havana is 2026-11-01 00:30-04:00 (before fall-back)
      now: '2026-11-01T04:30:00Z',
      expectedBucket: 'today',
      expectedCivilDay: '2026-11-01',
    },
  ];

  it.each(cases)('$name', ({ task, profileZone, now, expectedBucket, expectedCivilDay }) => {
    const result = classifyTaskForSmartList(task, profileZone, inst(now));
    expect(result.bucket).toBe(expectedBucket);
    expect(result.civilDay?.toString() ?? null).toBe(expectedCivilDay);
  });

  it('re-classifies floating and pinned tasks cleanly when profile zone changes between evaluations', () => {
    const now = inst('2026-06-01T22:30:00Z'); // 2026-06-02 00:30+02:00 Madrid; 2026-06-01 18:30-04:00 NY
    const floating: SmartListTaskDateInput = {
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '20:00:00',
      timeZone: null,
    };
    // In NY (18:30 local on Jun 1): 20:00 Jun 1 is still upcoming today.
    expect(classifyTaskForSmartList(floating, 'America/New_York', now)).toEqual({
      bucket: 'today',
      civilDay: pd('2026-06-01'),
    });
    // In Madrid (00:30 local on Jun 2): 20:00 Jun 1 is overdue yesterday.
    expect(classifyTaskForSmartList(floating, 'Europe/Madrid', now)).toEqual({
      bucket: 'overdue',
      civilDay: pd('2026-06-01'),
    });

    // Pinned task keeps its instant (2026-06-02T01:00:00Z = NY Jun 1 21:00 = Madrid Jun 2 03:00).
    const pinned: SmartListTaskDateInput = {
      dateKind: 'datetime',
      dueDate: '2026-06-01',
      dueTime: '21:00:00',
      timeZone: 'America/New_York',
      dueAt: '2026-06-02T01:00:00Z',
    };
    expect(classifyTaskForSmartList(pinned, 'America/New_York', now)).toEqual({
      bucket: 'today',
      civilDay: pd('2026-06-01'),
    });
    expect(classifyTaskForSmartList(pinned, 'Europe/Madrid', now)).toEqual({
      bucket: 'today',
      civilDay: pd('2026-06-02'),
    });
  });

  it('rejects invalid profile zone, pinned zone, dates, times, and dueAt with RecurrenceValidationError', () => {
    const now = inst('2026-06-01T10:00:00Z');
    expect(() =>
      classifyTaskForSmartList(
        { dateKind: 'none', dueDate: null, dueTime: null, timeZone: null },
        '+02:00',
        now,
      ),
    ).toThrow(RecurrenceValidationError);
    expect(() =>
      classifyTaskForSmartList(
        { dateKind: 'allday', dueDate: null, dueTime: null, timeZone: null },
        'Europe/Madrid',
        now,
      ),
    ).toThrow(RecurrenceValidationError);
    expect(() =>
      classifyTaskForSmartList(
        { dateKind: 'datetime', dueDate: '2026-06-01', dueTime: null, timeZone: null },
        'Europe/Madrid',
        now,
      ),
    ).toThrow(RecurrenceValidationError);
    expect(() =>
      classifyTaskForSmartList(
        {
          dateKind: 'datetime',
          dueDate: '2026-06-01',
          dueTime: '09:00',
          timeZone: 'America/New_York',
          dueAt: 'not-an-instant',
        },
        'Europe/Madrid',
        now,
      ),
    ).toThrow(RecurrenceValidationError);
  });
});

describe('Next 7 Days window helpers', () => {
  it('computes today..today+6 across month and leap-year boundaries', () => {
    const today = getProfileToday('Europe/Madrid', inst('2028-02-26T22:59:59Z')); // 2028-02-26 23:59:59+01:00
    expect(today.toString()).toBe('2028-02-26');
    const days = getNext7DaysDates(today).map((d) => d.toString());
    expect(days).toEqual([
      '2028-02-26',
      '2028-02-27',
      '2028-02-28',
      '2028-02-29',
      '2028-03-01',
      '2028-03-02',
      '2028-03-03',
    ]);
    expect(isCivilDayInNext7Days(null, today)).toBe(false);
    expect(isCivilDayInNext7Days(pd('2028-02-25'), today)).toBe(false);
    expect(isCivilDayInNext7Days(pd('2028-02-26'), today)).toBe(true);
    expect(isCivilDayInNext7Days(pd('2028-03-03'), today)).toBe(true);
    expect(isCivilDayInNext7Days(pd('2028-03-04'), today)).toBe(false);
  });
});

describe('compareTasksForSort & sortTasksForView', () => {
  const mkTask = (overrides: Partial<SortableTask> & { id: string }): SortableTask => ({
    sortKey: 'a0',
    priority: 0,
    dateKind: 'none',
    dueDate: null,
    dueTime: null,
    timeZone: null,
    dueAt: null,
    ...overrides,
  });

  it('sorts manual mode by COLLATE "C" ASCII sortKey ASC then id ASC', () => {
    const items: SortableTask[] = [
      mkTask({ id: '00000000-0000-7000-8000-000000000004', sortKey: 'a0' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000001', sortKey: 'Z9' }), // 'Z' (0x5A) < 'a' (0x61) in COLLATE "C"
      mkTask({ id: '00000000-0000-7000-8000-000000000002', sortKey: 'a0' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000003', sortKey: 'a1' }),
    ];
    expect(sortTasksForView(items, 'manual').map((t) => t.id)).toEqual([
      '00000000-0000-7000-8000-000000000001',
      '00000000-0000-7000-8000-000000000002',
      '00000000-0000-7000-8000-000000000004',
      '00000000-0000-7000-8000-000000000003',
    ]);
  });

  it('sorts priority mode by priority DESC (5 > 3 > 1 > 0), then sortKey ASC, then id ASC', () => {
    const items: SortableTask[] = [
      mkTask({ id: '00000000-0000-7000-8000-000000000001', priority: 0, sortKey: 'a0' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000002', priority: 3, sortKey: 'a1' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000003', priority: 5, sortKey: 'a2' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000004', priority: 3, sortKey: 'a0' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000005', priority: 1, sortKey: 'a0' }),
      mkTask({ id: '00000000-0000-7000-8000-000000000000', priority: 3, sortKey: 'a0' }),
    ];
    expect(sortTasksForView(items, 'priority').map((t) => t.id)).toEqual([
      '00000000-0000-7000-8000-000000000003', // prio 5
      '00000000-0000-7000-8000-000000000000', // prio 3, a0, id 0
      '00000000-0000-7000-8000-000000000004', // prio 3, a0, id 4
      '00000000-0000-7000-8000-000000000002', // prio 3, a1
      '00000000-0000-7000-8000-000000000005', // prio 1
      '00000000-0000-7000-8000-000000000001', // prio 0
    ]);
  });

  it('sorts date mode in profile zone: civilDay ASC, all-day before timed, instant ASC, undated last, tie-break sortKey/id', () => {
    const items: SortableTask[] = [
      mkTask({ id: 'id-undated-b', sortKey: 'a1', dateKind: 'none' }),
      mkTask({ id: 'id-undated-a', sortKey: 'a0', dateKind: 'none' }),
      // Jun 1 22:00 America/New_York = Jun 2 04:00+02:00 in Europe/Madrid (2026-06-02T02:00:00Z)
      mkTask({
        id: 'id-pinned-ny-nextday',
        sortKey: 'a0',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '22:00:00',
        timeZone: 'America/New_York',
        dueAt: '2026-06-02T02:00:00Z',
      }),
      // Jun 1 11:00 floating Madrid = 2026-06-01T09:00:00Z
      mkTask({
        id: 'id-jun1-1100',
        sortKey: 'a0',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '11:00:00',
        timeZone: null,
      }),
      // Jun 1 08:00 UTC pinned = Jun 1 10:00+02:00 Madrid (between 09:00 and 11:00)
      mkTask({
        id: 'id-jun1-1000-pinned',
        sortKey: 'a0',
        dateKind: 'datetime',
        dueDate: '2026-06-01',
        dueTime: '08:00:00',
        timeZone: 'UTC',
        dueAt: '2026-06-01T08:00:00Z',
      }),
      // Jun 1 all-day
      mkTask({
        id: 'id-jun1-allday',
        sortKey: 'a9',
        dateKind: 'allday',
        dueDate: '2026-06-01',
      }),
      // Jun 2 all-day (sorts before Jun 2 04:00 pinned NY task)
      mkTask({
        id: 'id-jun2-allday',
        sortKey: 'a9',
        dateKind: 'allday',
        dueDate: '2026-06-02',
      }),
    ];

    expect(sortTasksForView(items, 'date', 'Europe/Madrid').map((t) => t.id)).toEqual([
      'id-jun1-allday',
      'id-jun1-1000-pinned',
      'id-jun1-1100',
      'id-jun2-allday',
      'id-pinned-ny-nextday',
      'id-undated-a',
      'id-undated-b',
    ]);
    // Pairwise comparator matches sortTasksForView.
    expect(compareTasksForSort(items[5]!, items[4]!, 'date', 'Europe/Madrid')).toBeLessThan(0);
    expect(compareTasksForSort(items[2]!, items[6]!, 'date', 'Europe/Madrid')).toBeGreaterThan(0);
  });
});

describe('smart-list Zod schemas', () => {
  const sampleTask: ViewTaskDto = {
    id: '01950000-0000-7000-8000-000000000001',
    listId: '01950000-0000-7000-8000-000000000010',
    parentId: '01950000-0000-7000-8000-000000000020',
    createdBy: '01950000-0000-7000-8000-000000000030',
    title: 'Subtask',
    description: '',
    priority: 3,
    status: 'open',
    completedAt: null,
    completedBy: null,
    sortKey: 'a0',
    dateKind: 'allday',
    dueDate: '2026-06-01',
    dueTime: null,
    timeZone: null,
    dueAt: null,
    rrule: null,
    repeatFrom: null,
    seriesStart: null,
    occurrenceCount: 0,
    version: 1,
    createdAt: '2026-06-01T07:00:00Z',
    updatedAt: '2026-06-01T07:00:00Z',
    checklist: [],
    reminders: [],
    tagIds: [],
    subtasks: [],
    parent: { id: '01950000-0000-7000-8000-000000000020', title: 'Parent task' },
  };

  it('validates taskSortModeSchema with stable invalid_sort code', () => {
    expect(taskSortModeSchema.parse('manual')).toBe('manual');
    expect(taskSortModeSchema.parse('date')).toBe('date');
    expect(taskSortModeSchema.parse('priority')).toBe('priority');
    const bad = taskSortModeSchema.safeParse('title');
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toBe('invalid_sort');
    }
  });

  it('validates strict view response schemas and rejects unknown keys', () => {
    expect(todayViewResponseSchema.parse({ overdue: [sampleTask], today: [] })).toEqual({
      overdue: [sampleTask],
      today: [],
    });
    expect(tomorrowViewResponseSchema.parse({ tasks: [sampleTask] })).toEqual({
      tasks: [sampleTask],
    });
    expect(tagTasksResponseSchema.parse({ tasks: [sampleTask] })).toEqual({
      tasks: [sampleTask],
    });

    const days = getNext7DaysDates(pd('2026-06-01')).map((d) => ({
      date: d.toString(),
      tasks: [],
    }));
    expect(next7ViewResponseSchema.parse({ days }).days).toHaveLength(7);
    expect(next7ViewResponseSchema.safeParse({ days: days.slice(0, 6) }).success).toBe(false);

    const extra = todayViewResponseSchema.safeParse({ overdue: [], today: [], extra: 1 });
    expect(extra.success).toBe(false);
    if (!extra.success) {
      expect(extra.error.issues[0]?.message).toBe('unknown_field');
    }

    const completedItem = completedItemResponseSchema.parse({
      id: '01950000-0000-7000-8000-000000000099',
      completionId: '01950000-0000-7000-8000-000000000099',
      taskId: sampleTask.id,
      listId: sampleTask.listId,
      listName: 'Inbox',
      listColor: null,
      parentId: sampleTask.parentId,
      parent: sampleTask.parent,
      title: sampleTask.title,
      priority: 3,
      isRecurring: false,
      occurrenceDate: '2026-06-01',
      occurrenceTime: null,
      completedAt: '2026-06-01T08:00:00Z',
      completedBy: sampleTask.createdBy,
      tagIds: [],
    });
    expect(
      completedViewResponseSchema.parse({ items: [completedItem], nextCursor: 'abc' }),
    ).toEqual({
      items: [completedItem],
      nextCursor: 'abc',
    });
  });

  it('validates countsResponseSchema and rejects negative, non-integer, non-UUID, or extra fields', () => {
    const listId = '01950000-0000-7000-8000-000000000010';
    const tagId = '01950000-0000-7000-8000-000000000020';
    const valid = {
      smart: { today: 3, tomorrow: 1, next7: 5, inbox: 2 },
      lists: { [listId]: 2 },
      tags: { [tagId]: 0 },
    };
    expect(countsResponseSchema.parse(valid)).toEqual(valid);
    expect(
      countsResponseSchema.parse({
        smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
        lists: {},
        tags: {},
      }),
    ).toEqual({
      smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
      lists: {},
      tags: {},
    });

    const extraTop = countsResponseSchema.safeParse({ ...valid, extra: 1 });
    expect(extraTop.success).toBe(false);
    if (!extraTop.success) {
      expect(extraTop.error.issues[0]?.message).toBe('unknown_field');
    }

    const extraSmart = countsResponseSchema.safeParse({
      ...valid,
      smart: { ...valid.smart, completed: 4 },
    });
    expect(extraSmart.success).toBe(false);
    if (!extraSmart.success) {
      expect(extraSmart.error.issues[0]?.message).toBe('unknown_field');
    }

    expect(
      countsResponseSchema.safeParse({
        ...valid,
        smart: { ...valid.smart, today: -1 },
      }).success,
    ).toBe(false);
    expect(
      countsResponseSchema.safeParse({
        ...valid,
        lists: { [listId]: 1.5 },
      }).success,
    ).toBe(false);
    expect(
      countsResponseSchema.safeParse({
        ...valid,
        lists: { 'not-a-uuid': 1 },
      }).success,
    ).toBe(false);
    expect(
      countsResponseSchema.safeParse({
        ...valid,
        tags: { 'not-a-uuid': 0 },
      }).success,
    ).toBe(false);
  });
});
