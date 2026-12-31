import { defineDockUi } from '@flicker/dock-sdk/ui';
import { CalendarDays, Grid2x2, Hourglass, LayoutDashboard, TriangleAlert } from 'lucide-react';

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
      shape: 'tables',
      load: () => import('./floor/FloorScreen'),
    },
    {
      path: 'waitlist',
      title: 'Waitlist',
      hint: 'Who is waiting for a table',
      icon: Hourglass,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      more: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./guests/WaitlistScreen'),
    },
    {
      path: 'bookings',
      title: 'Reservations',
      hint: 'Who is coming, by day',
      icon: CalendarDays,
      roles: ['owner', 'manager', 'cashier'],
      more: ['owner', 'manager', 'cashier'],
      load: () => import('./guests/BookingsScreen'),
    },
    {
      path: 'issues',
      title: 'Table problems',
      hint: 'Complaints still open',
      icon: TriangleAlert,
      roles: ['owner', 'manager'],
      more: ['owner', 'manager'],
      load: () => import('./guests/IssuesScreen'),
    },
    {
      path: 'plan',
      title: 'Floor plan',
      hint: 'Tables and sections',
      icon: Grid2x2,
      roles: ['owner', 'manager'],
      more: ['owner', 'manager'],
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
