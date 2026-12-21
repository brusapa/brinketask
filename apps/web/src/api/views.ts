import {
  completedViewResponseSchema,
  next7ViewResponseSchema,
  tagTasksResponseSchema,
  todayViewResponseSchema,
  tomorrowViewResponseSchema,
  type TaskSortMode,
} from '@brinketask/core';
import { request } from './tasks';

export type OpenView = 'today' | 'tomorrow' | 'next7' | `tag/${string}`;
export type SmartView = OpenView | 'completed';

export async function sections(view: OpenView, sort: TaskSortMode) {
  const query = '?sort=' + sort;
  if (view === 'today') {
    const { overdue, today } = await request('/views/today' + query, todayViewResponseSchema);
    return [
      { heading: 'overdue', tasks: overdue },
      { heading: 'today', tasks: today },
    ];
  }
  if (view === 'next7') {
    const { days } = await request('/views/next7' + query, next7ViewResponseSchema);
    return days.map(({ date, tasks }) => ({ heading: date, tasks }));
  }
  const { tasks } =
    view === 'tomorrow'
      ? await request('/views/tomorrow' + query, tomorrowViewResponseSchema)
      : await request(
          '/tags/' + encodeURIComponent(view.slice(4)) + '/tasks' + query,
          tagTasksResponseSchema,
        );
  return [{ heading: '', tasks }];
}
export const completed = (cursor?: string) =>
  request(
    '/views/completed' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    completedViewResponseSchema,
  );
export { counts } from './tasks';
