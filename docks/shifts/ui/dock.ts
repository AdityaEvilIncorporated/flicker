import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'shifts',
  screens: [
    {
      path: 'shift',
      title: 'Shift and cash',
      group: 'money',
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./ShiftScreen'),
    },
    {
      path: 'mine',
      title: 'Cash on you',
      group: 'money',
      now: () => import('./now'),
      roles: ['waiter'],
      load: () => import('./MineScreen'),
    },
    {
      path: 'events',
      title: 'Event totals',
      group: 'money',
      roles: ['owner', 'manager'],
      load: () => import('./EventsScreen'),
    },
  ],
  parts: [
    {
      slot: 'home.needs',
      roles: ['owner', 'manager'],
      load: () => import('./ReasonsNeeded'),
    },
  ],
});
