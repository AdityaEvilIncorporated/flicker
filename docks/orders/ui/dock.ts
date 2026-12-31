import { defineDockUi } from '@flicker/dock-sdk/ui';
import { CalendarClock, ClipboardList, Plus, SlidersHorizontal, Ticket } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'orders',
  screens: [
    {
      path: 'pad',
      title: 'New order',
      onlyNew: true,
      hint: 'For the counter or a parcel',
      icon: Plus,
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: true,
      landsFor: ['cashier'],
      shape: 'menu',
      load: () => import('./staff/PadScreen'),
    },
    {
      path: 'open',
      title: 'Orders',
      hint: 'What was ordered, and how far it is',
      icon: ClipboardList,
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: true,
      load: () => import('./staff/OrdersScreen'),
    },
    {
      path: 'preorders',
      title: 'Pre-orders',
      hint: 'For later, and from phones',
      icon: CalendarClock,
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./preorders/PreordersScreen'),
    },
    {
      path: 'tokens',
      title: 'Tokens',
      hint: 'Ready and being made',
      icon: Ticket,
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      more: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./staff/TokensScreen'),
    },
    {
      path: 'settings',
      title: 'Order settings',
      hint: 'Payment and token letter',
      icon: SlidersHorizontal,
      roles: ['owner', 'manager'],
      more: ['owner', 'manager'],
      load: () => import('./staff/SettingsScreen'),
    },
  ],
  parts: [
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./preorders/ready'),
    },
    {
      slot: 'table.card',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./staff/TableOrders'),
    },
    {
      slot: 'billing.to-bill',
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./staff/ToBill'),
    },
  ],
});
