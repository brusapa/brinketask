import type { Me } from '@brinketask/core';
import { instantLabel } from './view-format';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  computeReminderFireAt,
  type SnoozePreset,
  type TaskDto,
  type OccurrenceForReminder,
} from '@brinketask/core';
export type SnoozedFirings = Record<string, { original: number; fireAt: Temporal.Instant }>;
export function Snooze({
  task,
  profile,
  busy,
  snooze,
  snoozedFirings,
}: {
  task: TaskDto;
  profile: Me;
  busy: boolean;

  snooze: (id: string, preset: SnoozePreset, original: number) => void;
  snoozedFirings: SnoozedFirings;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Temporal.Now.instant().epochMilliseconds);
  const date = task.dueDate && Temporal.PlainDate.from(task.dueDate);
  const occurrence: OccurrenceForReminder =
    date && task.dateKind === 'datetime' && task.dueTime
      ? {
          dateKind: 'datetime',
          dueDate: date,
          dueTime: Temporal.PlainTime.from(task.dueTime),
          timeZone: task.timeZone,
        }
      : date && task.dateKind === 'allday'
        ? { dateKind: 'allday', dueDate: date }
        : { dateKind: 'none' };
  const jobs =
    occurrence.dateKind === 'none'
      ? []
      : task.reminders.map((r) => {
          const original = computeReminderFireAt(
            occurrence,
            r.kind === 'offset'
              ? { kind: 'offset', offsetMinutes: r.offsetMinutes ?? 0 }
              : {
                  kind: 'allday',
                  daysBefore: r.daysBefore ?? 0,
                  atTime: r.atTime ? Temporal.PlainTime.from(r.atTime) : null,
                },
            {
              userTimeZone: profile.timeZone,
              defaultAllDayReminderTime: Temporal.PlainTime.from(profile.defaultAlldayReminderTime),
            },
          ).epochMilliseconds;
          const saved = snoozedFirings[r.id];
          const at =
            saved?.original === original
              ? saved.fireAt
              : Temporal.Instant.fromEpochMilliseconds(original);
          return { id: r.id, original, at };
        });
  const next = Math.min(...jobs.map((j) => j.at.epochMilliseconds).filter((at) => at > now));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(
      () => setNow(Temporal.Now.instant().epochMilliseconds),
      Math.min(2147483647, Math.max(1, next - Temporal.Now.instant().epochMilliseconds)),
    );
    return () => clearTimeout(timer);
  }, [next, now]);
  return jobs
    .filter((j) => j.at.epochMilliseconds <= now)
    .map((job) => (
      <fieldset key={job.id}>
        <legend>
          {t('schedule.fired', {
            when: instantLabel(job.at.toString(), profile, t),
          })}
        </legend>
        <div className="flex flex-wrap gap-1">
          {(['10m', '1h', 'tomorrow'] as const).map((p) => (
            <Button
              key={p}
              variant="outline"
              aria-disabled={busy}
              onClick={() => {
                if (!busy) snooze(job.id, p, job.original);
              }}
            >
              {t(`actions.${p}`)}
            </Button>
          ))}
        </div>
      </fieldset>
    ));
}
