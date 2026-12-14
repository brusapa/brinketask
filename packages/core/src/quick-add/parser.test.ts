import { describe, expect, it } from 'vitest';
import {
  applyDismissals,
  parseQuickAdd,
  type QuickAddContext,
  type QuickAddDate,
  type QuickAddEntity,
  type QuickAddPriority,
} from '../index.js';

const TAGS: readonly QuickAddEntity[] = [
  { id: 'tag-work', name: 'Work' },
  { id: 'tag-errands', name: 'errands' },
  { id: 'tag-two', name: 'two words' },
  { id: 'tag-cafe', name: 'café' },
  { id: 'tag-v1', name: 'v1.0' },
  { id: 'tag-today', name: 'Today' },
];

const LISTS: readonly QuickAddEntity[] = [
  { id: 'list-inbox', name: 'Inbox' },
  { id: 'list-work', name: 'Work' },
  { id: 'list-personal', name: 'Personal' },
  { id: 'list-my-list', name: 'My list' },
  { id: 'list-next-week', name: 'Next week' },
  { id: 'list-ubung', name: 'Übung' },
];

// Fixed reference clock: Monday 2026-12-14 14:30:00 Europe/Madrid
const BASE_NOW = Temporal.ZonedDateTime.from('2026-12-14T14:30:00+01:00[Europe/Madrid]');

function makeCtx(overrides: Partial<QuickAddContext> = {}): QuickAddContext {
  return {
    now: BASE_NOW,
    locale: 'en',
    weekStart: 'monday',
    dateOrder: 'dmy',
    tags: TAGS,
    lists: LISTS,
    ...overrides,
  };
}

function allDay(isoDate: string): QuickAddDate {
  return { kind: 'all_day', date: Temporal.PlainDate.from(isoDate) };
}

function dateTime(isoDate: string, isoTime: string): QuickAddDate {
  return {
    kind: 'datetime',
    date: Temporal.PlainDate.from(isoDate),
    time: Temporal.PlainTime.from(isoTime),
  };
}

function expectValidTokenOffsets(input: string, result: ReturnType<typeof parseQuickAdd>): void {
  let prevEnd = 0;
  for (const token of result.tokens) {
    expect(token.start).toBeGreaterThanOrEqual(prevEnd);
    expect(token.end).toBeGreaterThan(token.start);
    expect(token.end).toBeLessThanOrEqual(input.length);
    expect(input.slice(token.start, token.end)).toBe(token.text);
    prevEnd = token.end;
  }
}

