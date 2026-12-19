import {
  getProfileToday,
  NOTIFICATION_REPORT_DEFAULT_DAYS,
  NOTIFICATION_REPORT_MAX_DAYS,
  NOTIFICATION_SLA_THRESHOLD_MS,
  parseIsoPlainDate,
  type NotificationReportDailyEntryDto,
  type NotificationReportQuery,
  type NotificationReportResponse,
} from '@brinketask/core';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import type { Logger } from '../logger.js';
import { ApiError, badRequest } from '../tasks/errors.js';
import { resolveStoredProfileTimeZone } from '../tasks/service.js';

const MIDNIGHT = new Temporal.PlainTime(0, 0, 0);

interface DailyReportSqlRow {
  readonly civil_day: string;
  readonly scheduled: number;
  readonly accepted: number;
  readonly failed: number;
  readonly gone: number;
  readonly expired: number;
  readonly cancelled: number;
  readonly clicked: number;
  readonly actioned: number;
  readonly action_complete: number;
  readonly action_snooze_10m: number;
  readonly action_snooze_1h: number;
  readonly action_snooze_tomorrow: number;
  readonly within_60s_count: number;
  readonly eligible_count: number;
  readonly [key: string]: unknown;
}

interface LatencySqlRow {
  readonly sample_count: number;
  readonly p50_ms: string | number | null;
  readonly p95_ms: string | number | null;
  readonly max_ms: string | number | null;
  readonly [key: string]: unknown;
}

function resolveCivilDateRange(
  query: NotificationReportQuery,
  today: Temporal.PlainDate,
): {
  readonly from: Temporal.PlainDate;
  readonly to: Temporal.PlainDate;
  readonly days: number;
} {
  let from: Temporal.PlainDate;
  let to: Temporal.PlainDate;

  if (query.from !== undefined && query.to !== undefined) {
    from = parseIsoPlainDate(query.from);
    to = parseIsoPlainDate(query.to);
  } else if (query.from !== undefined) {
    from = parseIsoPlainDate(query.from);
    to = today;
  } else if (query.to !== undefined) {
    to = parseIsoPlainDate(query.to);
    from = to.subtract({ days: NOTIFICATION_REPORT_DEFAULT_DAYS - 1 });
  } else {
    to = today;
    from = today.subtract({ days: NOTIFICATION_REPORT_DEFAULT_DAYS - 1 });
  }

  if (Temporal.PlainDate.compare(from, to) > 0) {
    throw badRequest('invalid_date_range');
  }

  const days = from.until(to, { largestUnit: 'days' }).days + 1;
  if (days > NOTIFICATION_REPORT_MAX_DAYS) {
    throw badRequest('date_range_too_large');
  }

  return { from, to, days };
}

function toNullableNonNegativeInt(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.round(parsed));
}

/**
 * Computes the caller's notification delivery and latency report (`GET /api/v1/notifications/report`)
 * in a single `REPEATABLE READ READ ONLY` snapshot.
 *
 * - Strictly scoped to `reminder_jobs.user_id = userId`.
 * - Civil days are interpreted in the caller's profile time zone (`users.time_zone`).
 * - Default window: last 14 civil days inclusive ending today; maximum: 90 civil days inclusive.
 * - Counts separate `accepted`, provider/transport `failed` (excluding lifecycle closures
 *   `expired`/`job_cancelled`/`job_handled`/`task_unavailable`), OS/browser-side `gone` (404/410
 *   or revoked subscription), `expired` jobs (> 1 h late with 0 accepted deliveries), `cancelled`
 *   jobs, `clicked` jobs (notification body opened the app), and `actioned` jobs (total + per
 *   action).
 * - SPEC §9 60 s SLA excludes OS/browser-side `gone` failures, cancelled jobs, zero-subscription
 *   `done` jobs, future pending jobs, and still-in-flight jobs < 60 s past `fire_at`, while
 *   counting slow accepted deliveries (>= 60 s), provider `failed` deliveries, `expired`
 *   deliveries/jobs, and overdue (> 60 s) unclaimed/in-flight jobs against the target.
 */
