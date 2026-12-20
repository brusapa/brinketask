import { z } from 'zod';

// Disable Zod's Function()-based JIT compiler in browser and worker runtimes so strict
// Content-Security-Policy (`script-src 'self'`, without `'unsafe-eval'`) never fires
// `securitypolicyviolation` events when Zod probes `allowsEval` on schema construction.
if ('window' in globalThis || 'self' in globalThis) {
  z.config({ jitless: true });
}

export { z };
