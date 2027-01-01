import { defineConfig } from '@playwright/test';

const port = 4173;

const ALONE = ['platform.spec.ts', 'new-version.spec.ts'];

/** Dock screens against the real server with the sample dock. Part of `a11y`. */
export default defineConfig({
  testDir: 'e2e/docks',
  reporter: 'line',
  // One server for all, but a restaurant of its own for each test.
  workers: 2,
  projects: [
    { name: 'docks', testIgnore: ALONE },
    // Stops things for every restaurant, or changes the app for every browser, so it waits for the
    // others and runs alone. To run only this: `--project=platform --no-deps`.
    { name: 'platform', testMatch: ALONE, dependencies: ['docks'], workers: 1 },
  ],
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 390, height: 844 },
    // As in a restaurant. Elsewhere the browser and the server mean another day by "today" at night.
    timezoneId: 'Asia/Kolkata',
  },
  webServer: [
    {
      command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${port} --bypass-lock`,
      env: { FLICKER_BROWSER_TEST: '1' },
      url: `http://localhost:${port}`,
      reuseExistingServer: false,
    },
    {
      // The diner app, for what a printed code opens.
      command:
        'SITE_URL=https://site.example.test pnpm --filter @flicker/order build && pnpm --filter @flicker/order preview --host 127.0.0.1 --port 4174',
      url: 'http://127.0.0.1:4174',
      reuseExistingServer: false,
    },
    {
      command: 'pnpm --filter @flicker/api exec tsx e2e/dock-server.ts',
      url: 'http://127.0.0.1:3000/api/health',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      reuseExistingServer: false,
    },
  ],
});