describe('parseQuickAdd — shortcuts and combined tokens', () => {
  interface ShortcutCase {
    readonly name: string;
    readonly input: string;
    readonly title: string;
    readonly tagIds?: readonly string[];
    readonly priority?: QuickAddPriority;
    readonly listId?: string;
    readonly date?: QuickAddDate;
    readonly tokenCount: number;
  }

  const cases: readonly ShortcutCase[] = [
    {
      name: 'plain title without tokens',
      input: 'Buy milk and eggs',
      title: 'Buy milk and eggs',
      tokenCount: 0,
    },
    {
      name: 'empty string',
      input: '',
      title: '',
      tokenCount: 0,
    },
    {
      name: 'whitespace only',
      input: '   \t\n  ',
      title: '',
      tokenCount: 0,
    },
    {
      name: 'single known tag',
      input: 'Send invoice #work',
      title: 'Send invoice',
      tagIds: ['tag-work'],
      tokenCount: 1,
    },
    {
      name: 'multiple known tags preserve order and deduplicate',
      input: '#errands Buy groceries #WORK #errands',
      title: 'Buy groceries',
      tagIds: ['tag-errands', 'tag-work'],
      tokenCount: 3,
    },
    {
      name: 'tag with punctuation in name',
      input: 'Release notes #v1.0',
      title: 'Release notes',
      tagIds: ['tag-v1'],
      tokenCount: 1,
    },
    {
      name: 'unknown tag stays in title',
      input: 'Buy milk #nonexistent',
      title: 'Buy milk #nonexistent',
      tokenCount: 0,
    },
    {
      name: 'single known list',
      input: 'Pay rent ^Personal',
      title: 'Pay rent',
      listId: 'list-personal',
      tokenCount: 1,
    },
    {
      name: 'repeated list — last one wins',
      input: 'Prepare slides ^Work ^Personal',
      title: 'Prepare slides',
      listId: 'list-personal',
      tokenCount: 2,
    },
    {
      name: 'unknown list stays in title',
      input: 'Prepare slides ^Unknown',
      title: 'Prepare slides ^Unknown',
      tokenCount: 0,
    },
    {
      name: 'priority !low -> 1',
      input: 'Tidy desk !low',
      title: 'Tidy desk',
      priority: 1,
      tokenCount: 1,
    },
    {
      name: 'priority !medium -> 3 (case-insensitive)',
      input: 'Review PR !MEDIUM',
      title: 'Review PR',
      priority: 3,
      tokenCount: 1,
    },
    {
      name: 'priority !high -> 5',
      input: 'Fix outage !High',
      title: 'Fix outage',
      priority: 5,
      tokenCount: 1,
    },
    {
      name: 'repeated priority — last one wins',
      input: 'Call Alice !low !high !medium',
      title: 'Call Alice',
      priority: 3,
      tokenCount: 3,
    },
    {
      name: 'unsupported priority shortcuts stay in title',
      input: 'Check !1 !2 !3 !urgent !high-priority !',
      title: 'Check !1 !2 !3 !urgent !high-priority !',
      tokenCount: 0,
    },
    {
      name: 'quoted tag and list with spaces',
      input: 'Plan trip #"two words" ^"My list" !high',
      title: 'Plan trip',
      tagIds: ['tag-two'],
      listId: 'list-my-list',
      priority: 5,
      tokenCount: 3,
    },
    {
      name: 'quoted tag and list are case-insensitive',
      input: 'Plan trip #"TWO WORDS" ^"my list"',
      title: 'Plan trip',
      tagIds: ['tag-two'],
      listId: 'list-my-list',
      tokenCount: 2,
    },
    {
      name: 'unknown quoted entities stay in title without leaking inner date words',
      input: 'Check ^"Unknown tomorrow list" #"unknown friday" #"" ^""',
      title: 'Check ^"Unknown tomorrow list" #"unknown friday" #"" ^""',
      tokenCount: 0,
    },
    {
      name: 'unclosed quote stays in title and does not swallow later date',
      input: 'Check ^"unclosed tomorrow',
      title: 'Check ^"unclosed',
      date: allDay('2026-12-15'),
      tokenCount: 1,
    },
    {
      name: 'quoted list named after a date phrase is claimed as list, not date',
      input: 'Plan sprint ^"Next week"',
      title: 'Plan sprint',
      listId: 'list-next-week',
      tokenCount: 1,
    },
    {
      name: 'known tag named Today is claimed as tag, not date',
      input: 'Triage #today',
      title: 'Triage',
      tagIds: ['tag-today'],
      tokenCount: 1,
    },
    {
      name: 'mid-word #, !, and ^ are never tokens',
      input: 'Learn C# and wow! also foo!high bar^Work baz#work 2^3',
      title: 'Learn C# and wow! also foo!high bar^Work baz#work 2^3',
      tokenCount: 0,
    },
    {
      name: 'only tokens yields empty title',
      input: '#work ^Personal !high tomorrow 9am',
      title: '',
      tagIds: ['tag-work'],
      listId: 'list-personal',
      priority: 5,
      date: dateTime('2026-12-15', '09:00'),
      tokenCount: 4,
    },
    {
      name: 'all token types combined with extra whitespace collapsed',
      input: '  Buy   milk   #errands   tomorrow   at   9am   ^"My list"   !high  ',
      title: 'Buy milk',
      tagIds: ['tag-errands'],
      listId: 'list-my-list',
      priority: 5,
      date: dateTime('2026-12-15', '09:00'),
      tokenCount: 4,
    },
    {
      name: 'prototype property names never match priority or weekday tables',
      input:
        'Check constructor toString __proto__ !constructor !toString !__proto__ next constructor',
      title:
        'Check constructor toString __proto__ !constructor !toString !__proto__ next constructor',
      tokenCount: 0,
    },
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      const result = parseQuickAdd(tc.input, makeCtx());
      expect(result.input).toBe(tc.input);
      expect(result.title).toBe(tc.title);
      expect(result.tagIds).toEqual(tc.tagIds ?? []);
      expect(result.priority).toBe(tc.priority);
      expect(result.listId).toBe(tc.listId);
      expect(result.date).toEqual(tc.date);
      expect(result.tokens).toHaveLength(tc.tokenCount);
      expectValidTokenOffsets(tc.input, result);
    });
  }
});

