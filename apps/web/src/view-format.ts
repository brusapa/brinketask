import type { Me, TaskDto } from '@brinketask/core';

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
function dateTimeLabel(date: Temporal.PlainDateTime, profile: Me) {
  return (
    dateLabel(date.toPlainDate(), profile.dateFormat) +
    ', ' +
    timeLabel(date.toPlainTime(), profile)
  );
}
export function instantLabel(value: string, profile: Me) {
  return dateTimeLabel(
    Temporal.Instant.from(value).toZonedDateTimeISO(profile.timeZone).toPlainDateTime(),
    profile,
  );
}
export function dueLabel(task: Pick<TaskDto, 'dueAt' | 'dueDate' | 'dueTime'>, profile: Me) {
  if (!task.dueDate) return '';
  if (task.dueAt) return instantLabel(task.dueAt, profile);
  const date = Temporal.PlainDate.from(task.dueDate);
  return task.dueTime
    ? dateTimeLabel(date.toPlainDateTime(task.dueTime), profile)
    : dateLabel(date, profile.dateFormat);
}
