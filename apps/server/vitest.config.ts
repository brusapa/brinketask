import { defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['@brinketask/source', ...defaultServerConditions] },
  ssr: { resolve: { conditions: ['@brinketask/source', ...defaultServerConditions] } },
  test: {
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/ensure-temporal.ts'],
    // Integration test files share BRINKETASK_TEST_DATABASE_URL and TRUNCATE between tests.
    fileParallelism: false,
  },
});
