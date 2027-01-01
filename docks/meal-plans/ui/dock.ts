import { defineDockUi } from '@flicker/dock-sdk/ui';

const COUNTER = ['owner', 'manager', 'cashier'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'meal-plans',
  screens: [
    {
      path: 'guests',
      title: 'Meal plans',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./GuestsScreen'),
    },
    {
      path: 'renew',
      title: 'Meal plans to renew',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./RenewScreen'),
    },
    {
      path: 'plans',
      allOutlets: true,
      title: 'Meal plans you sell',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./PlansScreen'),
    },
  ],
});
