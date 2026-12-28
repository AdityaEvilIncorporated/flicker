import { defineConfig } from '@playwright/test';

const port = 4173;

/** Run with `pnpm --filter @flicker/web a11y`. Needs a browser, so it is not part of `pnpm check`. */
export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'docks/**',
  reporter: 'line',
  use: { baseURL: `http://127.0.0.1:${port}` },
  webServer: {
    command: `pnpm build && pnpm preview --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
  },
});
