import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'menu',
  screens: [
    {
      path: 'items',
      allOutlets: true,
      title: 'Menu',
      group: 'setup',
      roles: ['owner', 'manager'],
      nav: 'last',
      load: () => import('./staff/ItemsScreen'),
    },
    {
      path: 'sold-out',
      title: 'Sold out',
      roles: ['owner', 'manager', 'waiter', 'kitchen'],
      nav: 'last',
      load: () => import('./staff/SoldOutScreen'),
    },
    {
      path: 'public',
      allOutlets: 'partly',
      title: 'Public menu',
      group: 'setup',
      hint: 'Code and WhatsApp',
      roles: ['owner', 'manager'],
      load: () => import('./public/StaffScreen'),
    },
  ],
});
