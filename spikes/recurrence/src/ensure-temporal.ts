/**
 * Guarded runtime bootstrap for environments without native `globalThis.Temporal`
 * (e.g. Node 24 LTS). Not imported by the core engine (`src/index.ts`), which
 * consumes `globalThis.Temporal` directly with zero static polyfill imports.
 */
export const temporalSource: 'native' | 'polyfill' =
  typeof globalThis.Temporal === 'undefined' ? 'polyfill' : 'native';

if (temporalSource === 'polyfill') {
  await import('temporal-polyfill/global');
}
