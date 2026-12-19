import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  notificationReportResponseSchema,
  type NotificationReportResponse,
  type Me,
} from '@brinketask/core';
import { ApiError, request } from './api/tasks';
import { Button } from './components/ui/button';
import { dateLabel } from './view-format';

import {
  jobs,
  deliveries,
  actions,
  percentiles,
  dailyColumns,
  type reportMetrics,
} from './report-metrics';

export function NotificationReport({
  profile,
  onExpired,
}: {
  profile: Pick<Me, 'timeZone' | 'dateFormat'>;
  onExpired: () => void;
}) {
  const { t } = useTranslation();
  const [days, setDays] = useState(14);
  const [attempt, retry] = useState(0);
  const [report, setReport] = useState<NotificationReportResponse | 'error'>();
  useEffect(() => {
    const controller = new AbortController();
    const to = Temporal.Now.plainDateISO(profile.timeZone);
    const from = to.subtract({ days: days - 1 });
    void request(
      `/notifications/report?from=${from.toString()}&to=${to.toString()}`,
      notificationReportResponseSchema,
      'GET',
      undefined,
      controller.signal,
    )
      .then((result) => {
        if (!controller.signal.aborted) setReport(result);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) onExpired();
        else setReport('error');
      });
    return () => controller.abort();
  }, [attempt, days, profile.timeZone, onExpired]);
  const date = (value: string) => dateLabel(Temporal.PlainDate.from(value), profile.dateFormat);
  function metrics(
    title: string,
    values: readonly (readonly [(typeof reportMetrics)[number], string | number])[],
  ) {
    return (
      <div>
        <h4 className="font-semibold">{title}</h4>
        <dl className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {values.map(([key, value]) => (
            <div key={key} className="rounded-md bg-muted px-3 py-2">
              <dt className="text-sm">{t(`report.${key}`)}</dt>
              <dd className="font-semibold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  return (
    <div className="mt-3 grid min-w-0 grid-cols-1 gap-4">
      <label className="flex items-center gap-2">
        {t('report.range')}
        <select
          className="rounded-md border bg-background px-2 py-1"
          value={days}
          onChange={(event) => {
            setReport(undefined);
            setDays(Number(event.target.value));
          }}
        >
          {[7, 14, 30].map((count) => (
            <option key={count} value={count}>
              {t('report.days', { count })}
            </option>
          ))}
        </select>
      </label>
      {report === undefined ? (
        <p role="status">{t('session.loading')}</p>
      ) : report === 'error' ? (
        <div role="alert">
          {t('report.error')}{' '}
          <Button
            variant="secondary"
            onClick={() => {
              setReport(undefined);
              retry(attempt + 1);
            }}
          >
            {t('shell.retry')}
          </Button>
        </div>
      ) : (
        <>
          <p>
            {t('report.period', {
              from: date(report.range.from),
              to: date(report.range.to),
              zone: report.range.timeZone,
            })}
          </p>
          {[...jobs, ...deliveries].every((key) => report.counts[key] === 0) &&
          report.latency.eligibleCount === 0 &&
          report.latency.sampleCount === 0 ? (
            <p role="status">{t('report.empty')}</p>
          ) : (
            <>
              <div className="rounded-md border p-3">
                <h4 className="font-semibold">{t('report.target')}</h4>
                <p>
                  {report.latency.slaMet === null
                    ? t('report.noEligible')
                    : t(report.latency.slaMet ? 'report.pass' : 'report.fail', {
                        within: report.latency.within60sCount,
                        total: report.latency.eligibleCount,
                        share: report.latency.within60sShare,
                      })}
                </p>
              </div>
              {metrics(
                t('report.jobs'),
                jobs.map((key) => [key, report.counts[key]]),
              )}
              {metrics(
                t('report.deliveries'),
                deliveries.map((key) => [key, report.counts[key]]),
              )}
              {metrics(
                t('report.actions'),
                actions.map((key) => [key, report.counts.actionedByAction[key]]),
              )}
              {metrics(
                t('report.latency'),
                percentiles.map((key) => [
                  key,
                  report.latency[key] === null
                    ? t('report.noSample')
                    : t('report.ms', { value: report.latency[key] }),
                ]),
              )}
              <div
                className="overflow-x-auto"
                role="region"
                aria-label={t('report.daily')}
                tabIndex={0}
              >
                <table className="w-full text-right text-sm tabular-nums">
                  <caption className="mb-2 text-left font-semibold">{t('report.daily')}</caption>
                  <thead>
                    <tr>
                      <th className="text-left" scope="col">
                        {t('report.date')}
                      </th>
                      {dailyColumns.map((key) => (
                        <th className="px-2" key={key} scope="col">
                          {t(`report.${key}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.daily.map((row) => (
                      <tr key={row.date} className="border-t">
                        <th className="whitespace-nowrap py-1 text-left" scope="row">
                          {date(row.date)}
                        </th>
                        {dailyColumns.map((key) => (
                          <td className="px-2" key={key}>
                            {row[key]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
