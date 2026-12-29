import { defineConfig } from '@playwright/test';

/** Stage 0 checks for apps/site (slow phone) and apps/order (diner). No API server needed. Part of `a11y`, which builds both first. */
export default defineConfig({
  testDir: 'e2e',
  testMatch: 'stage0.spec.ts',
  reporter: 'line',
  workers: 1,
  use: { actionTimeout: 15_000, navigationTimeout: 15_000 },
});
