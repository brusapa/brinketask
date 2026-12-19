import { TimeField } from './TimeField';
import { CalendarField } from './CalendarField';
import { dateLabel } from './view-format';
import { zones } from './zones';
import { supported } from './push';
import { ReminderPrompt } from './ReminderPrompt';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import {
  WEEKDAY_TO_ISO,
  MAX_REMINDERS_PER_TASK,
  MAX_RRULE_COUNT,
  MAX_RRULE_UNTIL_YEAR,
  isValidIsoPlainDateString,
  MAX_RRULE_INTERVAL_BY_FREQ,
  MAX_REMINDER_OFFSET_MINUTES,
  MAX_REMINDER_DAYS_BEFORE,
  type Me,
  type WeekdayCode,
  type ParsedRRule,
  type TaskDto,
  type TaskDateKind,
  type RepeatFrom,
} from '@brinketask/core';
import { presets, units, type Unit, type useSchedule } from './useSchedule';
import { newTaskId } from './api/tasks';

const weekdays = Object.keys(WEEKDAY_TO_ISO) as WeekdayCode[];
export function Schedule({
  editor,
  task,
  onExpired,
  profile,
}: {
  editor: ReturnType<typeof useSchedule>;
  task: TaskDto;
  onExpired: () => void;
  profile: Me;
}) {
  const { t } = useTranslation();
  const { draft: d, update, result } = editor;
  const { locale } = profile;
  const list = new Intl.ListFormat(locale);
  const weekdayLabel = (day: WeekdayCode, width: 'short' | 'long' = 'short') =>
    Temporal.PlainDate.from('2024-01-01')
      .add({ days: WEEKDAY_TO_ISO[day] - 1 })
      .toLocaleString(locale, { weekday: width });
  function summary(rule: ParsedRRule, anchor: Temporal.PlainDate) {
    const dueBased = result.from === 'due';
    const ordinal = (n: number) =>
      t('summary.ordinal', {
        position: Math.abs(n),
        direction: n === -1 ? 'last' : n < 0 ? 'backward' : 'forward',
      });
    const days =
      rule.byDay?.map(({ weekday, nth }) => {
        const day = weekdayLabel(weekday, 'long');
        return nth ? t('summary.ordinalWeekday', { position: ordinal(nth), weekday: day }) : day;
      }) ?? rule.byMonthDay?.map((n) => t('summary.monthDay', { position: ordinal(n) }));
    const implicit = !days && dueBased;
    return t(`summary.${rule.freq}`, {
      interval: rule.interval,
      days: days
        ? list.format(days)
        : implicit
          ? anchor.toLocaleString(locale, { weekday: 'long' })
          : '',
      monthDay: t('summary.monthDay', { position: ordinal(anchor.day) }),
      annualDate: anchor.toLocaleString(locale, { month: 'long', day: 'numeric' }),
      months: list.format(
        (rule.byMonth ?? []).map((month) =>
          anchor.with({ month, day: 1 }).toLocaleString(locale, { month: 'long' }),
        ),
      ),
      shape: days ? 'selected' : implicit ? 'anchor' : 'plain',
      monthScope: rule.byMonth ? 'selected' : rule.byMonthDay ? 'all' : 'anchor',
      end: rule.count ? 'count' : rule.until ? 'until' : 'never',
      total: rule.count ?? 0,
      until: rule.until ? dateLabel(rule.until, profile.dateFormat) : '',
    });
  }
  function select<K extends 'zone' | 'preset' | 'frequency' | 'nth' | 'weekday' | 'end'>(
    key: K,
    options: readonly string[],
    label: (s: string) => string,
  ) {
    return (
      <label>
        {t(`schedule.${key as 'preset'}`)}
        <NativeSelect
          value={d[key]}
          onChange={(e) =>
            update({ [key]: e.target.value, ...(key === 'frequency' ? { days: [] } : {}) })
          }
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {label(o)}
            </option>
          ))}
        </NativeSelect>
      </label>
    );
  }
  const option = (s: string) => t(`schedule.${s as 'none'}`);
  function validationMessage() {
    if (!result.error) return null;
    if (result.error === 'recurrence_exhausted') return t('errors.recurrence_exhausted');
    for (const [field, max] of [
      ['interval', d.preset === 'custom' && MAX_RRULE_INTERVAL_BY_FREQ[d.frequency]],
      ['day', d.preset === 'monthly_on_day' && 31],
      ['count', d.end === 'count' && MAX_RRULE_COUNT],
    ] as const) {
      const value = Number(d[field]);
      if (max && (!Number.isInteger(value) || value < 1 || value > max))
        return t('schedule.numberRange', { field: t(`schedule.${field}`), max });
    }
    if (!d.date) return t('errors.invalid_date');
    if (
      d.end === 'until' &&
      (!isValidIsoPlainDateString(d.until) || Number(d.until.slice(0, 4)) > MAX_RRULE_UNTIL_YEAR)
    )
      return t('schedule.endRange', {
        year: new Intl.NumberFormat(locale, { useGrouping: false }).format(MAX_RRULE_UNTIL_YEAR),
      });
    return t('errors.invalid_rrule');
  }
  function input(
    key: 'date' | 'time' | 'until' | 'interval' | 'day' | 'count',
    type: string,
    max?: number,
  ) {
    if (key === 'time')
      return (
        <label>
          {t('schedule.time')}
          <TimeField
            name={key}
            profile={profile}
            value={d.time}
            change={(time) => update({ time })}
          />
        </label>
      );
    if (key === 'date' || key === 'until')
      return (
        <CalendarField
          name={key}
          label={t(`schedule.${key}`)}
          value={d[key]}
          profile={profile}
          change={(value) => update({ [key]: value })}
        />
      );
    return (
      <label>
        {t(`schedule.${key}`)}
        <Input
          name={key}
          type={type}
          required
          min={type === 'number' ? 1 : undefined}
          max={max}
          value={d[key]}
          onChange={(e) => update({ [key]: e.target.value })}
        />
      </label>
    );
  }
  return (
    <>
      <label>
        {t('schedule.kind')}
        <NativeSelect
          value={d.kind}
          onChange={(e) => editor.changeKind(e.target.value as TaskDateKind)}
        >
          {(['none', 'allday', 'datetime'] as const).map((k) => (
            <option key={k} value={k}>
              {option(k)}
            </option>
          ))}
        </NativeSelect>
      </label>
      <div role="status">
        {task.dateKind !== d.kind && task.dateKind !== 'none' && (
          <p>{t(d.kind === 'none' ? 'schedule.removeWarning' : 'schedule.redefine')}</p>
        )}
      </div>
      {d.kind !== 'none' && (
        <>
          {input('date', 'date')}
          {d.kind === 'datetime' && (
            <>
              {input('time', 'time')}
              {select(
                'zone',
                ['', ...new Set([...zones, ...(d.zone ? [d.zone] : [])])],
                (s) => s || t('schedule.floating'),
              )}
            </>
          )}
          {!task.parentId && (
            <fieldset>
              <legend>{t('detail.recurrence')}</legend>
              {select('preset', task.rrule ? ['stored', ...presets] : presets, option)}
              <div aria-live="assertive">{validationMessage()}</div>
              {d.preset === 'custom' && (
                <>
                  {select('frequency', ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'], option)}
                  {input('interval', 'number', MAX_RRULE_INTERVAL_BY_FREQ[d.frequency])}
                </>
              )}
              {(d.preset === 'weekly' || (d.preset === 'custom' && d.frequency === 'WEEKLY')) && (
                <fieldset>
                  <legend>{t('schedule.daysOfWeek')}</legend>
                  <div className="flex flex-wrap gap-1">
                    {weekdays.map((day) => (
                      <Button
                        type="button"
                        size="sm"
                        key={day}
                        aria-pressed={d.days.includes(day)}
                        variant={d.days.includes(day) ? 'default' : 'outline'}
                        onClick={() =>
                          update({
                            days: d.days.includes(day)
                              ? d.days.filter((v) => v !== day)
                              : [...d.days, day],
                          })
                        }
                      >
                        {weekdayLabel(day)}
                      </Button>
                    ))}
                  </div>
                </fieldset>
              )}
              {d.preset === 'monthly_on_day' && input('day', 'number', 31)}
              {d.preset === 'monthly_on_weekday' && (
                <>
                  {select('nth', ['1', '2', '3', '4', '5', '-1'], (s) =>
                    t('schedule.position', { position: Number(s) }),
                  )}
                  {select('weekday', weekdays, (s) => weekdayLabel(s as WeekdayCode))}
                </>
              )}
              {d.preset !== 'none' && (
                <>
                  {select('end', ['never', 'until', 'count'], (s) =>
                    s === 'count'
                      ? t('schedule.after')
                      : s === 'until'
                        ? t('schedule.onDate')
                        : option(s),
                  )}
                  {d.end === 'count' && input('count', 'number', MAX_RRULE_COUNT)}
                  {d.end === 'until' && input('until', 'date')}
                  <label>
                    {t('schedule.from')}
                    <NativeSelect
                      value={result.from ?? 'due'}
                      onChange={(e) => update({ from: e.target.value as RepeatFrom })}
                    >
                      <option value="due">{t('schedule.due')}</option>
                      {result.completion && (
                        <option value="completion">{t('schedule.completion')}</option>
                      )}
                    </NativeSelect>
                  </label>
                  {result.parsed && (
                    <>
                      <p>{summary(result.parsed, result.anchor)}</p>
                      {result.dates.length > 0 && (
                        <p>{t('schedule.preview', { dates: list.format(result.dates) })}</p>
                      )}
                    </>
                  )}
                </>
              )}
              <div role="status">
                {task.rrule &&
                  result.rule &&
                  (result.rule !== task.rrule || result.from !== task.repeatFrom) && (
                    <p>{t('schedule.restart')}</p>
                  )}
              </div>
            </fieldset>
          )}
          <fieldset>
            <legend>{t('detail.reminders')}</legend>
            {d.reminders.map((r, index) => {
              const change = (fields: Partial<typeof r>) =>
                update({
                  reminders: d.reminders.map((item) =>
                    item.id === r.id ? { ...item, ...fields } : item,
                  ),
                  remindersEdited: true,
                });
              return (
                <fieldset key={r.id}>
                  <legend>{t('schedule.reminder', { index: index + 1 })}</legend>
                  <label>
                    {t(d.kind === 'datetime' ? 'schedule.offset' : 'schedule.daysBefore')}
                    <Input
                      required
                      type="number"
                      min={0}
                      max={
                        d.kind === 'datetime'
                          ? MAX_REMINDER_OFFSET_MINUTES / units[r.unit]
                          : MAX_REMINDER_DAYS_BEFORE
                      }
                      value={r.amount}
                      onChange={(e) => change({ amount: e.target.value })}
                    />
                  </label>
                  {d.kind === 'datetime' ? (
                    <label>
                      {t('schedule.unit')}
                      <NativeSelect
                        value={r.unit}
                        onChange={(e) => change({ unit: e.target.value as Unit })}
                      >
                        {Object.keys(units).map((u) => (
                          <option value={u} key={u}>
                            {option(u)}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  ) : (
                    <label>
                      {t('schedule.atTime')}
                      <TimeField
                        name={'reminder-time-' + r.id}
                        profile={profile}
                        value={r.time}
                        change={(time) => change({ time })}
                      />
                    </label>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      update({
                        reminders: d.reminders.filter((item) => item.id !== r.id),
                        remindersEdited: true,
                      })
                    }
                  >
                    {t('schedule.remove')}
                  </Button>
                </fieldset>
              );
            })}
            {d.reminders.some((r) => !task.reminders.some((saved) => saved.id === r.id)) &&
              supported() && <ReminderPrompt onExpired={onExpired} user={profile.id} />}
            <Button
              type="button"
              variant="outline"
              disabled={d.reminders.length >= MAX_REMINDERS_PER_TASK}
              onClick={() =>
                update({
                  reminders: [
                    ...d.reminders,
                    {
                      id: newTaskId(),
                      amount: '0',
                      unit: 'minutes',
                      time: profile.defaultAlldayReminderTime,
                    },
                  ],
                  remindersEdited: true,
                })
              }
            >
              {t('schedule.add')}
            </Button>
          </fieldset>
        </>
      )}
    </>
  );
}
