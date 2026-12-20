import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidIsoPlainDateString, type Me } from '@brinketask/core';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { dateLabel } from './view-format';

export function CalendarField({
  initiallyOpen = false,
  name,
  label,
  value,
  profile,
  change,
}: {
  initiallyOpen?: boolean;
  name?: string;
  label: string;
  value: string;
  profile: Me;
  change: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [activeDate, setActiveDate] = useState<Temporal.PlainDate | undefined>(() =>
    initiallyOpen
      ? Temporal.PlainDate.from(value || Temporal.Now.plainDateISO(profile.timeZone))
      : undefined,
  );
  const month = activeDate?.with({ day: 1 });
  const [editing, setEditing] = useState<{ text: string; iso: string }>();
  const toggle = useRef<HTMLButtonElement>(null);
  const selected = isValidIsoPlainDateString(value) ? Temporal.PlainDate.from(value) : undefined;
  const format = profile.dateFormat;
  const weekStart = Number(profile.weekStart);
  const firstWeekday =
    Number.isInteger(weekStart) && weekStart >= 1 && weekStart <= 7 ? weekStart : 1;
  const start = month?.subtract({ days: (month.dayOfWeek - firstWeekday + 7) % 7 });
  function edit(text: string) {
    const parts = format !== 'yyyy-MM-dd' && /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    let iso = text;
    if (parts) {
      const first = parts[1]!.padStart(2, '0');
      const second = parts[2]!.padStart(2, '0');
      const [month, day] = format === 'MM/dd/yyyy' ? [first, second] : [second, first];
      iso = [parts[3], month, day].join('-');
    }
    if (!isValidIsoPlainDateString(iso)) iso = '';
    setEditing({ text, iso });
    change(iso);
  }
  function close() {
    setActiveDate(undefined);
    toggle.current?.focus();
  }
  return (
    <div
      data-calendar-open={month ? true : undefined}
      onKeyDown={(e) => {
        if (month && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      <div className="flex items-end gap-1">
        <label className="min-w-0 flex-1">
          {label}
          <Input
            name={name}
            ref={(node) => {
              node?.setCustomValidity(node.value && !selected ? t('errors.invalid_date') : '');
            }}
            required
            value={
              editing?.iso === value ? editing.text : selected ? dateLabel(selected, format) : value
            }
            onBlur={() => {
              if (selected) setEditing(undefined);
            }}
            placeholder={format}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        <Button
          type="button"
          ref={toggle}
          variant="outline"
          aria-label={t('prefs.calendar', { label })}
          aria-expanded={!!month}
          onClick={() =>
            setActiveDate(
              activeDate ? undefined : (selected ?? Temporal.Now.plainDateISO(profile.timeZone)),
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
              onClick={() => setActiveDate(month.subtract({ months: 1 }))}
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
              onClick={() => setActiveDate(month.add({ months: 1 }))}
            >
              <ChevronRight />
            </Button>
          </div>
          <div className="grid grid-cols-7 text-center text-xs">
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
                  className="h-8 min-w-6 px-0"
                  autoFocus={activeDate?.equals(day)}
                  style={
                    i === 0
                      ? { gridColumnStart: ((month.dayOfWeek - firstWeekday + 7) % 7) + 1 }
                      : undefined
                  }
                  variant={selected?.equals(day) ? 'default' : 'ghost'}
                  aria-label={dateLabel(day, format)}
                  onClick={() => {
                    setEditing(undefined);
                    change(day.toString());
                    close();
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
