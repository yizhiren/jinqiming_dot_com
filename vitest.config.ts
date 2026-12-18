import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/tests/**/*.test.ts', 'web/tests/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['server/src/**/*.ts', 'web/src/modeHistory.ts'],
      exclude: ['server/src/types.ts', 'server/src/main.ts'],
      reporter: ['text', 'lcov'],
      reportsDirectory: 'coverage',
    },
  },
});
