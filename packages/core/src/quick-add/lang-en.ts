import type {
  QuickAddDateMatch,
  QuickAddDateOrder,
  QuickAddDateParseContext,
  QuickAddLanguagePack,
  QuickAddPriority,
  QuickAddWeekStart,
  QuickAddWord,
} from './types.js';

const WEEK_START_TO_ISO: Readonly<Record<QuickAddWeekStart, number>> = {
  monday: 1,
  saturday: 6,
  sunday: 7,
};

const ENGLISH_WEEKDAYS: ReadonlyMap<string, number> = new Map([
  ['monday', 1],
  ['mon', 1],
  ['tuesday', 2],
  ['tue', 2],
  ['wednesday', 3],
  ['wed', 3],
  ['thursday', 4],
  ['thu', 4],
  ['friday', 5],
  ['fri', 5],
  ['saturday', 6],
  ['sat', 6],
  ['sunday', 7],
  ['sun', 7],
]);

const ENGLISH_PRIORITIES: Readonly<Record<string, QuickAddPriority>> = {
  low: 1,
  medium: 3,
  high: 5,
};

const RECURRENCE_UNITS: ReadonlySet<string> = new Set([
  'day',
  'days',
  'week',
  'weeks',
  'month',
  'months',
  'year',
  'years',
  'weekday',
  'weekdays',
  'weekend',
  'weekends',
  'morning',
  'evening',
  'night',
]);

const TIME_12H_RE = /^(0?[1-9]|1[0-2])(?::([0-5]\d))?(am|pm)$/i;
const TIME_24H_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const NUMERIC_DATE_RE = /^(\d{2})\/(\d{2})(?:\/(\d{4}))?$/;
const POSITIVE_INT_RE = /^[1-9]\d*$/;
const DAYS_IN_MONTH: readonly number[] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MAX_ISO_YEAR = 9999;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month] ?? 0);
}

function parseTimeWord(raw: string): Temporal.PlainTime | null {
  const m12 = TIME_12H_RE.exec(raw);
  if (m12) {
    const rawHour = Number.parseInt(m12[1]!, 10);
    const minute = m12[2] !== undefined ? Number.parseInt(m12[2], 10) : 0;
    const isAm = m12[3]!.toLowerCase() === 'am';
    const hour = isAm ? (rawHour === 12 ? 0 : rawHour) : rawHour === 12 ? 12 : rawHour + 12;
    return Temporal.PlainTime.from({ hour, minute });
  }
  const m24 = TIME_24H_RE.exec(raw);
  if (!m24) return null;
  return Temporal.PlainTime.from({
    hour: Number.parseInt(m24[1]!, 10),
    minute: Number.parseInt(m24[2]!, 10),
  });
}

