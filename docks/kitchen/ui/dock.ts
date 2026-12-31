import { defineDockUi } from '@flicker/dock-sdk/ui';
import { ChefHat, Megaphone, Settings2 } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'kitchen',
  screens: [
    {
      path: 'board',
      title: 'Kitchen',
      hint: 'What to cook, oldest first',
      icon: ChefHat,
      roles: ['owner', 'manager', 'kitchen', 'waiter', 'cashier'],
      nav: true,
      landsFor: ['kitchen'],
      more: ['cashier', 'waiter'],
      shape: 'tickets',
      load: () => import('./staff/BoardScreen'),
    },
    {
      path: 'tell',
      title: 'Tell the kitchen',
      hint: 'Orders to say aloud',
      icon: Megaphone,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      more: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./staff/TellScreen'),
    },
    {
      path: 'stations',
      title: 'Kitchen stations',
      hint: 'Screen, slip or voice, and what each makes',
      icon: Settings2,
      roles: ['owner', 'manager'],
      more: ['owner', 'manager'],
      load: () => import('./staff/StationsScreen'),
    },
  ],
  locked: { path: 'board', load: () => import('./staff/LockedBoard') },
  parts: [
    // New tickets sound on every page: for the cook, and for anyone on a kitchen screen.
    { slot: 'app.always', roles: ['kitchen'], load: () => import('./staff/Ring') },
    {
      slot: 'app.kitchen-screen',
      roles: ['owner', 'manager', 'kitchen', 'waiter', 'cashier'],
      load: () => import('./staff/Ring'),
    },
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/Untold'),
    },
  ],
});
