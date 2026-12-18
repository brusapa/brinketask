import { TimeField } from './TimeField';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DATE_FORMATS,
  normalizeRegionTimeZone,
  USER_THEMES,
  type Me,
  type MeInput,
  type UserTheme,
} from '@brinketask/core';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { NativeSelect } from './components/ui/native-select';
import { zones } from './zones';

type Props = {
  profile: Me;
  busy: boolean;
  save: (patch: { [K in Exclude<keyof MeInput, 'version'>]?: NonNullable<MeInput[K]> }) => void;
};
export function ThemeSelect({ profile, busy, save }: Props) {
  const { t } = useTranslation();
  return (
    <label>
      {t('shell.theme')}
      <NativeSelect
        disabled={busy}
        value={profile.theme}
        onChange={(e) => save({ theme: e.target.value as UserTheme })}
      >
        {USER_THEMES.map((v) => (
          <option key={v} value={v}>
            {t(`shell.${v}`)}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}
export function Preferences(props: Props) {
  const { profile, busy, save } = props;
  const { t } = useTranslation();
  const [zone, setZone] = useState(profile.timeZone);
  const [time, setTime] = useState(profile.defaultAlldayReminderTime);
  function submitZone() {
    const value = zone.trim();
    if (value && value !== profile.timeZone) save({ timeZone: value });
    else setZone(profile.timeZone);
  }
  return (
    <fieldset
      disabled={busy}
      className="grid gap-4 rounded-lg border p-5 [&_label]:grid [&_label]:gap-1"
    >
      <legend className="px-1 font-semibold">{t('prefs.heading')}</legend>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitZone();
        }}
      >
        <label>
          {t('prefs.zone')}
          <Input
            list="profile-zones"
            required
            value={zone}
            onChange={(e) => setZone(e.target.value)}
          />
        </label>
        <datalist id="profile-zones">
          {zones.map((z) => (
            <option value={z} key={z} />
          ))}
        </datalist>
        {zone !== profile.timeZone && <Button type="submit">{t('prefs.apply')}</Button>}
      </form>
      <label>
        {t('prefs.week')}
        <NativeSelect
          value={profile.weekStart}
          onChange={(e) => save({ weekStart: Number(e.target.value) })}
        >
          {Array.from({ length: 7 }, (_, i) => (
            <option key={i} value={i + 1}>
              {Temporal.PlainDate.from('2024-01-01')
                .add({ days: i })
                .toLocaleString(profile.locale, { weekday: 'long' })}
            </option>
          ))}
        </NativeSelect>
      </label>
      <label>
        {t('prefs.date')}
        <NativeSelect
          value={profile.dateFormat}
          onChange={(e) => save({ dateFormat: e.target.value as (typeof DATE_FORMATS)[number] })}
        >
          {DATE_FORMATS.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </NativeSelect>
      </label>
      <label>
        {t('prefs.clock')}
        <NativeSelect
          value={String(profile.timeFormat24h)}
          onChange={(e) => save({ timeFormat24h: e.target.value === 'true' })}
        >
          <option value="true">{t('prefs.fullDay')}</option>
          <option value="false">{t('prefs.halfDay')}</option>
        </NativeSelect>
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save({ defaultAlldayReminderTime: time });
        }}
      >
        <label>
          {t('prefs.reminder')}
          <TimeField profile={profile} value={time} change={setTime} />
        </label>
        {time !== profile.defaultAlldayReminderTime && (
          <Button type="submit">{t('prefs.saveTime')}</Button>
        )}
      </form>
      <ThemeSelect {...props} />
    </fieldset>
  );
}
export function ZoneNotice({ profile, busy, save }: Props) {
  const { t } = useTranslation();
  const zone = normalizeRegionTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const key = JSON.stringify(['brinketask.zone', profile.id, profile.timeZone, zone]);
  const [dismissed, setDismissed] = useState('');
  if (
    !zone ||
    zone === normalizeRegionTimeZone(profile.timeZone) ||
    dismissed === key ||
    localStorage.getItem(key)
  )
    return null;
  return (
    <aside
      aria-label={t('prefs.switchQuestion', { zone })}
      className="flex flex-wrap items-center justify-center gap-2 border-b bg-muted p-2"
    >
      <span>{t('prefs.switchQuestion', { zone })}</span>
      <Button disabled={busy} onClick={() => save({ timeZone: zone })}>
        {t('prefs.switch')}
      </Button>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          localStorage.setItem(key, '1');
          setDismissed(key);
        }}
      >
        {t('prefs.keep', { zone: profile.timeZone })}
      </Button>
    </aside>
  );
}
