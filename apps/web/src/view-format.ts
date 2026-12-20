import type { TFunction } from 'i18next';
import type { Me, TaskDto } from '@brinketask/core';

export function firstWeekday(value: Me['weekStart']) {
  const day = Number(value);
  return Number.isInteger(day) && day >= 1 && day <= 7 ? day : 1;
}

export function dateLabel(date: Temporal.PlainDate, format: string) {
  const [year, month, day] = date.toString().split('-');
  if (format === 'yyyy-MM-dd') return date.toString();
  return format === 'MM/dd/yyyy' ? [month, day, year].join('/') : [day, month, year].join('/');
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
