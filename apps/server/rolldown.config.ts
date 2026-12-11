import { defineConfig } from 'rolldown';

// The server is bundled into ESM files in `dist/` (entry `dist/main.js` plus any lazy chunks such
// as the guarded Temporal polyfill) so that the production package only needs Node.js plus `dist/`,
// `drizzle/` and the web assets (no node_modules).
export default defineConfig({
  input: 'src/main.ts',
  platform: 'node',
  resolve: { conditionNames: ['@brinketask/source', 'node', 'import', 'default'] },
  output: {
    dir: 'dist',
    entryFileNames: 'main.js',
    format: 'esm',
    sourcemap: true,
    // CommonJS dependencies may call require() for Node.js built-ins.
    banner:
      "import { createRequire as __brinketaskCreateRequire } from 'node:module';\nconst require = __brinketaskCreateRequire(import.meta.url);",
  },
});
