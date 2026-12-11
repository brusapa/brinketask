if (typeof globalThis.Temporal === 'undefined') {
  await import('temporal-polyfill/global');
}
export {};
