import { fileURLToPath } from 'node:url';
import { appConfig } from '@flicker/config/vite';
import { defineConfig, loadEnv, mergeConfig, runnerImport } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const renderer = fileURLToPath(new URL('./src/render.tsx', import.meta.url));

/**
 * Writes every page as plain HTML, so the site needs no JavaScript in the browser.
 * @returns {import('vite').Plugin}
 */
function pages() {
  let env = {};
  return {
    name: 'flicker-site-pages',
    configResolved(config) {
      env = loadEnv(config.mode, root, 'SITE_');
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        try {
          const path = (req.url ?? '/').split('?')[0];
          if (!req.headers.accept?.includes('text/html')) return next();
          const { PAGES, readSettings, renderPage } = await server.ssrLoadModule(renderer);
          const page = PAGES.find((p) => p.path === path);
          const shown = page ?? PAGES.find((p) => p.path === '/404');
          const html = renderPage(shown, readSettings(env), '/src/main.css');
          res.statusCode = page ? 200 : 404;
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end(await server.transformIndexHtml(path, html));
        } catch (error) {
          next(error);
        }
      });
    },
    generateBundle: {
      order: 'post',
      async handler(_options, bundle) {
        const css = Object.keys(bundle).find((file) => file.endsWith('.css'));
        if (!css) this.error('The stylesheet was not built');
        const { module } = await runnerImport(renderer);
        const settings = module.readSettings(env);
        if (!env.SITE_NAME?.trim())
          this.warn(`SITE_NAME is not set, so pages say ${settings.name}`);
        for (const page of module.PAGES) {
          const source = module.renderPage(page, settings, `/${css}`);
          this.emitFile({ type: 'asset', fileName: page.file, source });
        }
        for (const [fileName, source] of Object.entries(module.siteFiles(settings))) {
          this.emitFile({ type: 'asset', fileName, source });
        }
      },
    },
  };
}

export default mergeConfig(
  appConfig({ url: import.meta.url, port: 5176 }),
  defineConfig({
    appType: 'mpa',
    plugins: [pages()],
    build: { rollupOptions: { input: fileURLToPath(new URL('./src/main.css', import.meta.url)) } },
  }),
);
