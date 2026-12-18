import { useState } from 'react';
import { type Me } from '@brinketask/core';
import { useTranslation } from 'react-i18next';
import { Input } from './components/ui/input';
import { timeLabel } from './view-format';

export function TimeField({
  profile,
  value,
  change,
}: {
  profile: Me;
  value: string;
  change: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string>();
  const canonical = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  function edit(text: string) {
    setEditing(text);
    if (!profile.timeFormat24h) {
      const parts = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(am|pm)$/i.exec(text);
      if (parts) {
        const hour = (Number(parts[1]) % 12) + (parts[3]!.toLowerCase() === 'pm' ? 12 : 0);
        change(String(hour).padStart(2, '0') + ':' + parts[2]);
        return;
      }
    }
    change(text);
  }
  return (
    <Input
      required
      placeholder={t(profile.timeFormat24h ? 'prefs.time24Hint' : 'prefs.time12Hint')}
      ref={(node) => {
        node?.setCustomValidity(value && !canonical.test(value) ? t('prefs.invalidTime') : '');
      }}
      onBlur={() => setEditing(undefined)}
      value={
        editing ??
        (canonical.test(value) ? timeLabel(Temporal.PlainTime.from(value), profile) : value)
      }
      onChange={(e) => edit(e.target.value)}
    />
  );
}