describe('parseQuickAdd — Unicode entity matching', () => {
  it('matches case-insensitively with accent sensitivity (café === CAFÉ, café !== cafe)', () => {
    const upper = parseQuickAdd('Meet #CAFÉ ^ÜBUNG', makeCtx());
    expect(upper.tagIds).toEqual(['tag-cafe']);
    expect(upper.listId).toBe('list-ubung');
    expect(upper.title).toBe('Meet');

    // Missing accent does NOT match `café` under sensitivity: 'accent'
    const unaccented = parseQuickAdd('Meet #cafe', makeCtx());
    expect(unaccented.tagIds).toEqual([]);
    expect(unaccented.title).toBe('Meet #cafe');

    // Decomposed NFD matches composed NFC
    const nfd = parseQuickAdd('Meet #cafe\u0301', makeCtx());
    expect(nfd.tagIds).toEqual(['tag-cafe']);
    expect(nfd.title).toBe('Meet');
  });

  it('prefers exact-case match before first case-insensitive match for duplicate list names', () => {
    const dupLists: readonly QuickAddEntity[] = [
      { id: 'list-upper', name: 'Work' },
      { id: 'list-lower', name: 'work' },
    ];
    expect(parseQuickAdd('Task ^work', makeCtx({ lists: dupLists })).listId).toBe('list-lower');
    expect(parseQuickAdd('Task ^Work', makeCtx({ lists: dupLists })).listId).toBe('list-upper');
    expect(parseQuickAdd('Task ^WORK', makeCtx({ lists: dupLists })).listId).toBe('list-upper');
  });

  it('uses sensible defaults when optional context fields are omitted', () => {
    const result = parseQuickAdd('Plan next week #work ^Personal !high', { now: BASE_NOW });
    expect(result.title).toBe('Plan #work ^Personal');
    expect(result.tagIds).toEqual([]);
    expect(result.listId).toBeUndefined();
    expect(result.priority).toBe(5);
    expect(result.date).toEqual(allDay('2026-12-21'));
  });

  it('indexes entity catalogs linearly across distinct and repeated unknown shortcuts', () => {
    const catalogSize = 100;
    const missCount = 100;

    function makeInstrumentedCatalog(prefix: string): {
      readonly entities: readonly QuickAddEntity[];
      readonly getReads: () => number;
      readonly resetReads: () => void;
    } {
      let reads = 0;
      const entities: QuickAddEntity[] = [];
      for (let i = 0; i < catalogSize; i += 1) {
        const entityName = `${prefix}-${i}`;
        entities.push({
          id: `${prefix}-id-${i}`,
          get name() {
            reads += 1;
            return entityName;
          },
        });
      }
      return {
        entities,
        getReads: () => reads,
        resetReads: () => {
          reads = 0;
        },
      };
    }

    const tags = makeInstrumentedCatalog('tag');
    const lists = makeInstrumentedCatalog('list');
    const ctx = makeCtx({ tags: tags.entities, lists: lists.entities });

    // 100 distinct unknown tag and list shortcuts
    const distinctMissInput = Array.from(
      { length: missCount },
      (_, i) => `#miss-${i} ^listmiss-${i}`,
    ).join(' ');
    const distinctResult = parseQuickAdd(distinctMissInput, ctx);
    expect(distinctResult.tagIds).toEqual([]);
    expect(distinctResult.listId).toBeUndefined();
    expect(distinctResult.tokens).toEqual([]);
    expect(tags.getReads()).toBeLessThanOrEqual(catalogSize + missCount);
    expect(lists.getReads()).toBeLessThanOrEqual(catalogSize + missCount);
    expect(tags.getReads()).toBe(catalogSize);
    expect(lists.getReads()).toBe(catalogSize);

    // 100 repeated unknown tag and list shortcuts
    tags.resetReads();
    lists.resetReads();
    const repeatedMissInput = Array.from({ length: missCount }, () => '#miss ^listmiss').join(' ');
    const repeatedResult = parseQuickAdd(repeatedMissInput, ctx);
    expect(repeatedResult.tagIds).toEqual([]);
    expect(repeatedResult.listId).toBeUndefined();
    expect(repeatedResult.tokens).toEqual([]);
    expect(tags.getReads()).toBeLessThanOrEqual(catalogSize + missCount);
    expect(lists.getReads()).toBeLessThanOrEqual(catalogSize + missCount);
    expect(tags.getReads()).toBe(catalogSize);
    expect(lists.getReads()).toBe(catalogSize);
  });

  it('matches Greek sigma and final sigma via collation fallback (#ς <-> σ)', () => {
    const sigmaTag = parseQuickAdd(
      'Review #ς',
      makeCtx({ tags: [{ id: 'tag-sigma', name: 'σ' }] }),
    );
    expect(sigmaTag.tagIds).toEqual(['tag-sigma']);
    expect(sigmaTag.title).toBe('Review');

    const finalSigmaTag = parseQuickAdd(
      'Review #σ',
      makeCtx({ tags: [{ id: 'tag-final-sigma', name: 'ς' }] }),
    );
    expect(finalSigmaTag.tagIds).toEqual(['tag-final-sigma']);
    expect(finalSigmaTag.title).toBe('Review');

    // Exact match wins over collation fallback, and first catalog entry wins on non-exact fallback.
    const bothTags: readonly QuickAddEntity[] = [
      { id: 'tag-sigma', name: 'σ' },
      { id: 'tag-final-sigma', name: 'ς' },
    ];
    expect(parseQuickAdd('Review #σ', makeCtx({ tags: bothTags })).tagIds).toEqual(['tag-sigma']);
    expect(parseQuickAdd('Review #ς', makeCtx({ tags: bothTags })).tagIds).toEqual([
      'tag-final-sigma',
    ]);
    expect(parseQuickAdd('Review #Σ', makeCtx({ tags: bothTags })).tagIds).toEqual(['tag-sigma']);
  });
});

