import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'follow-ups',
  // One guest's page: `#/d/follow-ups/you/<restaurant's code>/<guest's code>`.
  screens: [{ path: 'you', load: () => import('./public/YouScreen') }],
});
