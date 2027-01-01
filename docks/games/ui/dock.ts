import { defineDockUi } from '@flicker/dock-sdk/ui';

const COUNTER = ['owner', 'manager', 'cashier'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'games',
  screens: [
    {
      path: 'prizes',
      title: 'Prizes',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./PrizesScreen'),
    },
    {
      path: 'setup',
      allOutlets: true,
      title: 'Games',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./SetupScreen'),
    },
  ],
  parts: [{ slot: 'billing.bill', roles: COUNTER, load: () => import('./BillGames') }],
});
