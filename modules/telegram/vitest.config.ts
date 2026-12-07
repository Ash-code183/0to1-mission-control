import { defineConfig } from 'vitest/config';
export default defineConfig({
  plugins: [{
    // vite-node's builtin list predates node:sqlite, so load it through createRequire instead.
    name: 'node-sqlite-shim',
    enforce: 'pre',
    resolveId(id) { if (id === 'node:sqlite') return '\0node-sqlite-shim'; return null; },
    load(id) {
      if (id === '\0node-sqlite-shim') return "import { createRequire } from 'node:module'; export const DatabaseSync = createRequire(import.meta.url)('node:sqlite').DatabaseSync;";
      return null;
    },
  }],
  test: { include: ['test/**/*.test.ts'], exclude: process.env.MC_TELEGRAM_CONTRACT ? [] : ['test/contract/**'] },
});
