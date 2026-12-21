import {
  getNext7DaysDates,
  getProfileToday,
  isCivilDayInNext7Days,
  type CountsResponse,
} from '@brinketask/core';
import { and, eq, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Db } from '../db/client.js';
import { tags, tasks, taskTags } from '../db/schema.js';
import type { Logger } from '../logger.js';
import {
  classifyRowSafely,
  loadAccessibleLists,
  PINNED_DATE_PADDING_DAYS,
  readUserTimeZone,
} from './views.js';

/**
 * Computes sidebar open-task counts for the authenticated user in one `REPEATABLE READ READ ONLY`
 * snapshot with a constant number of queries (no N+1).
 *
 * Parity guarantees against the existing collection/view endpoints at the same instant:
 * - `smart.today`: `GET /api/v1/views/today` (`overdue.length + today.length`)
 * - `smart.tomorrow`: `GET /api/v1/views/tomorrow` (`tasks.length`)
 * - `smart.next7`: `GET /api/v1/views/next7` (sum of `day.tasks.length` across all 7 days)
 * - `smart.inbox`: `GET /api/v1/lists/:inboxId/tasks` (`tasks.length`)
 * - `lists[listId]`: `GET /api/v1/lists/:listId/tasks` (`tasks.length`, top-level open tasks only)
 * - `tags[tagId]`: `GET /api/v1/tags/:tagId/tasks` (`tasks.length`, open tasks and subtasks)
 */
export async function getSidebarCounts(
  db: Db,
  userId: string,
  now: Temporal.Instant,
  logger?: Logger,
): Promise<CountsResponse> {
  return db.transaction(
    async (tx) => {
      const profileZone = await readUserTimeZone(tx, userId, logger);
      const [accessibleLists, ownedTags] = await Promise.all([
        loadAccessibleLists(tx, userId),
        tx
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.ownerId, userId), isNull(tags.deletedAt))),
      ]);

      const listCounts: Record<string, number> = {};
      for (const list of accessibleLists) {
        listCounts[list.id] = 0;
      }

      const tagCounts: Record<string, number> = {};
      for (const tag of ownedTags) {
        tagCounts[tag.id] = 0;
      }

      if (accessibleLists.length === 0) {
        return {
          smart: { today: 0, tomorrow: 0, next7: 0, inbox: 0 },
          lists: listCounts,
          tags: tagCounts,
        };
      }

      const accessibleListIds = accessibleLists.map((l) => l.id);
      const ownedTagIds = ownedTags.map((t) => t.id);
      const inboxListId = accessibleLists.find(
        (l) => l.kind === 'inbox' && l.ownerId === userId,
      )?.id;

      const today = getProfileToday(profileZone, now);
      const dayDates = getNext7DaysDates(today);
      const upperDate = dayDates[dayDates.length - 1]!.add({
        days: PINNED_DATE_PADDING_DAYS,
      }).toString();

      const parentTask = alias(tasks, 'parent_task');

      const [listCountRows, tagCountRows, smartCandidates] = await Promise.all([
        tx
          .select({
            listId: tasks.listId,
            count: sql<number>`COUNT(*)::int`,
          })
          .from(tasks)
          .where(
            and(
              inArray(tasks.listId, accessibleListIds),
              eq(tasks.status, 'open'),
              isNull(tasks.parentId),
              isNull(tasks.deletedAt),
            ),
          )
          .groupBy(tasks.listId),
        ownedTagIds.length > 0
          ? tx
              .select({
                tagId: taskTags.tagId,
                count: sql<number>`COUNT(*)::int`,
              })
              .from(taskTags)
              .innerJoin(tasks, eq(tasks.id, taskTags.taskId))
              .leftJoin(
                parentTask,
                and(eq(parentTask.id, tasks.parentId), isNull(parentTask.deletedAt)),
              )
              .where(
                and(
                  inArray(taskTags.tagId, ownedTagIds),
                  inArray(tasks.listId, accessibleListIds),
                  eq(tasks.status, 'open'),
                  isNull(tasks.deletedAt),
                  or(isNull(tasks.parentId), isNotNull(parentTask.id)),
                ),
              )
              .groupBy(taskTags.tagId)
          : Promise.resolve([]),
        tx
          .select({
            id: tasks.id,
            dateKind: tasks.dateKind,
            dueDate: tasks.dueDate,
            dueTime: tasks.dueTime,
            timeZone: tasks.timeZone,
            dueAt: tasks.dueAt,
          })
          .from(tasks)
          .leftJoin(
            parentTask,
            and(eq(parentTask.id, tasks.parentId), isNull(parentTask.deletedAt)),
          )
          .where(
            and(
              inArray(tasks.listId, accessibleListIds),
              eq(tasks.status, 'open'),
              isNull(tasks.deletedAt),
              isNotNull(tasks.dueDate),
              lte(tasks.dueDate, upperDate),
              or(isNull(tasks.parentId), isNotNull(parentTask.id)),
            ),
          ),
      ]);

      for (const row of listCountRows) {
        listCounts[row.listId] = Number(row.count);
      }
      for (const row of tagCountRows) {
        tagCounts[row.tagId] = Number(row.count);
      }

      const loggedTaskIds = new Set<string>();
      let todayCount = 0;
      let tomorrowCount = 0;
      let next7Count = 0;

      for (const row of smartCandidates) {
        const classification = classifyRowSafely(row, profileZone, now, logger, loggedTaskIds);
        if (!classification) continue;
        if (classification.bucket === 'overdue' || classification.bucket === 'today') {
          todayCount += 1;
        } else if (classification.bucket === 'tomorrow') {
          tomorrowCount += 1;
        }
        if (isCivilDayInNext7Days(classification.civilDay, today)) {
          next7Count += 1;
        }
      }

      const inboxCount = inboxListId !== undefined ? (listCounts[inboxListId] ?? 0) : 0;

      return {
        smart: {
          today: todayCount,
          tomorrow: tomorrowCount,
          next7: next7Count,
          inbox: inboxCount,
        },
        lists: listCounts,
        tags: tagCounts,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
