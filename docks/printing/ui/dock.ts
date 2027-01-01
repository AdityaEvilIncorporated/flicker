import { defineDockUi } from '@flicker/dock-sdk/ui';
import { Printer } from 'lucide-react';

const EVERYONE = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
const run = () => import('./Runner');

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'printing',
  screens: [
    {
      path: 'printers',
      title: 'Printers',
      hint: 'Set up, test, and what did not print',
      icon: Printer,
      roles: EVERYONE,
      more: EVERYONE,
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