describe('parseQuickAdd — bounded English date & time grammar', () => {
  interface DateCase {
    readonly name: string;
    readonly input: string;
    readonly now?: string;
    readonly weekStart?: QuickAddContext['weekStart'];
    readonly dateOrder?: QuickAddContext['dateOrder'];
    readonly title: string;
    readonly date?: QuickAddDate;
    readonly tokenText?: string;
  }

  const cases: readonly DateCase[] = [
    // Relative days
    {
      name: 'today',
      input: 'Pay bill today',
      title: 'Pay bill',
      date: allDay('2026-12-14'),
      tokenText: 'today',
    },
    {
      name: 'tomorrow (case-insensitive)',
      input: 'TOMORROW call dentist',
      title: 'call dentist',
      date: allDay('2026-12-15'),
      tokenText: 'TOMORROW',
    },

    // Bare weekday names (Mon 2026-12-14: next occurrence strictly after today)
    {
      name: 'monday typed on a Monday -> next Monday (+7 days)',
      input: 'Standup monday',
      title: 'Standup',
      date: allDay('2026-12-21'),
      tokenText: 'monday',
    },
    {
      name: 'mon abbreviation typed on a Monday -> next Monday (+7 days)',
      input: 'Standup mon',
      title: 'Standup',
      date: allDay('2026-12-21'),
      tokenText: 'mon',
    },
    {
      name: 'tue on Monday -> tomorrow (+1 day)',
      input: 'Sync tue',
      title: 'Sync',
      date: allDay('2026-12-15'),
      tokenText: 'tue',
    },
    {
      name: 'wednesday on Monday -> +2 days',
      input: 'Demo wednesday',
      title: 'Demo',
      date: allDay('2026-12-16'),
      tokenText: 'wednesday',
    },
    {
      name: 'thu on Monday -> +3 days',
      input: 'Prep thu',
      title: 'Prep',
      date: allDay('2026-12-17'),
      tokenText: 'thu',
    },
    {
      name: 'friday on Monday -> +4 days',
      input: 'Deploy friday',
      title: 'Deploy',
      date: allDay('2026-12-18'),
      tokenText: 'friday',
    },
    {
      name: 'sat on Monday -> +5 days',
      input: 'Hike sat',
      title: 'Hike',
      date: allDay('2026-12-19'),
      tokenText: 'sat',
    },
    {
      name: 'sun on Monday -> +6 days',
      input: 'Rest sun',
      title: 'Rest',
      date: allDay('2026-12-20'),
      tokenText: 'sun',
    },

    // next <weekday> (always in the following calendar week respecting weekStart)
    {
      name: 'next monday on Monday (weekStart monday) -> +7 days',
      input: 'Review next monday',
      title: 'Review',
      date: allDay('2026-12-21'),
      tokenText: 'next monday',
    },
    {
      name: 'next friday on Monday (weekStart monday) -> Friday of next week',
      input: 'Ship next friday',
      title: 'Ship',
      date: allDay('2026-12-25'),
      tokenText: 'next friday',
    },
    {
      name: 'next wed on Wednesday 2026-12-16 (weekStart monday) -> Wed of next week',
      input: 'Sync next wed',
      now: '2026-12-16T10:00:00+01:00[Europe/Madrid]',
      title: 'Sync',
      date: allDay('2026-12-23'),
      tokenText: 'next wed',
    },
    {
      name: 'next monday on Sunday 2026-12-20 (weekStart monday) -> tomorrow (Mon of next week)',
      input: 'Start next monday',
      now: '2026-12-20T10:00:00+01:00[Europe/Madrid]',
      title: 'Start',
      date: allDay('2026-12-21'),
      tokenText: 'next monday',
    },
    {
      name: 'next sunday on Monday 2026-12-14 (weekStart sunday) -> Sun 2026-12-20',
      input: 'Brunch next sunday',
      weekStart: 'sunday',
      title: 'Brunch',
      date: allDay('2026-12-20'),
      tokenText: 'next sunday',
    },
    {
      name: 'next monday on Sunday 2026-12-13 (weekStart sunday) -> Mon 2026-12-21',
      input: 'Plan next monday',
      now: '2026-12-13T10:00:00+01:00[Europe/Madrid]',
      weekStart: 'sunday',
      title: 'Plan',
      date: allDay('2026-12-21'),
      tokenText: 'next monday',
    },

    // next week (respecting weekStart)
    {
      name: 'next week on Monday (weekStart monday) -> next Monday',
      input: 'Plan sprint next week',
      title: 'Plan sprint',
      date: allDay('2026-12-21'),
      tokenText: 'next week',
    },
    {
      name: 'next week on Wednesday (weekStart monday) -> next Monday',
      input: 'Plan sprint next week',
      now: '2026-12-16T10:00:00+01:00[Europe/Madrid]',
      title: 'Plan sprint',
      date: allDay('2026-12-21'),
      tokenText: 'next week',
    },
    {
      name: 'next week on Monday (weekStart sunday) -> next Sunday',
      input: 'Plan sprint next week',
      weekStart: 'sunday',
      title: 'Plan sprint',
      date: allDay('2026-12-20'),
      tokenText: 'next week',
    },
    {
      name: 'next week on Monday (weekStart saturday) -> next Saturday',
      input: 'Plan sprint next week',
      weekStart: 'saturday',
      title: 'Plan sprint',
      date: allDay('2026-12-19'),
      tokenText: 'next week',
    },

    // Times alone (BASE_NOW is 14:30:00)
    {
      name: 'future 24h time today -> today',
      input: 'Call Bob 21:00',
      title: 'Call Bob',
      date: dateTime('2026-12-14', '21:00'),
      tokenText: '21:00',
    },
    {
      name: 'future 12h time with leading at -> today (consumes at)',
      input: 'Dinner at 9:30pm',
      title: 'Dinner',
      date: dateTime('2026-12-14', '21:30'),
      tokenText: 'at 9:30pm',
    },
    {
      name: 'past time today -> rolls to tomorrow',
      input: 'Standup 9am',
      title: 'Standup',
      date: dateTime('2026-12-15', '09:00'),
      tokenText: '9am',
    },
    {
      name: 'exact current wall-clock time -> rolls to tomorrow',
      input: 'Ping 14:30',
      title: 'Ping',
      date: dateTime('2026-12-15', '14:30'),
      tokenText: '14:30',
    },
    {
      name: 'one second before target time -> stays today',
      input: 'Ping 14:30',
      now: '2026-12-14T14:29:59+01:00[Europe/Madrid]',
      title: 'Ping',
      date: dateTime('2026-12-14', '14:30'),
      tokenText: '14:30',
    },
    {
      name: '12am -> 00:00 (tomorrow since 14:30 > 00:00)',
      input: 'Cron at 12am',
      title: 'Cron',
      date: dateTime('2026-12-15', '00:00'),
      tokenText: 'at 12am',
    },
    {
      name: '12pm -> 12:00 (tomorrow since 14:30 > 12:00)',
      input: 'Lunch 12pm',
      title: 'Lunch',
      date: dateTime('2026-12-15', '12:00'),
      tokenText: '12pm',
    },
    {
      name: '12:30pm before noon -> today 12:30',
      input: 'Lunch 12:30pm',
      now: '2026-12-14T10:00:00+01:00[Europe/Madrid]',
      title: 'Lunch',
      date: dateTime('2026-12-14', '12:30'),
      tokenText: '12:30pm',
    },
    {
      name: 'bare number after at is NOT a time',
      input: 'Meet at 9',
      title: 'Meet at 9',
    },
    {
      name: 'invalid times stay as text',
      input: 'Codes 24:00 13pm 0am 9:60 9:5 at 25:00',
      title: 'Codes 24:00 13pm 0am 9:60 9:5 at 25:00',
    },

    // Numeric dates: dd/mm, dd/mm/yyyy, year rollover, leap day, mdy
    {
      name: 'dd/mm same day -> today included',
      input: 'Submit 14/12',
      title: 'Submit',
      date: allDay('2026-12-14'),
      tokenText: '14/12',
    },
    {
      name: 'dd/mm year rollover (02/01 on 30 Dec 2026 -> 2027-01-02)',
      input: 'Renew pass 02/01',
      now: '2026-12-30T10:00:00+01:00[Europe/Madrid]',
      title: 'Renew pass',
      date: allDay('2027-01-02'),
      tokenText: '02/01',
    },
    {
      name: 'dd/mm/yyyy explicit date (even in past)',
      input: 'Archive 01/03/2025',
      title: 'Archive',
      date: allDay('2025-03-01'),
      tokenText: '01/03/2025',
    },
    {
      name: 'mdy dateOrder parses mm/dd and rejects dmy-only 15/03',
      input: 'Trip 15/03 then 03/15',
      dateOrder: 'mdy',
      title: 'Trip 15/03 then',
      date: allDay('2027-03-15'),
      tokenText: '03/15',
    },
    {
      name: 'mdy dateOrder parses mm/dd/yyyy',
      input: 'Launch 03/15/2027',
      dateOrder: 'mdy',
      title: 'Launch',
      date: allDay('2027-03-15'),
      tokenText: '03/15/2027',
    },
    {
      name: 'respects injected non-Madrid profile zone (America/New_York)',
      input: 'Call NYC today 21:00',
      now: '2026-12-14T22:30:00-05:00[America/New_York]',
      title: 'Call NYC',
      date: dateTime('2026-12-14', '21:00'),
      tokenText: 'today 21:00',
    },
    {
      name: 'leap day 29/02 without year on non-leap year -> next leap year 2028-02-29',
      input: 'Party 29/02',
      now: '2026-12-30T10:00:00+01:00[Europe/Madrid]',
      title: 'Party',
      date: allDay('2028-02-29'),
      tokenText: '29/02',
    },
    {
      name: 'leap day 29/02 on leap day itself -> today included',
      input: 'Party 29/02',
      now: '2028-02-29T10:00:00+01:00[Europe/Madrid]',
      title: 'Party',
      date: allDay('2028-02-29'),
      tokenText: '29/02',
    },
    {
      name: 'leap day 29/02 after leap day -> +4 years (2032-02-29)',
      input: 'Party 29/02',
      now: '2028-03-01T10:00:00+01:00[Europe/Madrid]',
      title: 'Party',
      date: allDay('2032-02-29'),
      tokenText: '29/02',
    },
    {
      name: 'leap day 29/02 across non-leap century year 2100 -> 2104-02-29',
      input: 'Party 29/02',
      now: '2096-03-01T10:00:00+01:00[Europe/Madrid]',
      title: 'Party',
      date: allDay('2104-02-29'),
      tokenText: '29/02',
    },
    {
      name: 'explicit leap day 29/02/2028 is valid',
      input: 'Party 29/02/2028',
      title: 'Party',
      date: allDay('2028-02-29'),
      tokenText: '29/02/2028',
    },
    {
      name: 'invalid dates stay as text (31/02, 29/02/2026, 31/04, 00/01, 01/13, 01/01/0000)',
      input: 'Bad 31/02 29/02/2026 31/04 00/01 01/13 01/01/0000',
      title: 'Bad 31/02 29/02/2026 31/04 00/01 01/13 01/01/0000',
    },
    {
      name: 'single-digit fractions like 1/2 and 24/7 stay as text',
      input: 'Buy 1/2 kg apples with 24/7 support',
      title: 'Buy 1/2 kg apples with 24/7 support',
    },

    // Date + time combinations
    {
      name: 'tomorrow 9am',
      input: 'Dentist tomorrow 9am',
      title: 'Dentist',
      date: dateTime('2026-12-15', '09:00'),
      tokenText: 'tomorrow 9am',
    },
    {
      name: 'tomorrow at 9am',
      input: 'Dentist tomorrow at 9am',
      title: 'Dentist',
      date: dateTime('2026-12-15', '09:00'),
      tokenText: 'tomorrow at 9am',
    },
    {
      name: 'fri 18:00',
      input: 'Drinks fri 18:00',
      title: 'Drinks',
      date: dateTime('2026-12-18', '18:00'),
      tokenText: 'fri 18:00',
    },
    {
      name: 'next monday at 9:30pm',
      input: 'Deploy next monday at 9:30pm',
      title: 'Deploy',
      date: dateTime('2026-12-21', '21:30'),
      tokenText: 'next monday at 9:30pm',
    },
    {
      name: 'next week 08:30',
      input: 'Kickoff next week 08:30',
      title: 'Kickoff',
      date: dateTime('2026-12-21', '08:30'),
      tokenText: 'next week 08:30',
    },
    {
      name: 'dd/mm/yyyy at 21:00',
      input: 'Launch 15/03/2027 at 21:00',
      title: 'Launch',
      date: dateTime('2027-03-15', '21:00'),
      tokenText: '15/03/2027 at 21:00',
    },
    {
      name: 'explicit today with past time stays today',
      input: 'Log hours today 9am',
      title: 'Log hours',
      date: dateTime('2026-12-14', '09:00'),
      tokenText: 'today 9am',
    },
    {
      name: 'time before date (at 9am tomorrow)',
      input: 'Meet at 9am tomorrow',
      title: 'Meet',
      date: dateTime('2026-12-15', '09:00'),
      tokenText: 'at 9am tomorrow',
    },
    {
      name: 'date followed by bare at 9 only consumes date',
      input: 'Meet tomorrow at 9',
      title: 'Meet at 9',
      date: allDay('2026-12-15'),
      tokenText: 'tomorrow',
    },

    // Recurrence phrases stay as text
    {
      name: 'every monday stays as text',
      input: 'Standup every monday',
      title: 'Standup every monday',
    },
    {
      name: 'every mon 9am stays as text (does not leak 9am)',
      input: 'Standup every mon 9am',
      title: 'Standup every mon 9am',
    },
    {
      name: 'every day at 21:00 stays as text',
      input: 'Backup every day at 21:00',
      title: 'Backup every day at 21:00',
    },
    {
      name: 'every other friday at 18:00 stays as text',
      input: 'Retro every other friday at 18:00',
      title: 'Retro every other friday at 18:00',
    },
    {
      name: 'every 2 weeks stays as text',
      input: 'Water plants every 2 weeks',
      title: 'Water plants every 2 weeks',
    },
    {
      name: 'every monday and friday stays as text (does not leak friday)',
      input: 'Call every monday and friday',
      title: 'Call every monday and friday',
    },
    {
      name: 'every monday and friday at 9am stays as text',
      input: 'Call every monday and friday at 9am',
      title: 'Call every monday and friday at 9am',
    },
    {
      name: 'every monday, wednesday and friday stays as text',
      input: 'Call every monday, wednesday and friday',
      title: 'Call every monday, wednesday and friday',
    },
    {
      name: 'every monday, wednesday, and friday at 18:00 stays as text',
      input: 'Standup every monday, wednesday, and friday at 18:00',
      title: 'Standup every monday, wednesday, and friday at 18:00',
    },
    {
      name: 'every mon, wed, fri 9am stays as text',
      input: 'Standup every mon, wed, fri 9am',
      title: 'Standup every mon, wed, fri 9am',
    },
    {
      name: 'every monday followed by non-weekday after and still parses later date',
      input: 'Call every monday and buy milk tomorrow',
      title: 'Call every monday and buy milk',
      date: allDay('2026-12-15'),
      tokenText: 'tomorrow',
    },
    {
      name: 'every in normal prose does not block a later date',
      input: 'Email every client tomorrow',
      title: 'Email every client',
      date: allDay('2026-12-15'),
      tokenText: 'tomorrow',
    },

    // First date wins & word boundaries
    {
      name: 'only first date expression is applied; later ones stay in title',
      input: 'Move meeting from tomorrow to friday at 18:00',
      title: 'Move meeting from to friday at 18:00',
      date: allDay('2026-12-15'),
      tokenText: 'tomorrow',
    },
    {
      name: "word boundaries prevent partial matches (todays, today's, non-today, foo/today)",
      input: "Read todays and today's non-today foo/today #tomorrow",
      title: "Read todays and today's non-today foo/today #tomorrow",
    },

    // DST gap & overlap in Europe/Madrid: keep civil wall clock untouched
    {
      name: 'DST spring-forward gap time (Europe/Madrid 2026-03-29 02:30) kept as wall clock',
      input: 'Maintenance 29/03 02:30',
      now: '2026-03-28T10:00:00+01:00[Europe/Madrid]',
      title: 'Maintenance',
      date: dateTime('2026-03-29', '02:30'),
      tokenText: '29/03 02:30',
    },
    {
      name: 'DST spring-forward day bare gap time before 02:00 -> today 02:30 wall clock',
      input: 'Maintenance 02:30',
      now: '2026-03-29T01:30:00+01:00[Europe/Madrid]',
      title: 'Maintenance',
      date: dateTime('2026-03-29', '02:30'),
      tokenText: '02:30',
    },
    {
      name: 'DST spring-forward day bare gap time after jump (03:15) -> tomorrow 02:30',
      input: 'Maintenance 02:30',
      now: '2026-03-29T03:15:00+02:00[Europe/Madrid]',
      title: 'Maintenance',
      date: dateTime('2026-03-30', '02:30'),
      tokenText: '02:30',
    },
    {
      name: 'DST fall-back ambiguous time (Europe/Madrid 2026-10-25 02:30) kept as wall clock',
      input: 'Audit 25/10 02:30',
      now: '2026-10-24T10:00:00+02:00[Europe/Madrid]',
      title: 'Audit',
      date: dateTime('2026-10-25', '02:30'),
      tokenText: '25/10 02:30',
    },

    // Temporal max-date boundary (+275760-09-13): unrepresentable relative dates stay unmatched
    {
      name: 'max Temporal clock: tomorrow is unrepresentable and stays as text',
      input: 'Call tomorrow',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Call tomorrow',
    },
    {
      name: 'max Temporal clock: next week is unrepresentable and stays as text',
      input: 'Plan next week',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Plan next week',
    },
    {
      name: 'max Temporal clock: next monday is unrepresentable and stays as text',
      input: 'Plan next monday',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Plan next monday',
    },
    {
      name: 'max Temporal clock: bare weekday is unrepresentable and stays as text',
      input: 'Deploy friday',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Deploy friday',
    },
    {
      name: 'max Temporal clock: bare time at/before now rolling to tomorrow stays as text',
      input: 'Cron 12am',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Cron 12am',
    },
    {
      name: 'max Temporal clock: dd/mm beyond max date stays as text',
      input: 'Submit 31/12',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Submit 31/12',
    },
    {
      name: 'near max Temporal clock: unrepresentable next friday skips full span without leaking friday',
      input: 'Plan next friday',
      now: '+275760-09-10T00:00:00Z[UTC]',
      title: 'Plan next friday',
    },
    {
      name: 'max Temporal clock: unrepresentable tomorrow 21:00 skips full span without leaking 21:00',
      input: 'Plan tomorrow 21:00',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Plan tomorrow 21:00',
    },
    {
      name: 'max Temporal clock: unrepresentable at 21:00 tomorrow skips full span without leaking 21:00',
      input: 'Plan at 21:00 tomorrow',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Plan at 21:00 tomorrow',
    },
    {
      name: 'max Temporal clock: today still resolves cleanly',
      input: 'Call today',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Call',
      date: allDay('+275760-09-13'),
      tokenText: 'today',
    },
    {
      name: 'max Temporal clock: future bare time today still resolves cleanly',
      input: 'Call 21:00',
      now: '+275760-09-13T00:00:00Z[UTC]',
      title: 'Call',
      date: dateTime('+275760-09-13', '21:00'),
      tokenText: '21:00',
    },
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      const ctx = makeCtx({
        ...(tc.now !== undefined ? { now: Temporal.ZonedDateTime.from(tc.now) } : {}),
        ...(tc.weekStart !== undefined ? { weekStart: tc.weekStart } : {}),
        ...(tc.dateOrder !== undefined ? { dateOrder: tc.dateOrder } : {}),
      });
      const result = parseQuickAdd(tc.input, ctx);
      expect(result.title).toBe(tc.title);
      expect(result.date).toEqual(tc.date);
      expectValidTokenOffsets(tc.input, result);
      if (tc.tokenText !== undefined) {
        expect(result.tokens).toHaveLength(1);
        expect(result.tokens[0]?.type).toBe('date');
        expect(result.tokens[0]?.text).toBe(tc.tokenText);
      } else {
        expect(result.tokens).toHaveLength(0);
      }
    });
  }
});

