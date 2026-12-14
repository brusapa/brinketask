import type { Me, TaskDto } from '@brinketask/core';

export function instantLabel(value: string, profile: Me) {
  return Temporal.Instant.from(value)
    .toZonedDateTimeISO(profile.timeZone)
    .toLocaleString(profile.locale, { dateStyle: 'medium', timeStyle: 'short' });
}
export function dueLabel(task: Pick<TaskDto, 'dueAt' | 'dueDate' | 'dueTime'>, profile: Me) {
  if (!task.dueDate) return '';
  if (task.dueAt) return instantLabel(task.dueAt, profile);
  const date = Temporal.PlainDate.from(task.dueDate);
  return task.dueTime
    ? date
        .toPlainDateTime(task.dueTime)
        .toLocaleString(profile.locale, { dateStyle: 'medium', timeStyle: 'short' })
    : date.toLocaleString(profile.locale, { dateStyle: 'medium' });
}
