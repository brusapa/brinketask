/**
 * Guarded runtime bootstrap for environments without native `globalThis.Temporal`
 * (e.g. Node 24 LTS). On Node 26+ this module is a no-op and never loads the polyfill.
 */
if (typeof globalThis.Temporal === 'undefined') {
  await import('temporal-polyfill/global');
}
