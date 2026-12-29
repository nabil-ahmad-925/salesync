import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { setupFiles: ['tests/setup.ts'], fileParallelism: false, pool: 'vmForks', testTimeout: 30_000, hookTimeout: 60_000, include: ['tests/*.test.ts'] },
});
