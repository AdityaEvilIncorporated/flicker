import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'catering',
  screens: [
    {
      path: 'events',
      title: 'Catering',
      hint: 'Quotes, bookings',
      roles: [...MANAGERS, 'cashier'],
      load: () => import('./EventsScreen'),
    },
    {
      path: 'sheets',
      title: 'Catering sheets',
      now: () => import('./next-now'),
      roles: [...MANAGERS, 'cashier', 'waiter', 'kitchen'],
      load: () => import('./SheetsScreen'),
    },
  ],
  parts: [{ slot: 'home.needs', roles: MANAGERS, load: () => import('./Needs') }],
});
