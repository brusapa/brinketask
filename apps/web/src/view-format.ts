import type { TFunction } from 'i18next';
import { classifyTaskForSmartList, type Me, type TaskDto } from '@brinketask/core';

export function firstWeekday(value: Me['weekStart']) {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= 7 ? day : 1;
}

export function dateLabel(date: Temporal.PlainDate, format: string) {
  const [year, month, day] = date.toString().split('-');
  if (format === 'yyyy-MM-dd') return date.toString();
  return format === 'MM/dd/yyyy' ? [month, day, year].join('/') : [day, month, year].join('/');
}
export function dayHeading(date: Temporal.PlainDate, profile: Me, t: TFunction) {
  return t('views.weekdayDate', {
    weekday: date.toLocaleString(profile.locale, { weekday: 'long' }),
    date: dateLabel(date, profile.dateFormat),
  });
}
export function timeLabel(time: Temporal.PlainTime, profile: Me) {
  return time.toLocaleString(profile.locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: profile.timeFormat24h ? 'h23' : 'h12',
  });
}
function dateTimeLabel(date: Temporal.PlainDateTime, profile: Me, t: TFunction) {
  return t('views.dateTime', {
    date: dateLabel(date.toPlainDate(), profile.dateFormat),
    time: timeLabel(date.toPlainTime(), profile),
  });
}
export function instantLabel(value: string, profile: Me, t: TFunction) {
  return dateTimeLabel(
    Temporal.Instant.from(value).toZonedDateTimeISO(profile.timeZone).toPlainDateTime(),
    profile,
    t,
  );
}
export function dueLabel(
  task: Pick<TaskDto, 'dueAt' | 'dueDate' | 'dueTime'>,
  profile: Me,
  t: TFunction,
) {
  if (!task.dueDate) return '';
  if (task.dueAt) return instantLabel(task.dueAt, profile, t);
  const date = Temporal.PlainDate.from(task.dueDate);
  return task.dueTime
    ? dateTimeLabel(date.toPlainDateTime(task.dueTime), profile, t)
    : dateLabel(date, profile.dateFormat);
}

export function relativeDue(task: TaskDto, profile: Me, t: TFunction, now: Temporal.Instant) {
  if (!task.dueDate) return { label: '', overdue: false };
  const zoned = now.toZonedDateTimeISO(profile.timeZone);
  const pinned = task.dueAt
    ? Temporal.Instant.from(task.dueAt).toZonedDateTimeISO(profile.timeZone)
    : null;
  const date = pinned?.toPlainDate() ?? Temporal.PlainDate.from(task.dueDate);
  const time =
    pinned?.toPlainTime() ?? (task.dueTime ? Temporal.PlainTime.from(task.dueTime) : null);
  const days = zoned.toPlainDate().until(date).days;
  const day =
    days === 0
      ? t('views.today')
      : days === 1
        ? t('views.tomorrow')
        : days === -1
          ? t('visual.yesterday')
          : days > 1 && days < 7
            ? date.toLocaleString(profile.locale, { weekday: 'short' })
            : dateLabel(date, profile.dateFormat);
  return {
    label: time ? t('views.dateTime', { date: day, time: timeLabel(time, profile) }) : day,
    overdue: classifyTaskForSmartList(task, profile.timeZone, now).bucket === 'overdue',
  };
}
