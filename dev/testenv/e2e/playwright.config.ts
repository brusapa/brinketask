import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// End-to-end login tests against the test environment (dev/testenv). Run them with
// dev/testenv/e2e.sh, which starts and seeds the environment first. Not run in CI.
export default defineConfig({
  testDir: import.meta.dirname,
  outputDir: resolve(import.meta.dirname, '../.e2e-results'),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list']],
  timeout: 90_000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:8080',
    headless: true,
    // Disable retained browser artifacts by default so live-pod OIDC one-time login URLs and
    // imported `__Host-brinketask-session` cookies are never written to traces, screenshots, or
    // videos on failure. Isolated throwaway-server specs may opt in locally.
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
