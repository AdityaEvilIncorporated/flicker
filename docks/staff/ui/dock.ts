import { defineDockUi } from '@flicker/dock-sdk/ui';
import { rememberScans } from './scanned';

const EVERYONE = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
const MANAGERS = ['owner', 'manager'] as const;
const follow = () => import('./FollowScan');

rememberScans();

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'staff',
  screens: [
    {
      path: 'mine',
      title: 'Check in and shifts',
      now: () => import('./mine-now'),
      roles: EVERYONE,
      load: () => import('./MineScreen'),
    },
    {
      path: 'here',
      title: 'Who is here',
      now: () => import('./here-now'),
      roles: MANAGERS,
      load: () => import('./HereScreen'),
    },
    { path: 'roster', title: 'Roster', roles: MANAGERS, load: () => import('./RosterScreen') },
    { path: 'tips', title: 'Tips', roles: MANAGERS, load: () => import('./TipsScreen') },
    {
      path: 'check-in',
      title: 'Where staff check in',
      group: 'setup',
      roles: MANAGERS,
      load: () => import('./PointsScreen'),
    },
  ],
  atPin: () => import('./AtPin'),
  parts: [
    { slot: 'app.always', roles: EVERYONE, load: follow },
    { slot: 'app.kitchen-screen', roles: EVERYONE, load: follow },
    { slot: 'home.needs', roles: MANAGERS, load: () => import('./Needs') },
  ],
});
