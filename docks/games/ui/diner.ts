import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'games',
  // Each is followed by `/<restaurant's code>/<code of the card, the guest or the invitation>`.
  screens: [
    { path: 'card', load: () => import('./public/CardScreen') },
    { path: 'guest', load: () => import('./public/GuestScreen') },
    { path: 'invite', load: () => import('./public/InviteScreen') },
  ],
});
