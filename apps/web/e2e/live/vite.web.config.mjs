import { fileURLToPath } from 'node:url';
import { appConfig } from '@flicker/config/vite';
import { mergeConfig } from 'vite';

const webDocks = fileURLToPath(new URL('./web-docks.tsx', import.meta.url));
const srcDocks = fileURLToPath(new URL('../../src/docks.ts', import.meta.url));

export default mergeConfig(
  appConfig({ url: new URL('../../vite.config.mjs', import.meta.url).href, port: 4183 }),
  {
    resolve: {
      alias: [{ find: srcDocks, replacement: webDocks }],
    },
    define: {
      BROWSER_TEST: 'true',
      SITE_URL: '""',
    },
    server: {
      host: '127.0.0.1',
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:3010',
          changeOrigin: false,
        },
      },
    },
  },
);