describe('parseQuickAdd — UTF-16 offsets with emoji and accents', () => {
  it('computes exact UTF-16 code-unit offsets around surrogate pairs, ZWJ emoji, and accents', () => {
    const input = '🎉 Café 👨‍👩‍👧‍👦 #CAFÉ tomorrow at 9am ^"My list" !high';
    const result = parseQuickAdd(input, makeCtx());

    expect(result.title).toBe('🎉 Café 👨‍👩‍👧‍👦');
    expect(result.tagIds).toEqual(['tag-cafe']);
    expect(result.date).toEqual(dateTime('2026-12-15', '09:00'));
    expect(result.listId).toBe('list-my-list');
    expect(result.priority).toBe(5);
    expect(result.tokens).toHaveLength(4);
    expectValidTokenOffsets(input, result);

    expect(
      result.tokens.map((t) => ({ type: t.type, text: t.text, start: t.start, end: t.end })),
    ).toEqual([
      {
        type: 'tag',
        text: '#CAFÉ',
        start: input.indexOf('#CAFÉ'),
        end: input.indexOf('#CAFÉ') + '#CAFÉ'.length,
      },
      {
        type: 'date',
        text: 'tomorrow at 9am',
        start: input.indexOf('tomorrow at 9am'),
        end: input.indexOf('tomorrow at 9am') + 'tomorrow at 9am'.length,
      },
      {
        type: 'list',
        text: '^"My list"',
        start: input.indexOf('^"My list"'),
        end: input.indexOf('^"My list"') + '^"My list"'.length,
      },
      {
        type: 'priority',
        text: '!high',
        start: input.indexOf('!high'),
        end: input.indexOf('!high') + '!high'.length,
      },
    ]);
  });
});

