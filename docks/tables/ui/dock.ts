import { defineDockUi } from '@flicker/dock-sdk/ui';
import { Grid2x2, LayoutDashboard } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'tables',
  screens: [
    {
      path: 'floor',
      title: 'Floor',
      hint: 'Seat, move and free tables',
      icon: LayoutDashboard,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      nav: true,
      landsFor: ['waiter'],
      load: () => import('./floor/FloorScreen'),
    },
    {
      path: 'plan',
      title: 'Floor plan',
      hint: 'Tables and sections',
      icon: Grid2x2,
      roles: ['owner', 'manager'],
      load: () => import('./floor/PlanScreen'),
    },
  ],
});
