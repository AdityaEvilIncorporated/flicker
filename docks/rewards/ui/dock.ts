import { defineDockUi } from '@flicker/dock-sdk/ui';

const COUNTER = ['owner', 'manager', 'cashier'] as const;
const MANAGERS = ['owner', 'manager'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'rewards',
  screens: [
    {
      path: 'guests',
      title: 'Points',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./GuestsScreen'),
    },
    {
      path: 'offers',
      allOutlets: true,
      title: 'Offers',
      group: 'setup',
      roles: MANAGERS,
      load: () => import('./OffersScreen'),
    },
    {
      path: 'rules',
      allOutlets: true,
      title: 'Points rules',
      group: 'setup',
      roles: MANAGERS,
      load: () => import('./PointsScreen'),
    },
  ],
  parts: [
    { slot: 'billing.pay', roles: COUNTER, load: () => import('./BillCredit') },
    { slot: 'billing.offers', roles: COUNTER, load: () => import('./BillOffer') },
    { slot: 'billing.bill', roles: COUNTER, load: () => import('./BillGuest') },
  ],
});
