import { fileURLToPath } from 'node:url';
import { appConfig } from '@flicker/config/vite';
import { mergeConfig } from 'vite';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));

export default mergeConfig(appConfig({ url: import.meta.url, port: 4184 }), {
  define: { SITE_URL: '""' },
  server: {
    host: '127.0.0.1',
    fs: { allow: [repoRoot] },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3010',
        changeOrigin: false,
      },
    },
  },
});
