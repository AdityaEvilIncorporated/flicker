import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'menu',
  screens: [{ path: 'view', load: () => import('./public/MenuScreen') }],
});
