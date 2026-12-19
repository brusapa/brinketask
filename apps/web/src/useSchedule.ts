import { dateLabel } from './view-format';
import { useState } from 'react';
import {
  assertHasOccurrence,
  buildEditorRRule,
  nextOccurrence,
  RecurrenceExhaustedError,
  RRuleParseError,
  parseRRule,
  formatRRule,
  validateRepeatFromRule,
  isValidIsoPlainDateString,
  type Me,
  ISO_TO_WEEKDAY,
  type IsoWeekday,
  type WeekdayCode,
  type RRuleFreq,
  type TaskDto,
  type TaskDateKind,
  type UpdateTaskInput,
  type EditorRRulePreset,
} from '@brinketask/core';

export const presets = [
  'none',
  'daily',
  'weekdays',
  'weekly',
  'monthly_on_day',
  'monthly_on_weekday',
  'yearly',
  'custom',
] as const;
type Preset = (typeof presets)[number] | 'stored';
export const units = { minutes: 1, hours: 60, days: 1440 };
export type Unit = keyof typeof units;
function initial(task: TaskDto, defaultTime: string) {
  const stored = task.rrule ? parseRRule(task.rrule, { mode: 'stored' }) : null;
  const reminders = task.reminders.map<{ id: string; amount: string; unit: Unit; time: string }>(
    (r) => {
      const minutes = r.offsetMinutes ?? 0;
      const unit =
        minutes > 0 && minutes % units.days === 0
          ? 'days'
          : minutes > 0 && minutes % units.hours === 0
            ? 'hours'
            : 'minutes';
      return {
        id: r.id,
        amount: String(r.daysBefore ?? minutes / units[unit]),
        unit,
        time: r.atTime?.slice(0, 5) ?? defaultTime,
      };
    },
  );
  return {
    kind: task.dateKind,
    date: task.dueDate ?? '',
    time: task.dueTime?.slice(0, 5) ?? '',
    zone: task.timeZone ?? '',
    preset: (task.rrule ? 'stored' : 'none') as Preset,
    frequency: 'DAILY' as RRuleFreq,
    interval: '1',
    days: [] as WeekdayCode[],
    day: String(task.dueDate ? Temporal.PlainDate.from(task.dueDate).day : 1),
    nth: '1',
    weekday: 'MO' as WeekdayCode,
    end: stored?.count ? 'count' : stored?.until ? 'until' : 'never',
    count: String(stored?.count ?? 3),
    until: stored?.until?.toString() ?? '',
    from: task.repeatFrom ?? 'due',
    reminders,
    remindersEdited: false,
    reminderDrafts: {} as Partial<
      Record<TaskDateKind, { reminders: typeof reminders; remindersEdited: boolean }>
    >,
  };
}
export type Draft = ReturnType<typeof initial>;
function ruleFor(d: Draft, task: TaskDto) {
  if (d.kind === 'none' || d.preset === 'none') return null;
  const bounds =
    d.end === 'count'
      ? { count: Number(d.count) }
      : d.end === 'until'
        ? { until: Temporal.PlainDate.from(d.until) }
        : {};
  if (d.preset === 'stored' && task.rrule) {
    const stored = parseRRule(task.rrule, { mode: 'stored' });
    if (stored.count === bounds.count && stored.until?.toString() === bounds.until?.toString())
      return task.rrule;
    const pattern = { ...stored };
    delete pattern.count;
    delete pattern.until;
    return formatRRule({ ...pattern, ...bounds });
  }
  if (d.preset === 'stored') return null;
  let preset: EditorRRulePreset;
  switch (d.preset) {
    case 'custom':
      preset = {
        preset: d.preset,
        freq: d.frequency,
        interval: Number(d.interval),
        ...(d.frequency === 'WEEKLY' ? { byDay: d.days.map((weekday) => ({ weekday })) } : {}),
      };
      break;
    case 'weekly':
      preset = { preset: d.preset, byDay: d.days };
      break;
    case 'monthly_on_day':
      preset = { preset: d.preset, day: Number(d.day) };
      break;
    case 'monthly_on_weekday':
      preset = { preset: d.preset, byDay: { nth: Number(d.nth), weekday: d.weekday } };
      break;
    default:
      preset = { preset: d.preset };
  }
  return buildEditorRRule({ ...preset, ...bounds });
}
function evaluate(d: Draft, task: TaskDto, dateFormat: string) {
  try {
    let rule = ruleFor(d, task);
    if (!rule) return { error: null, rule, dates: [], completion: false, from: null, parsed: null };
    const mode = d.preset === 'stored' ? 'stored' : 'strict';
    let parsed = parseRRule(rule, { mode });
    const completion = !parsed.byDay && !parsed.byMonthDay && !parsed.byMonth;
    if (completion && d.from === 'completion') {
      if (parsed.presentParts.some((part) => ['RSCALE', 'SKIP', 'WKST'].includes(part))) {
        const plain = { ...parsed, skip: 'OMIT' as const, wkst: 'MO' as const };
        delete plain.rscale;
        rule = formatRRule(plain);
        parsed = parseRRule(rule, { mode });
      }
      validateRepeatFromRule(parsed, 'completion');
    }
    const due = Temporal.PlainDate.from(d.date);
    const from = completion ? d.from : 'due';
    const unchanged = rule === task.rrule && from === (task.repeatFrom ?? 'due');
    const anchor =
      unchanged && task.seriesStart && d.date >= task.seriesStart
        ? Temporal.PlainDate.from(task.seriesStart)
        : due;
    if (!unchanged || d.date !== task.dueDate) assertHasOccurrence(parsed, anchor);
    const dates: string[] = [];
    let occurrenceCount = unchanged ? task.occurrenceCount : 0;
    let date = due;
    // Project civil dates assuming each occurrence is completed on its displayed day.
    while (
      occurrenceCount < (parsed.count ?? Infinity) &&
      (!parsed.until || Temporal.PlainDate.compare(date, parsed.until) <= 0)
    ) {
      dates.push(dateLabel(date, dateFormat));
      if (dates.length === 3) break;
      const next = nextOccurrence(
        {
          dateKind: 'allday',
          dueDate: date,
          seriesStart: anchor,
          occurrenceCount,
          rrule: rule,
          repeatFrom: from,
        },
        { userTimeZone: 'UTC', completedAt: date.toZonedDateTime('UTC').toInstant() },
      );
      if (next.status === 'ended') break;
      date = next.dueDate;
      occurrenceCount = next.occurrenceCount;
    }
    return { error: null, rule, parsed, dates, completion, from, anchor };
  } catch (e) {
    const error =
      e instanceof RecurrenceExhaustedError
        ? 'recurrence_exhausted'
        : e instanceof RRuleParseError || e instanceof RangeError
          ? 'invalid_rrule'
          : null;
    if (!error) throw e;
    return { error, rule: null, parsed: null, dates: [], completion: false, from: null } as const;
  }
}
export function useSchedule(task: TaskDto, profile: Me) {
  const key = task.id + ':' + task.version;
  const [savedKey, setKey] = useState(key);
  const [draft, setDraft] = useState(() => initial(task, profile.defaultAlldayReminderTime));
  if (key !== savedKey) {
    setKey(key);
    setDraft(initial(task, profile.defaultAlldayReminderTime));
  }
  const result = evaluate(draft, task, profile.dateFormat);
  function patch(): Partial<UpdateTaskInput> | null {
    if (result.error) return null;
    const p: Partial<UpdateTaskInput> = {};
    if (draft.kind !== task.dateKind) p.dateKind = draft.kind;
    if (draft.kind !== 'none' && draft.date !== task.dueDate) p.dueDate = draft.date;
    if (draft.kind === 'datetime') {
      if (draft.time !== task.dueTime?.slice(0, 5)) p.dueTime = draft.time;
      if ((draft.zone || null) !== task.timeZone) p.timeZone = draft.zone || null;
    }
    const { from } = result;
    if (result.rule !== task.rrule || from !== task.repeatFrom) {
      p.rrule = result.rule;
      p.repeatFrom = from;
    }
    if (draft.remindersEdited || p.dateKind)
      p.reminders = draft.reminders.map((r) =>
        draft.kind === 'datetime'
          ? { kind: 'offset', offsetMinutes: Number(r.amount) * units[r.unit] }
          : { kind: 'allday', daysBefore: Number(r.amount), atTime: r.time },
      );
    return p;
  }
  return {
    draft,
    changeKind(kind: TaskDateKind) {
      setDraft((prev) => ({
        ...prev,
        kind,
        reminders: prev.reminderDrafts[kind]?.reminders ?? [],
        remindersEdited: prev.reminderDrafts[kind]?.remindersEdited ?? false,
        reminderDrafts: {
          ...prev.reminderDrafts,
          [prev.kind]: { reminders: prev.reminders, remindersEdited: prev.remindersEdited },
        },
      }));
    },
    update: (value: Partial<Draft>) => {
      setDraft((prev) => {
        const next = { ...prev, ...value };
        if (value.preset && isValidIsoPlainDateString(next.date)) {
          const due = Temporal.PlainDate.from(next.date);
          const weekday = ISO_TO_WEEKDAY[due.dayOfWeek as IsoWeekday];
          if (value.preset === 'weekly') next.days = [weekday];
          if (value.preset === 'monthly_on_day') next.day = String(due.day);
          if (value.preset === 'monthly_on_weekday') {
            next.weekday = weekday;
            next.nth = due.day + 7 > due.daysInMonth ? '-1' : String(Math.ceil(due.day / 7));
          }
        }
        return next;
      });
    },
    result,
    patch,
  };
}
