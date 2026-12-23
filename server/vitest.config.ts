import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./test/isolated-home.ts', './test/in-process-history.ts'],
    // The empty home comes first: the history reader loads the settings module, which looks at it.
    sequence: { setupFiles: 'list' },
  },
});
