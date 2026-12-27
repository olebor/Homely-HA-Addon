import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    // Modules keep state, and read their configuration when they are loaded, so
    // every test file gets its own process
    pool: 'forks',
    isolate: true,
    testTimeout: 10_000,
  },
});
