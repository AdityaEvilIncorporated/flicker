import { defineDockUi } from '@flicker/dock-sdk/ui';

const EVERYONE = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
const run = () => import('./Runner');

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'printing',
  screens: [
    {
      path: 'printers',
      title: 'Printers',
      group: 'setup',
      roles: EVERYONE,
      load: () => import('./PrintersScreen'),
    },
  ],
  atPin: () => import('./AtPin'),
  parts: [
    { slot: 'app.always', roles: EVERYONE, load: run },
    { slot: 'app.kitchen-screen', roles: EVERYONE, load: run },
    { slot: 'home.needs', roles: EVERYONE, load: () => import('./Needs') },
  ],
});