describe('applyDismissals', () => {
  it('restores a dismissed token into the title and drops its extracted field', () => {
    const parsed = parseQuickAdd('Buy milk #errands tomorrow at 9am ^Personal !high', makeCtx());
    const dateToken = parsed.tokens.find((t) => t.type === 'date')!;

    const after = applyDismissals(parsed, [dateToken.id]);
    expect(after.title).toBe('Buy milk tomorrow at 9am');
    expect(after.date).toBeUndefined();
    expect(after.tagIds).toEqual(['tag-errands']);
    expect(after.listId).toBe('list-personal');
    expect(after.priority).toBe(5);
    expect(after.tokens).toHaveLength(3);
  });

  it('falls back to earlier priority/list token when the winning last one is dismissed', () => {
    const parsed = parseQuickAdd('Call Bob !low !high ^Work ^Personal', makeCtx());
    expect(parsed.priority).toBe(5);
    expect(parsed.listId).toBe('list-personal');

    const lastPrio = parsed.tokens.filter((t) => t.type === 'priority')[1]!;
    const lastList = parsed.tokens.filter((t) => t.type === 'list')[1]!;
    const after = applyDismissals(parsed, new Set([lastPrio.id, lastList.id]));

    expect(after.title).toBe('Call Bob !high ^Personal');
    expect(after.priority).toBe(1);
    expect(after.listId).toBe('list-work');
    expect(after.tokens).toHaveLength(2);
  });

  it('restores the full collapsed input when all tokens are dismissed', () => {
    const input = '  🎉  Meet  #work  tomorrow  !high  ';
    const parsed = parseQuickAdd(input, makeCtx());
    const dismissed = applyDismissals(
      parsed,
      parsed.tokens.map((t) => t.id),
    );

    expect(dismissed.title).toBe('🎉 Meet #work tomorrow !high');
    expect(dismissed.tagIds).toEqual([]);
    expect(dismissed.priority).toBeUndefined();
    expect(dismissed.listId).toBeUndefined();
    expect(dismissed.date).toBeUndefined();
    expect(dismissed.tokens).toEqual([]);
  });

  it('returns the same result when dismissedIds is empty or unknown', () => {
    const parsed = parseQuickAdd('Buy milk #work', makeCtx());
    expect(applyDismissals(parsed, [])).toBe(parsed);
    expect(applyDismissals(parsed, ['nonexistent:0:1'])).toBe(parsed);
  });
});

