import { defineConfig } from '@playwright/test';

/** Two staff devices and three diner phones against the real server and Postgres (T-060). */
export default defineConfig({
  testDir: 'e2e/live',
  reporter: 'line',
  timeout: 60_000,
  use: { baseURL: 'http://localhost:4183', viewport: { width: 390, height: 844 } },
  webServer: [
    {
      command: 'pnpm --filter @flicker/api exec tsx e2e/live-server.ts',
      url: 'http://127.0.0.1:3010/api/health',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      reuseExistingServer: false,
    },
    {
      command: 'pnpm exec vite --config e2e/live/vite.web.config.mjs',
      url: 'http://127.0.0.1:4183',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      reuseExistingServer: false,
    },
    {
      command: 'pnpm exec vite --config e2e/live/vite.order.config.mjs',
      url: 'http://127.0.0.1:4184/order-index.html',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      reuseExistingServer: false,
    },
  ],
});
