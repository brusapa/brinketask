/**
 * Texts of the few server-rendered pages (login errors). Kept in one catalog, keyed like the web
 * app's, so they can be translated together with it when more locales arrive.
 */
export const authMessages = {
  en: {
    'auth.title': 'BrinkeTask',
    'auth.retry': 'Try again',
    'auth.home': 'Back to BrinkeTask',
    'auth.error.notConfigured.title': 'Sign-in is not available',
    'auth.error.notConfigured.body':
      'This BrinkeTask server has no identity provider configured. Ask its administrator.',
    'auth.error.idpUnavailable.title': 'Sign-in is temporarily unavailable',
    'auth.error.idpUnavailable.body':
      'The identity provider could not be reached. Please try again in a moment.',
    'auth.error.expired.title': 'Sign-in expired',
    'auth.error.expired.body':
      'This sign-in attempt has expired, was already used or was started in another browser. Please start again.',
    'auth.error.denied.title': 'Sign-in was not completed',
    'auth.error.denied.body':
      'The identity provider did not complete the sign-in (error code: {code}).',
    'auth.error.failed.title': 'Sign-in failed',
    'auth.error.failed.body':
      'The answer from the identity provider could not be verified. Please try again.',
    'auth.error.forbidden.title': 'Access denied',
    'auth.error.forbidden.body':
      'Your account is not allowed to use this BrinkeTask server. Ask its administrator to add you to the right group.',
  },
} as const;

export type AuthMessageKey = keyof (typeof authMessages)['en'];

export function authMessage(key: AuthMessageKey, values: Record<string, string> = {}): string {
  return authMessages.en[key].replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match);
}
