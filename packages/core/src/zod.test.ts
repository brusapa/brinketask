import { z as baseZod } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('zod CSP jitless configuration', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).self;
    baseZod.config({ jitless: false });
    vi.resetModules();
  });

  it('enables jitless mode when a browser or worker global (self) is present', async () => {
    baseZod.config({ jitless: false });
    vi.resetModules();
    (globalThis as Record<string, unknown>).self = globalThis;
    const { z } = await import('./zod.js');
    expect(z.config().jitless).toBe(true);
  });

  it('leaves jitless disabled by default in plain Node.js without window or self', async () => {
    baseZod.config({ jitless: false });
    vi.resetModules();
    expect('window' in globalThis).toBe(false);
    expect('self' in globalThis).toBe(false);
    const { z } = await import('./zod.js');
    expect(z.config().jitless).toBe(false);
  });
});
