import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { firstLoadLimit } from './budget.mjs';

/** The name people see. The real one is a setting, never in the code (D-002). */
export const siteName = () => process.env.SITE_NAME?.trim() || 'Flicker';

const escaped = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Puts the name in the browser tab, and under the icon of the installed app. */
function namePages() {
  let out;
  return {
    name: 'flicker-name-pages',
    configResolved(config) {
      out = join(config.root, config.build.outDir, 'manifest.webmanifest');
    },
    transformIndexHtml: (html) =>
      html.replace('<title>Flicker</title>', () => `<title>${escaped(siteName())}</title>`),
    writeBundle() {
      if (!existsSync(out)) return;
      const manifest = JSON.parse(readFileSync(out, 'utf8'));
      const name = siteName();
      writeFileSync(out, `${JSON.stringify({ ...manifest, name, short_name: name }, null, 2)}\n`);
    },
  };
}

/**
 * Shared Vite settings. Pass the app's `import.meta.url` so paths do not depend on
 * the folder a command runs from (L-025).
 * @param {{ url: string; port: number; firstLoadKb?: number }} app
 */
export function appConfig({ url, port, firstLoadKb }) {
  return defineConfig({
    root: fileURLToPath(new URL('.', url)),
    plugins: [
      react(),
      tailwindcss(),
      namePages(),
      ...(firstLoadKb ? [firstLoadLimit(firstLoadKb)] : []),
    ],
    server: { port, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3000' } },
    preview: { port, strictPort: true },
    // Small files stay files: the sites' security headers refuse anything written into the page.
    build: { assetsInlineLimit: 0 },
  });
}
