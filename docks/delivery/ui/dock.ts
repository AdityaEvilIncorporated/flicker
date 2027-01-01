import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;
const COUNTER = [...MANAGERS, 'cashier'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'delivery',
  screens: [
    {
      path: 'board',
      title: 'Deliveries',
      now: () => import('./board-now'),
      roles: [...COUNTER, 'waiter', 'kitchen'],
      load: () => import('./BoardScreen'),
    },
    {
      path: 'runs',
      title: 'My runs',
      now: () => import('./runs-now'),
      roles: [...COUNTER, 'waiter'],
      load: () => import('./RunsScreen'),
    },
    {
      path: 'cash',
      title: 'Riders’ cash',
      group: 'money',
      roles: COUNTER,
      load: () => import('./CashScreen'),
    },
    {
      path: 'payouts',
      title: 'App payouts',
      group: 'money',
      roles: MANAGERS,
      load: () => import('./PayoutsScreen'),
    },
  ],
  parts: [{ slot: 'orders.order', roles: COUNTER, load: () => import('./OrderPart') }],
});
