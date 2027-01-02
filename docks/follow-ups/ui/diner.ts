import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'follow-ups',
  // One guest's page: `#/d/follow-ups/you/<restaurant's code>/<guest's code>`.
  screens: [{ path: 'you', load: () => import('./public/YouScreen') }],
  // On every page with a restaurant's code that a guest keeps open.
  parts: [{ slot: 'guest.messages', load: () => import('./public/ChatPart') }],
});