function addDaysOrNull(date: Temporal.PlainDate, days: number): Temporal.PlainDate | null {
  try {
    return date.add({ days });
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

function plainDateOrNull(year: number, month: number, day: number): Temporal.PlainDate | null {
  try {
    return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
  } catch (err) {
    if (err instanceof RangeError) return null;
    throw err;
  }
}

type DatePartMatch =
  | { readonly kind: 'matched'; readonly value: Temporal.PlainDate; readonly wordCount: number }
  | { readonly kind: 'unrepresentable'; readonly wordCount: number };

function parseNumericDate(
  raw: string,
  today: Temporal.PlainDate,
  dateOrder: QuickAddDateOrder,
): DatePartMatch | null {
  const match = NUMERIC_DATE_RE.exec(raw);
  if (!match) return null;

  const first = Number.parseInt(match[1]!, 10);
  const second = Number.parseInt(match[2]!, 10);
  const [day, month] = dateOrder === 'mdy' ? [second, first] : [first, second];
  if (month < 1 || month > 12 || day < 1) return null;

  if (match[3] !== undefined) {
    const year = Number.parseInt(match[3], 10);
    if (year < 1 || year > MAX_ISO_YEAR || day > daysInMonth(year, month)) return null;
    const date = plainDateOrNull(year, month, day);
    return date !== null
      ? { kind: 'matched', value: date, wordCount: 1 }
      : { kind: 'unrepresentable', wordCount: 1 };
  }

  // Day/month without year: resolve to the next valid occurrence (today included).
  if (month === 2 && day === 29) {
    for (let year = today.year; year <= Math.min(today.year + 8, MAX_ISO_YEAR); year += 1) {
      if (!isLeapYear(year)) continue;
      const candidate = plainDateOrNull(year, 2, 29);
      if (candidate !== null && Temporal.PlainDate.compare(candidate, today) >= 0) {
        return { kind: 'matched', value: candidate, wordCount: 1 };
      }
    }
    return { kind: 'unrepresentable', wordCount: 1 };
  }

  if (day > (DAYS_IN_MONTH[month] ?? 0)) return null;
  const thisYear = plainDateOrNull(today.year, month, day);
  if (thisYear === null) return { kind: 'unrepresentable', wordCount: 1 };
  if (Temporal.PlainDate.compare(thisYear, today) >= 0) {
    return { kind: 'matched', value: thisYear, wordCount: 1 };
  }
  if (today.year >= MAX_ISO_YEAR) return { kind: 'unrepresentable', wordCount: 1 };
  const nextYear = plainDateOrNull(today.year + 1, month, day);
  return nextYear !== null
    ? { kind: 'matched', value: nextYear, wordCount: 1 }
    : { kind: 'unrepresentable', wordCount: 1 };
}

function startOfNextWeek(
  today: Temporal.PlainDate,
  weekStart: QuickAddWeekStart,
): Temporal.PlainDate | null {
  const daysSinceWeekStart = (today.dayOfWeek - WEEK_START_TO_ISO[weekStart] + 7) % 7;
  return addDaysOrNull(today, 7 - daysSinceWeekStart);
}

interface ParsedPart<T> {
  readonly value: T;
  readonly wordCount: number;
}

function matchDateAt(
  words: readonly QuickAddWord[],
  index: number,
  today: Temporal.PlainDate,
  ctx: QuickAddDateParseContext,
): DatePartMatch | null {
  const first = words[index];
  if (!first) return null;
  const lower = first.text.toLowerCase();

  if (lower === 'today') return { kind: 'matched', value: today, wordCount: 1 };
  if (lower === 'tomorrow') {
    const date = addDaysOrNull(today, 1);
    return date !== null
      ? { kind: 'matched', value: date, wordCount: 1 }
      : { kind: 'unrepresentable', wordCount: 1 };
  }

  if (lower === 'next') {
    const second = words[index + 1];
    if (!second) return null;
    const secondLower = second.text.toLowerCase();
    if (secondLower === 'week') {
      const date = startOfNextWeek(today, ctx.weekStart);
      return date !== null
        ? { kind: 'matched', value: date, wordCount: 2 }
        : { kind: 'unrepresentable', wordCount: 2 };
    }
    const targetDow = ENGLISH_WEEKDAYS.get(secondLower);
    if (targetDow !== undefined) {
      const nextWeekStart = startOfNextWeek(today, ctx.weekStart);
      if (nextWeekStart === null) return { kind: 'unrepresentable', wordCount: 2 };
      const offsetInWeek = (targetDow - WEEK_START_TO_ISO[ctx.weekStart] + 7) % 7;
      const date = addDaysOrNull(nextWeekStart, offsetInWeek);
      return date !== null
        ? { kind: 'matched', value: date, wordCount: 2 }
        : { kind: 'unrepresentable', wordCount: 2 };
    }
    return null;
  }

  const weekdayDow = ENGLISH_WEEKDAYS.get(lower);
  if (weekdayDow !== undefined) {
    const delta = (weekdayDow - today.dayOfWeek + 7) % 7 || 7;
    const date = addDaysOrNull(today, delta);
    return date !== null
      ? { kind: 'matched', value: date, wordCount: 1 }
      : { kind: 'unrepresentable', wordCount: 1 };
  }

  return parseNumericDate(first.text, today, ctx.dateOrder);
}

function matchTimeAt(
  words: readonly QuickAddWord[],
  index: number,
): ParsedPart<Temporal.PlainTime> | null {
  const first = words[index];
  if (!first) return null;
  if (first.text.toLowerCase() === 'at') {
    const second = words[index + 1];
    if (!second) return null;
    const time = parseTimeWord(second.text);
    return time !== null ? { value: time, wordCount: 2 } : null;
  }
  const time = parseTimeWord(first.text);
  return time !== null ? { value: time, wordCount: 1 } : null;
}

function matchRecurrenceWeekday(raw: string): { matched: boolean; hasComma: boolean } {
  const lower = raw.toLowerCase();
  if (ENGLISH_WEEKDAYS.has(lower)) return { matched: true, hasComma: false };
  if (lower.endsWith(',') && ENGLISH_WEEKDAYS.has(lower.slice(0, -1))) {
    return { matched: true, hasComma: true };
  }
  return { matched: false, hasComma: false };
}

function recurrenceSkipCount(
  words: readonly QuickAddWord[],
  index: number,
  today: Temporal.PlainDate,
  ctx: QuickAddDateParseContext,
): number {
  const first = words[index];
  if (!first || first.text.toLowerCase() !== 'every') return 0;

  let cursor = index + 1;
  const nextWord = words[cursor];
  if (!nextWord) return 0;
  if (nextWord.text.toLowerCase() === 'other' || POSITIVE_INT_RE.test(nextWord.text)) {
    cursor += 1;
  }

  const target = words[cursor];
  if (!target) return 0;

  let matchedUnitOrDate = false;
  if (RECURRENCE_UNITS.has(target.text.toLowerCase())) {
    cursor += 1;
    matchedUnitOrDate = true;
  } else {
    const firstWeekday = matchRecurrenceWeekday(target.text);
    if (firstWeekday.matched) {
      cursor += 1;
      matchedUnitOrDate = true;
      let prevHadComma = firstWeekday.hasComma;
      while (cursor < words.length) {
        const current = words[cursor]!;
        if (current.text.toLowerCase() === 'and') {
          const afterAnd = words[cursor + 1];
          if (!afterAnd) break;
          const nextWeekday = matchRecurrenceWeekday(afterAnd.text);
          if (!nextWeekday.matched) break;
          cursor += 2;
          prevHadComma = nextWeekday.hasComma;
          continue;
        }
        if (prevHadComma) {
          const nextWeekday = matchRecurrenceWeekday(current.text);
          if (nextWeekday.matched) {
            cursor += 1;
            prevHadComma = nextWeekday.hasComma;
            continue;
          }
        }
        break;
      }
    } else {
      const datePart = matchDateAt(words, cursor, today, ctx);
      if (datePart !== null) {
        cursor += datePart.wordCount;
        matchedUnitOrDate = true;
      }
    }
  }

  const timePart = matchTimeAt(words, cursor);
  if (timePart !== null) {
    return cursor + timePart.wordCount - index;
  }
  return matchedUnitOrDate ? cursor - index : 0;
}

function findFirstDateInSegment(
  words: readonly QuickAddWord[],
  today: Temporal.PlainDate,
  nowTime: Temporal.PlainTime,
  ctx: QuickAddDateParseContext,
): QuickAddDateMatch | null {
  for (let i = 0; i < words.length;) {
    const skip = recurrenceSkipCount(words, i, today, ctx);
    if (skip > 0) {
      i += skip;
      continue;
    }

    const datePart = matchDateAt(words, i, today, ctx);
    if (datePart !== null) {
      const afterDate = i + datePart.wordCount;
      const timePart = matchTimeAt(words, afterDate);
      if (datePart.kind === 'unrepresentable') {
        i = afterDate + (timePart !== null ? timePart.wordCount : 0);
        continue;
      }
      const start = words[i]!.start;
      if (timePart !== null) {
        return {
          start,
          end: words[afterDate + timePart.wordCount - 1]!.end,
          value: { kind: 'datetime', date: datePart.value, time: timePart.value },
        };
      }
      return {
        start,
        end: words[afterDate - 1]!.end,
        value: { kind: 'all_day', date: datePart.value },
      };
    }

    const timePart = matchTimeAt(words, i);
    if (timePart !== null) {
      const start = words[i]!.start;
      const afterTime = i + timePart.wordCount;
      const trailingDate = matchDateAt(words, afterTime, today, ctx);
      if (trailingDate !== null) {
        if (trailingDate.kind === 'unrepresentable') {
          i = afterTime + trailingDate.wordCount;
          continue;
        }
        return {
          start,
          end: words[afterTime + trailingDate.wordCount - 1]!.end,
          value: { kind: 'datetime', date: trailingDate.value, time: timePart.value },
        };
      }
      const date =
        Temporal.PlainTime.compare(timePart.value, nowTime) <= 0 ? addDaysOrNull(today, 1) : today;
      if (date === null) {
        i += timePart.wordCount;
        continue;
      }
      return {
        start,
        end: words[afterTime - 1]!.end,
        value: { kind: 'datetime', date, time: timePart.value },
      };
    }

    i += 1;
  }
  return null;
}

export const englishQuickAddLanguagePack: QuickAddLanguagePack = {
  locale: 'en',
  priorityKeywords: ENGLISH_PRIORITIES,
  findFirstDate(segments, ctx) {
    const today = ctx.now.toPlainDate();
    const nowTime = ctx.now.toPlainTime();
    for (const segment of segments) {
      const match = findFirstDateInSegment(segment, today, nowTime, ctx);
      if (match !== null) return match;
    }
    return null;
  },
};