describe('parseQuickAdd — idempotence', () => {
  const inputs: readonly string[] = [
    'Buy milk #errands tomorrow at 9am ^"My list" !high',
    'Standup every monday #work',
    'Standup every mon 9am',
    'Call Alice !low !high ^Work ^Personal',
    'Release #v1.0 #v1.0 15/03/2027 14:30',
    'Learn C# and wow! #unknown ^Unknown !urgent',
    'Bad date 31/02 and at 9 and 1/2 kg',
    '🎉 Café #"two words" next week 9am',
    '#work ^Personal !high tomorrow',
    '   ',
  ];

  for (const input of inputs) {
    it(`parsing the produced title finds nothing new: ${JSON.stringify(input)}`, () => {
      const ctx = makeCtx();
      const first = parseQuickAdd(input, ctx);
      const second = parseQuickAdd(first.title, ctx);

      expect(second.title).toBe(first.title);
      expect(second.tokens).toEqual([]);
      expect(second.tagIds).toEqual([]);
      expect(second.priority).toBeUndefined();
      expect(second.listId).toBeUndefined();
      expect(second.date).toBeUndefined();
    });
  }

  it('documents that whitespace normalization can change quoted-entity matches when reparsing title instead of raw input', () => {
    const ctx = makeCtx();
    const first = parseQuickAdd('Plan #"two  words"', ctx);
    expect(first.tokens).toEqual([]);
    expect(first.tagIds).toEqual([]);
    expect(first.title).toBe('Plan #"two words"');

    // Reparsing the raw input reproduces the same unmatched result; reparsing the normalized title
    // collapses internal spaces and links the existing "two words" tag.
    const reparseRaw = parseQuickAdd(first.input, ctx);
    expect(reparseRaw).toEqual(first);

    const reparseTitle = parseQuickAdd(first.title, ctx);
    expect(reparseTitle.title).toBe('Plan');
    expect(reparseTitle.tagIds).toEqual(['tag-two']);
  });
});

