import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'meal-plans',
  // One guest's page: `#/d/meal-plans/mine/<restaurant's code>/<guest's code>`.
  screens: [{ path: 'mine', load: () => import('./public/MineScreen') }],
});
