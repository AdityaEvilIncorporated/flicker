import { fileURLToPath } from 'node:url';
import { appConfig } from '@flicker/config/vite';
import { mergeConfig } from 'vite';

const webDocks = fileURLToPath(new URL('./web-docks.tsx', import.meta.url));

export default mergeConfig(
  appConfig({ url: new URL('../../vite.config.mjs', import.meta.url).href, port: 4183 }),
  {
    resolve: {
      alias: [{ find: /^\.{1,2}\/docks$/, replacement: webDocks }],
    },
    define: {
      BROWSER_TEST: 'true',
      SITE_NAME: '"Flicker"',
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
