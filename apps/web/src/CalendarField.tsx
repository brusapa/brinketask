import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidIsoPlainDateString, type Me } from '@brinketask/core';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { dateLabel } from './view-format';

export function CalendarField({
  label,
  value,
  profile,
  change,
}: {
  label: string;
  value: string;
  profile: Me;
  change: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [month, setMonth] = useState<Temporal.PlainDate>();
  const selected = isValidIsoPlainDateString(value) ? Temporal.PlainDate.from(value) : undefined;
  const format = profile.dateFormat;
  const firstWeekday = Number(profile.weekStart) || 1;
  const start = month?.subtract({ days: (month.dayOfWeek - firstWeekday + 7) % 7 });
  function edit(text: string) {
    const parts = text.split('/');
    if (parts.length === 3 && parts[2]?.length === 4) {
      const [a, b, y] = parts;
      change(format === 'MM/dd/yyyy' ? [y, a, b].join('-') : [y, b, a].join('-'));
    } else change(text);
  }
  return (
    <div>
      <div className="flex items-end gap-1">
        <label className="flex-1">
          {label}
          <Input
            ref={(node) => {
              node?.setCustomValidity(value && !selected ? t('errors.invalid_date') : '');
            }}
            required
            value={selected ? dateLabel(selected, format) : value}
            placeholder={format}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        <Button
          type="button"
          variant="outline"
          aria-label={t('prefs.calendar', { label })}
          aria-expanded={!!month}
          onClick={() =>
            setMonth(
              month
                ? undefined
                : (selected ?? Temporal.Now.plainDateISO(profile.timeZone)).with({ day: 1 }),
            )
          }
        >
          <CalendarDays />
        </Button>
      </div>
      {month && start && (
        <div className="mt-2 rounded border p-2">
          <div className="flex items-center justify-between">
            <Button
              type="button"
              variant="ghost"
              aria-label={t('prefs.previous')}
              onClick={() => setMonth(month.subtract({ months: 1 }))}
            >
              <ChevronLeft />
            </Button>
            <span aria-live="polite">
              {month.toLocaleString(profile.locale, { month: 'long', year: 'numeric' })}
            </span>
            <Button
              type="button"
              variant="ghost"
              aria-label={t('prefs.next')}
              onClick={() => setMonth(month.add({ months: 1 }))}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="grid grid-cols-7 text-center">
            {Array.from({ length: 7 }, (_, i) => (
              <span key={i}>
                {start.add({ days: i }).toLocaleString(profile.locale, { weekday: 'short' })}
              </span>
            ))}
            {Array.from({ length: month.daysInMonth }, (_, i) => {
              const day = month.add({ days: i });
              return (
                <Button
                  type="button"
                  key={i}
                  style={
                    i === 0
                      ? { gridColumnStart: ((month.dayOfWeek - firstWeekday + 7) % 7) + 1 }
                      : undefined
                  }
                  variant={selected?.equals(day) ? 'default' : 'ghost'}
                  aria-label={dateLabel(day, format)}
                  onClick={() => {
                    change(day.toString());
                    setMonth(undefined);
                  }}
                >
                  {day.day}
                </Button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
