import { defineConfig } from '@playwright/test';

const port = 4175;
const site = 4176;

/**
 * Run with `pnpm --filter @flicker/admin a11y`. Needs a browser, so it is not part of `pnpm check`.
 * The pages talk to the real server on a throwaway database.
 */
export default defineConfig({
  testDir: 'e2e',
  reporter: 'line',
  // One database and one team for all of them.
  workers: 1,
  use: { baseURL: `http://localhost:${port}`, actionTimeout: 10_000, navigationTimeout: 10_000 },
  webServer: [
    {
      command: 'pnpm --filter @flicker/api exec tsx e2e/admin-server.ts',
      url: 'http://127.0.0.1:3002/ready',
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    },
    {
      command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${port}`,
      url: `http://127.0.0.1:${port}`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @flicker/site build && pnpm --filter @flicker/site preview --host 127.0.0.1 --port ${site}`,
      url: `http://127.0.0.1:${site}`,
      reuseExistingServer: false,
    },
  ],
});
