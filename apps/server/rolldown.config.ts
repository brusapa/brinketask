import { defineConfig } from 'rolldown';

// The server is bundled into a single ESM file so that the production package only needs
// Node.js plus `dist/`, `drizzle/` and the web assets (no node_modules).
export default defineConfig({
  input: 'src/main.ts',
  platform: 'node',
  resolve: { conditionNames: ['@brinketask/source', 'node', 'import', 'default'] },
  output: {
    file: 'dist/main.js',
    format: 'esm',
    sourcemap: true,
    // CommonJS dependencies may call require() for Node.js built-ins.
    banner:
      "import { createRequire as __brinketaskCreateRequire } from 'node:module';\nconst require = __brinketaskCreateRequire(import.meta.url);",
  },
});
