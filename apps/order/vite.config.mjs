import { appConfig } from '@flicker/config/vite';

export default appConfig({ url: import.meta.url, port: 5174, firstLoadKb: 110 });
