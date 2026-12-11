import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['@brinketask/source', ...defaultServerConditions] },
  ssr: { resolve: { conditions: ['@brinketask/source', ...defaultServerConditions] } },
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/ensure-temporal.ts'],
  },
});