export async function getNotificationReport(
  db: Db,
  userId: string,
  query: NotificationReportQuery,
  now: Temporal.Instant,
  logger?: Logger,
): Promise<NotificationReportResponse> {
  return db.transaction(
    async (tx) => {
      const [user] = await tx
        .select({ timeZone: users.timeZone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!user) {
        throw new ApiError(401, 'unauthenticated');
      }

      const timeZone = resolveStoredProfileTimeZone(user.timeZone, userId, logger);
      const today = getProfileToday(timeZone, now);
      const { from, to, days } = resolveCivilDateRange(query, today);

      const rangeStartUtc = from.toZonedDateTime({ timeZone, plainTime: MIDNIGHT }).toInstant();
      const rangeEndExclusiveUtc = to
        .add({ days: 1 })
        .toZonedDateTime({ timeZone, plainTime: MIDNIGHT })
        .toInstant();

      const rangeStartIso = rangeStartUtc.toString();
      const rangeEndIso = rangeEndExclusiveUtc.toString();
      const nowIso = now.toString();

      const dailyRows = await tx.execute<DailyReportSqlRow>(sql`
        WITH window_jobs AS (
          SELECT
            j.id,
            j.fire_at,
            j.status,
            (j.fire_at AT TIME ZONE ${timeZone})::date AS civil_day
          FROM reminder_jobs j
          WHERE j.user_id = ${userId}
            AND j.fire_at >= ${rangeStartIso}::timestamptz
            AND j.fire_at < ${rangeEndIso}::timestamptz
        ),
        job_deliveries AS (
          SELECT
            d.job_id,
            COUNT(*)::int AS total_deliveries,
            COUNT(*) FILTER (WHERE d.status = 'accepted')::int AS accepted_deliveries,
            COUNT(*) FILTER (
              WHERE d.status = 'failed'
                AND (
                  d.error IS NULL
                  OR d.error NOT IN ('expired', 'job_cancelled', 'job_handled', 'task_unavailable')
                )
            )::int AS failed_deliveries,
            COUNT(*) FILTER (WHERE d.status = 'gone')::int AS gone_deliveries,
            COUNT(*) FILTER (WHERE d.status = 'failed' AND d.error = 'expired')::int AS expired_deliveries,
            COUNT(*) FILTER (
              WHERE d.status = 'accepted'
                AND d.sent_at IS NOT NULL
                AND EXTRACT(EPOCH FROM (d.sent_at - wj.fire_at)) * 1000 < ${NOTIFICATION_SLA_THRESHOLD_MS}
            )::int AS within_60s_deliveries,
            COUNT(*) FILTER (
              WHERE d.status IN ('pending', 'sending')
                AND wj.status IN ('pending', 'dispatching')
                AND wj.fire_at <= (${nowIso}::timestamptz - interval '60 seconds')
            )::int AS overdue_inflight_deliveries,
            BOOL_OR(d.clicked_at IS NOT NULL AND d.action IS NULL) AS any_clicked,
            BOOL_OR(d.action IS NOT NULL) AS any_actioned,
            BOOL_OR(d.action = 'complete') AS action_complete,
            BOOL_OR(d.action = 'snooze_10m') AS action_snooze_10m,
            BOOL_OR(d.action = 'snooze_1h') AS action_snooze_1h,
            BOOL_OR(d.action = 'snooze_tomorrow') AS action_snooze_tomorrow
          FROM window_jobs wj
          JOIN notification_deliveries d ON d.job_id = wj.id
          GROUP BY d.job_id
        )
        SELECT
          wj.civil_day::text AS civil_day,
          COUNT(*)::int AS scheduled,
          COALESCE(SUM(COALESCE(jd.accepted_deliveries, 0)), 0)::int AS accepted,
          COALESCE(SUM(COALESCE(jd.failed_deliveries, 0)), 0)::int AS failed,
          COALESCE(SUM(COALESCE(jd.gone_deliveries, 0)), 0)::int AS gone,
          COUNT(*) FILTER (WHERE wj.status = 'expired')::int AS expired,
          COUNT(*) FILTER (WHERE wj.status = 'cancelled')::int AS cancelled,
          COUNT(*) FILTER (WHERE COALESCE(jd.any_clicked, false))::int AS clicked,
          COUNT(*) FILTER (WHERE COALESCE(jd.any_actioned, false))::int AS actioned,
          COUNT(*) FILTER (WHERE COALESCE(jd.action_complete, false))::int AS action_complete,
          COUNT(*) FILTER (WHERE COALESCE(jd.action_snooze_10m, false))::int AS action_snooze_10m,
          COUNT(*) FILTER (WHERE COALESCE(jd.action_snooze_1h, false))::int AS action_snooze_1h,
          COUNT(*) FILTER (WHERE COALESCE(jd.action_snooze_tomorrow, false))::int AS action_snooze_tomorrow,
          COALESCE(SUM(COALESCE(jd.within_60s_deliveries, 0)), 0)::int AS within_60s_count,
          COALESCE(SUM(
            COALESCE(jd.accepted_deliveries, 0)
            + COALESCE(jd.failed_deliveries, 0)
            + COALESCE(jd.expired_deliveries, 0)
            + COALESCE(jd.overdue_inflight_deliveries, 0)
            + CASE
                WHEN COALESCE(jd.total_deliveries, 0) = 0
                  AND (
                    wj.status = 'expired'
                    OR (
                      wj.status IN ('pending', 'dispatching')
                      AND wj.fire_at <= (${nowIso}::timestamptz - interval '60 seconds')
                    )
                  )
                THEN 1
                ELSE 0
              END
          ), 0)::int AS eligible_count
        FROM window_jobs wj
        LEFT JOIN job_deliveries jd ON jd.job_id = wj.id
        GROUP BY wj.civil_day
        ORDER BY wj.civil_day ASC
      `);

      const [latencyRow] = await tx.execute<LatencySqlRow>(sql`
        SELECT
          COUNT(*)::int AS sample_count,
          ROUND(percentile_cont(0.5) WITHIN GROUP (
            ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (d.sent_at - j.fire_at)) * 1000)
          ))::bigint AS p50_ms,
          ROUND(percentile_cont(0.95) WITHIN GROUP (
            ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (d.sent_at - j.fire_at)) * 1000)
          ))::bigint AS p95_ms,
          ROUND(MAX(
            GREATEST(0, EXTRACT(EPOCH FROM (d.sent_at - j.fire_at)) * 1000)
          ))::bigint AS max_ms
        FROM reminder_jobs j
        JOIN notification_deliveries d ON d.job_id = j.id
        WHERE j.user_id = ${userId}
          AND j.fire_at >= ${rangeStartIso}::timestamptz
          AND j.fire_at < ${rangeEndIso}::timestamptz
          AND d.status = 'accepted'
          AND d.sent_at IS NOT NULL
      `);

      const byDate = new Map<string, DailyReportSqlRow>();
      for (const row of dailyRows) {
        byDate.set(row.civil_day, row);
      }

      let scheduled = 0;
      let accepted = 0;
      let failed = 0;
      let gone = 0;
      let expired = 0;
      let cancelled = 0;
      let clicked = 0;
      let actioned = 0;
      let actionComplete = 0;
      let actionSnooze10m = 0;
      let actionSnooze1h = 0;
      let actionSnoozeTomorrow = 0;
      let within60sCount = 0;
      let eligibleCount = 0;

      const daily: NotificationReportDailyEntryDto[] = [];
      for (let i = 0; i < days; i += 1) {
        const dayStr = from.add({ days: i }).toString();
        const row = byDate.get(dayStr);
        const dayScheduled = Number(row?.scheduled ?? 0);
        const dayAccepted = Number(row?.accepted ?? 0);
        const dayFailed = Number(row?.failed ?? 0);
        const dayGone = Number(row?.gone ?? 0);
        const dayExpired = Number(row?.expired ?? 0);
        const dayCancelled = Number(row?.cancelled ?? 0);
        const dayClicked = Number(row?.clicked ?? 0);
        const dayActioned = Number(row?.actioned ?? 0);
        const dayWithin60s = Number(row?.within_60s_count ?? 0);
        const dayEligible = Number(row?.eligible_count ?? 0);

        scheduled += dayScheduled;
        accepted += dayAccepted;
        failed += dayFailed;
        gone += dayGone;
        expired += dayExpired;
        cancelled += dayCancelled;
        clicked += dayClicked;
        actioned += dayActioned;
        actionComplete += Number(row?.action_complete ?? 0);
        actionSnooze10m += Number(row?.action_snooze_10m ?? 0);
        actionSnooze1h += Number(row?.action_snooze_1h ?? 0);
        actionSnoozeTomorrow += Number(row?.action_snooze_tomorrow ?? 0);
        within60sCount += dayWithin60s;
        eligibleCount += dayEligible;

        daily.push({
          date: dayStr,
          scheduled: dayScheduled,
          accepted: dayAccepted,
          failed: dayFailed,
          gone: dayGone,
          expired: dayExpired,
          cancelled: dayCancelled,
          clicked: dayClicked,
          actioned: dayActioned,
          within60sCount: dayWithin60s,
          eligibleCount: dayEligible,
        });
      }

      const sampleCount = Number(latencyRow?.sample_count ?? 0);
      return {
        range: {
          from: from.toString(),
          to: to.toString(),
          timeZone,
          days,
        },
        counts: {
          scheduled,
          accepted,
          failed,
          gone,
          expired,
          cancelled,
          clicked,
          actioned,
          actionedByAction: {
            complete: actionComplete,
            snooze_10m: actionSnooze10m,
            snooze_1h: actionSnooze1h,
            snooze_tomorrow: actionSnoozeTomorrow,
          },
        },
        latency: {
          sampleCount,
          p50Ms: sampleCount > 0 ? toNullableNonNegativeInt(latencyRow?.p50_ms) : null,
          p95Ms: sampleCount > 0 ? toNullableNonNegativeInt(latencyRow?.p95_ms) : null,
          maxMs: sampleCount > 0 ? toNullableNonNegativeInt(latencyRow?.max_ms) : null,
          slaThresholdMs: NOTIFICATION_SLA_THRESHOLD_MS,
          within60sCount,
          eligibleCount,
          within60sShare: eligibleCount === 0 ? null : within60sCount / eligibleCount,
          slaMet: eligibleCount === 0 ? null : within60sCount === eligibleCount,
        },
        daily,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
