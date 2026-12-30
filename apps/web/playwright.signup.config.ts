import { defineConfig } from '@playwright/test';

const port = 4173;
const admin = 4175;

/**
 * An owner in the staff app and an admin in the admin panel, against the real server on a throwaway
 * database. Part of `a11y`.
 */
export default defineConfig({
  testDir: 'e2e/signup',
  reporter: 'line',
  workers: 1,
  use: { actionTimeout: 10_000, navigationTimeout: 10_000 },
  webServer: [
    {
      command: 'pnpm --filter @flicker/api exec tsx e2e/admin-server.ts',
      env: { FLICKER_E2E_DOCKS: '1' },
      url: 'http://127.0.0.1:3002/ready',
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    },
    {
      command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${port} --bypass-lock`,
      url: `http://localhost:${port}`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm --filter @flicker/admin build && pnpm --filter @flicker/admin preview --host 127.0.0.1 --port ${admin}`,
      url: `http://127.0.0.1:${admin}`,
      reuseExistingServer: false,
    },
  ],
});
