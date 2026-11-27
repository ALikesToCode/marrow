import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Same mapping as the tsconfig path, for tests that read core values.
    alias: { '@marrow/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)) },
  },
  test: {
    environment: 'jsdom',
    // Testing Library registers its automatic cleanup only when afterEach is a global.
    globals: true,
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
