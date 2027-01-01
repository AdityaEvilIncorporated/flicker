import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'billing',
  screens: [
    {
      path: 'bills',
      title: 'Bills',
      group: 'money',
      shortcut: 'b',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: 'last',
      byLink: ['waiter'],
      load: () => import('./BillsScreen'),
    },
    {
      path: 'tax',
      allOutlets: true,
      title: 'Bills and tax',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./TaxScreen'),
    },
    {
      path: 'numbers',
      title: 'Bill numbers',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./UsedScreen'),
    },
  ],
  parts: [
    {
      slot: 'orders.to-bill',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./ToBill'),
    },
  ],
});
