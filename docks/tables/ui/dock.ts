import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'tables',
  screens: [
    {
      path: 'floor',
      title: 'Tables',
      shortcut: 't',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      nav: true,
      landsFor: ['waiter'],
      shape: 'tables',
      load: () => import('./floor/FloorScreen'),
    },
    {
      path: 'waitlist',
      title: 'Waitlist',
      group: 'guests',
      now: () => import('./guests/now').then((m) => ({ default: m.WaitlistNow })),
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./guests/WaitlistScreen'),
    },
    {
      path: 'bookings',
      title: 'Reservations',
      group: 'guests',
      now: () => import('./guests/now').then((m) => ({ default: m.BookingsNow })),
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./guests/BookingsScreen'),
    },
    {
      path: 'issues',
      title: 'Table problems',
      group: 'guests',
      now: () => import('./guests/now').then((m) => ({ default: m.IssuesNow })),
      roles: ['owner', 'manager'],
      load: () => import('./guests/IssuesScreen'),
    },
    {
      path: 'plan',
      title: 'Floor plan',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./floor/PlanScreen'),
    },
  ],
  parts: [
    {
      slot: 'kitchen.board',
      roles: ['owner', 'manager', 'kitchen'],
      load: () => import('./guests/KitchenProblems'),
    },
    {
      slot: 'home.needs',
      roles: ['owner', 'manager'],
      load: () => import('./guests/ProblemsNeeded'),
    },
  ],
});
