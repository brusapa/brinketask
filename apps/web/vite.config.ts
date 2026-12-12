import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions } from 'vite';
import { defineConfig } from 'vitest/config';

// The API server (apps/server) listens on 8080 by default; Vite proxies API calls to it in dev.
const apiTarget = process.env.BRINKETASK_DEV_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    conditions: ['@brinketask/source', ...defaultClientConditions],
  },
  server: {
    headers: { 'Service-Worker-Allowed': '/' },
    port: 5173,
    proxy: {
      '/api': apiTarget,
      '/livez': apiTarget,
      '/healthz': apiTarget,
      '/auth': apiTarget,
    },
  },
  worker: { rollupOptions: { output: { entryFileNames: 'sw.js' } } },
  build: { sourcemap: true },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
  },
});
