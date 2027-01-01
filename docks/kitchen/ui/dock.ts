import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'kitchen',
  screens: [
    {
      path: 'board',
      title: 'Kitchen',
      shortcut: 'k',
      roles: ['owner', 'manager', 'kitchen', 'waiter', 'cashier'],
      nav: true,
      landsFor: ['kitchen'],
      shape: 'tickets',
      load: () => import('./staff/BoardScreen'),
    },
    {
      path: 'tell',
      title: 'Tell the kitchen',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/TellScreen'),
    },
    {
      path: 'stations',
      allOutlets: true,
      title: 'Kitchen stations',
      group: 'setup',
      roles: ['owner', 'manager'],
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
