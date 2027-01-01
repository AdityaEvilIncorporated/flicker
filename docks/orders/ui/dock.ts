import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'orders',
  screens: [
    {
      path: 'pad',
      title: 'New order',
      shortcut: 'n',
      onlyNew: true,
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: true,
      landsFor: ['cashier'],
      shape: 'menu',
      load: () => import('./staff/PadScreen'),
    },
    {
      path: 'open',
      title: 'Orders',
      shortcut: 'o',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: true,
      load: () => import('./staff/OrdersScreen'),
    },
    {
      path: 'preorders',
      title: 'Pre-orders',
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./preorders/PreordersScreen'),
    },
    {
      path: 'tokens',
      title: 'Tokens',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./staff/TokensScreen'),
    },
    {
      path: 'settings',
      allOutlets: true,
      title: 'Order settings',
      group: 'setup',
      roles: ['owner', 'manager'],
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
