import { appConfig } from '@flicker/config/vite';

export default appConfig({ url: import.meta.url, port: 5173, firstLoadKb: 130 });
