import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'reports',
  screens: [
    {
      path: 'reports',
      acrossOutlets: true,
      title: 'Reports',
      group: 'money',
      nav: 'last',
      roles: ['owner', 'manager'],
      load: () => import('./ReportsScreen'),
    },
  ],
});
