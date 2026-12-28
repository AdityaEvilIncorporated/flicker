import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { firstLoadLimit } from './budget.mjs';

/**
 * Shared Vite settings. Pass the app's `import.meta.url` so paths do not depend on
 * the folder a command runs from (L-025).
 * @param {{ url: string; port: number; firstLoadKb?: number }} app
 */
export function appConfig({ url, port, firstLoadKb }) {
  return defineConfig({
    root: fileURLToPath(new URL('.', url)),
    plugins: [react(), tailwindcss(), ...(firstLoadKb ? [firstLoadLimit(firstLoadKb)] : [])],
    server: { port, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3000' } },
    preview: { port, strictPort: true },
    // Small files stay files: the sites' security headers refuse anything written into the page.
    build: { assetsInlineLimit: 0 },
  });
}
