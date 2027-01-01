import { defineDockUi } from '@flicker/dock-sdk/ui';
import { CalendarClock, HandCoins, Wallet } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'shifts',
  screens: [
    {
      path: 'shift',
      title: 'Shift and cash',
      hint: 'Open, count and close the drawer',
      icon: Wallet,
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./ShiftScreen'),
    },
    {
      path: 'mine',
      title: 'Cash on you',
      hint: 'What you hand over at the counter',
      icon: HandCoins,
      roles: ['waiter'],
      load: () => import('./MineScreen'),
    },
    {
      path: 'events',
      title: 'Event totals',
      hint: 'What a dinner or a party brought in',
      icon: CalendarClock,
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