describe('parseQuickAdd — seeded fuzz property test', () => {
  // Deterministic Mulberry32 PRNG (fixed seed, zero Math.random).
  function createPrng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
    };
  }

  const FRAGMENTS: readonly string[] = [
    '',
    ' ',
    '  ',
    '\t',
    '\n',
    '#',
    '^',
    '!',
    '"',
    '/',
    ':',
    '#work',
    '#"two words"',
    '#"unclosed',
    '^Personal',
    '^"My list"',
    '^"Next week"',
    '!high',
    '!medium',
    '!low',
    '!constructor',
    'today',
    'tomorrow',
    'monday',
    'mon',
    'next',
    'week',
    'every',
    'other',
    'at',
    '9am',
    '9:30pm',
    '21:00',
    '24:00',
    '02/01',
    '29/02',
    '31/02',
    '29/02/2028',
    '01/01/0000',
    '99/99/9999',
    '🎉',
    '👨‍👩‍👧‍👦',
    'café',
    'cafe\u0301',
    'C#',
    'wow!',
    'constructor',
    '__proto__',
    '\u0000',
    '\uD800',
  ];

  it('never throws and maintains structural invariants across 500 seeded random inputs', () => {
    const nextRand = createPrng(0x20261214);
    const ctx = makeCtx();

    for (let trial = 0; trial < 500; trial += 1) {
      const count = Math.floor(nextRand() * 14);
      let input = '';
      for (let j = 0; j < count; j += 1) {
        const frag = FRAGMENTS[Math.floor(nextRand() * FRAGMENTS.length)]!;
        input += frag;
        if (nextRand() < 0.65) {
          input += ' ';
        }
      }

      const result = parseQuickAdd(input, ctx);
      expect(result.input).toBe(input);
      expectValidTokenOffsets(input, result);
      expect(new Set(result.tagIds).size).toBe(result.tagIds.length);
      expect(result.tokens.filter((t) => t.type === 'date').length).toBeLessThanOrEqual(1);

      const allDismissed = applyDismissals(
        result,
        result.tokens.map((t) => t.id),
      );
      expect(allDismissed.title).toBe(input.replace(/\s+/g, ' ').trim());
      expect(allDismissed.tokens).toEqual([]);
      expect(allDismissed.tagIds).toEqual([]);
      expect(allDismissed.priority).toBeUndefined();
      expect(allDismissed.listId).toBeUndefined();
      expect(allDismissed.date).toBeUndefined();
    }
  });
});
