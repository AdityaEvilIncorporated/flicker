import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { appConfig, siteName } from '@flicker/config/vite';
import { build, mergeConfig } from 'vite';

const source = fileURLToPath(new URL('src/service-worker.ts', import.meta.url));

/** Builds /service-worker.js after the app, with the list of files that the app needs. */
function serviceWorker() {
  return {
    name: 'flicker-service-worker',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      const hash = createHash('sha256');
      for (const name of Object.keys(bundle).sort()) {
        const file = bundle[name];
        hash.update(name).update(file.type === 'chunk' ? file.code : file.source);
      }
      const saved = Object.keys(bundle).filter((name) => name !== 'pay.html');
      const files = saved.map((name) => (name === 'index.html' ? '/' : `/${name}`));
      const worker = await build({
        configFile: false,
        logLevel: 'warn',
        define: {
          APP_FILES: JSON.stringify(files),
          APP_VERSION: JSON.stringify(hash.digest('hex').slice(0, 16)),
        },
        build: {
          write: false,
          lib: { entry: source, formats: ['iife'], name: 'worker', fileName: () => 'worker.js' },
        },
      });
      const { output } = Array.isArray(worker) ? worker[0] : worker;
      this.emitFile({ type: 'asset', fileName: 'service-worker.js', source: output[0].code });
    },
  };
}

export default mergeConfig(appConfig({ url: import.meta.url, port: 5173, firstLoadKb: 130 }), {
  plugins: [serviceWorker()],
  build: {
    rollupOptions: {
      input: ['index.html', 'pay.html'].map((f) => fileURLToPath(new URL(f, import.meta.url))),
    },
  },
  define: {
    BROWSER_TEST: JSON.stringify(process.env.FLICKER_BROWSER_TEST === '1'),
    SITE_NAME: JSON.stringify(siteName()),
    // The public site, for the links to its terms. The same setting the site itself is built with.
    SITE_URL: JSON.stringify(process.env.SITE_URL?.trim().replace(/\/+$/, '') ?? ''),
  },
});
