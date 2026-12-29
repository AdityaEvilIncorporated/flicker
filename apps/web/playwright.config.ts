import { defineConfig } from '@playwright/test';

const port = 4173;
// Its own folder, because this build has a door for tests that must never be published.
const out = 'node_modules/.browser-test';

/** Run with `pnpm --filter @flicker/web a11y`. Needs a browser, so it is not part of `pnpm check`. */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: ['docks/**', 'live/**', 'signup/**', 'stage0.spec.ts'],
  reporter: 'line',
  use: { baseURL: `http://localhost:${port}` },
  webServer: [
    {
      command: `pnpm build --outDir ${out} --emptyOutDir && pnpm preview --outDir ${out} --host 127.0.0.1 --port ${port} --bypass-lock`,
      env: { FLICKER_BROWSER_TEST: '1' },
      url: `http://localhost:${port}`,
      reuseExistingServer: false,
    },
    {
      command: 'pnpm --filter @flicker/api exec tsx e2e/offline-server.ts',
      url: 'http://127.0.0.1:3000/api/health',
      gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
      reuseExistingServer: false,
    },
  ],
});
