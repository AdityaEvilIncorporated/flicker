import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'punch-card',
  // One guest's card: `#/d/punch-card/card/<restaurant's code>/<card's code>`.
  screens: [{ path: 'card', load: () => import('./public/CardScreen') }],
  // On every page a guest opens at their table or after ordering.
  parts: [{ slot: 'guest.card', load: () => import('./public/TablePart') }],
});
