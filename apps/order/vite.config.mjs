import { appConfig } from '@flicker/config/vite';
import { mergeConfig } from 'vite';

export default mergeConfig(appConfig({ url: import.meta.url, port: 5174, firstLoadKb: 110 }), {
  // The public site, for the link to its privacy page. The same setting the site is built with.
  define: { SITE_URL: JSON.stringify(process.env.SITE_URL?.trim().replace(/\/+$/, '') ?? '') },
});
