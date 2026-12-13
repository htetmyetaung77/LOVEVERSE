import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Workspace packages ship CommonJS for the API; bundle their TS source
// directly in the Mini App for proper ESM named exports + tree-shaking.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@loveverse/i18n': fileURLToPath(
        new URL('../../packages/i18n/src/index.ts', import.meta.url),
      ),
      '@loveverse/shared': fileURLToPath(
        new URL('../../packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: { environment: 'node', include: ['test/**/*.spec.ts'] },
});
