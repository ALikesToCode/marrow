import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Only this package's tests. The sample project's own node:test files are not Vitest tests.
    include: ['test/**/*.test.ts'],
    // The end-to-end tests build git repositories and run node --test in them.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
