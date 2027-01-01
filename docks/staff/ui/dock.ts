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
      title: 'My shifts',
      group: 'team',
      now: () => import('./mine-now'),
      roles: EVERYONE,
      load: () => import('./MineScreen'),
    },
    {
      path: 'here',
      title: 'Who is here',
      group: 'team',
      now: () => import('./here-now'),
      roles: MANAGERS,
      load: () => import('./HereScreen'),
    },
    {
      path: 'roster',
      title: 'Roster',
      group: 'team',
      roles: MANAGERS,
      load: () => import('./RosterScreen'),
    },
    {
      path: 'tips',
      title: 'Tips',
      group: 'team',
      roles: MANAGERS,
      load: () => import('./TipsScreen'),
    },
    {
      path: 'check-in',
      title: 'Check-in devices',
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
