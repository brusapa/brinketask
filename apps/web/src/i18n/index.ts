import i18next from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
import en from './locales/en.json';

export const defaultNamespace = 'translation';
export const resources = { en: { [defaultNamespace]: en } } as const;
export const supportedLanguages = Object.keys(resources);

/** Initialises i18next with ICU MessageFormat catalogs. English is the only catalog for now. */
export async function initI18n(language = 'en') {
  const instance = i18next.createInstance();
  await instance
    .use(ICU)
    .use(initReactI18next)
    .init({
      resources,
      lng: language,
      fallbackLng: 'en',
      supportedLngs: supportedLanguages,
      defaultNS: defaultNamespace,
      interpolation: { escapeValue: false },
      returnNull: false,
    });
  document.documentElement.lang = instance.language;
  return instance;
}
