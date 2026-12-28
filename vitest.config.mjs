import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)'],
    // Browser tests live in e2e/ folders and run with Playwright.
    exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**'],
  },
});
