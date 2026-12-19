import { readBrowserPreference, writeBrowserPreference } from './browser-preferences';
import { TimeField } from './TimeField';
import { useState, type ReactNode } from 'react';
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
        aria-disabled={busy}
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
function usePreferenceDraft(value: string) {
  const [previous, setPrevious] = useState(value);
  const [draft, setDraft] = useState(value);
  if (previous !== value) {
    setPrevious(value);
    setDraft(value);
  }
  return [draft, setDraft] as const;
}

export function Preferences(props: Props & { error?: ReactNode }) {
  const { profile, busy, save } = props;
  const { t } = useTranslation();
  const [zone, setZone] = usePreferenceDraft(profile.timeZone);
  const [time, setTime] = usePreferenceDraft(profile.defaultAlldayReminderTime);
  const [invalidZone, setInvalidZone] = useState(false);
  function submitZone() {
    if (busy || zone === profile.timeZone) return;
    const value = normalizeRegionTimeZone(zone.trim());
    setInvalidZone(!value);
    if (!value) return;
    setZone(value);
    if (value !== profile.timeZone) save({ timeZone: value });
  }
  return (
    <fieldset
      aria-busy={busy}
      className="grid gap-4 rounded-lg border p-5 [&_label]:grid [&_label]:gap-1"
    >
      <legend className="px-1 font-semibold">{t('prefs.heading')}</legend>
      {props.error}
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
            aria-invalid={invalidZone}
            aria-describedby={invalidZone ? 'invalid-profile-zone' : undefined}
            onChange={(e) => {
              setInvalidZone(false);
              setZone(e.target.value);
            }}
          />
        </label>
        <datalist id="profile-zones">
          {zones.map((z) => (
            <option value={z} key={z} />
          ))}
        </datalist>
        {invalidZone && (
          <p id="invalid-profile-zone" role="alert">
            {t('prefs.invalidZone')}
          </p>
        )}
        <Button type="submit" aria-disabled={busy || zone === profile.timeZone}>
          {t('prefs.apply')}
        </Button>
      </form>
      <label>
        {t('prefs.week')}
        <NativeSelect
          aria-disabled={busy}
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
          aria-disabled={busy}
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
          aria-disabled={busy}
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
          if (!busy && time !== profile.defaultAlldayReminderTime)
            save({ defaultAlldayReminderTime: time });
        }}
      >
        <label>
          {t('prefs.reminder')}
          <TimeField profile={profile} value={time} change={setTime} />
        </label>
        <Button type="submit" aria-disabled={busy || time === profile.defaultAlldayReminderTime}>
          {t('prefs.saveTime')}
        </Button>
      </form>
      <ThemeSelect {...props} />
    </fieldset>
  );
}
export function ZoneNotice({ profile, busy, save }: Props) {
  const { t } = useTranslation();
  const zone = normalizeRegionTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const profileZone = normalizeRegionTimeZone(profile.timeZone) ?? profile.timeZone;
  const key = JSON.stringify(['brinketask.zone', profile.id, profileZone, zone]);
  const [dismissed, setDismissed] = useState('');
  if (!zone || zone === profileZone || dismissed === key) return null;
  if (readBrowserPreference(key)) return null;
  function focusHeading(button: HTMLElement) {
    button.closest('main')?.querySelector('h1')?.focus();
  }
  return (
    <aside
      aria-label={t('prefs.switchQuestion', { zone })}
      className="flex flex-wrap items-center justify-center gap-2 border-b bg-muted p-2"
    >
      <span>{t('prefs.switchQuestion', { zone })}</span>
      <Button
        disabled={busy}
        onClick={(e) => {
          focusHeading(e.currentTarget);
          save({ timeZone: zone });
        }}
      >
        {t('prefs.switch')}
      </Button>
      <Button
        variant="outline"
        disabled={busy}
        onClick={(e) => {
          focusHeading(e.currentTarget);
          writeBrowserPreference(key, '1');
          setDismissed(key);
        }}
      >
        {t('prefs.keep', { zone: profile.timeZone })}
      </Button>
    </aside>
  );
}
