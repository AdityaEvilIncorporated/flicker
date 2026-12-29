import { defineDockUi } from '@flicker/dock-sdk/ui';
import { ChefHat, Megaphone, Settings2 } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'kitchen',
  screens: [
    {
      path: 'board',
      title: 'Kitchen',
      hint: 'What to cook, oldest first',
      icon: ChefHat,
      roles: ['owner', 'manager', 'kitchen', 'waiter', 'cashier'],
      nav: true,
      landsFor: ['kitchen'],
      load: () => import('./staff/BoardScreen'),
    },
    {
      path: 'tell',
      title: 'Tell the kitchen',
      hint: 'Orders to say aloud',
      icon: Megaphone,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/TellScreen'),
    },
    {
      path: 'stations',
      title: 'Kitchen stations',
      hint: 'Screen, slip or voice, and what each makes',
      icon: Settings2,
      roles: ['owner', 'manager'],
      load: () => import('./staff/StationsScreen'),
    },
  ],
  parts: [
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/Untold'),
    },
  ],
});
