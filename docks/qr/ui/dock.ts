import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'qr',
  screens: [
    {
      path: 'orders',
      title: 'QR orders',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      nav: true,
      load: () => import('./staff/OrdersScreen'),
    },
    {
      path: 'calls',
      title: 'Table calls',
      group: 'guests',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/CallsScreen'),
    },
    {
      path: 'places',
      title: 'QR codes',
      group: 'setup',
      hint: 'Print them for tables and rooms',
      roles: ['owner', 'manager', 'waiter'],
      load: () => import('./staff/PlacesScreen'),
    },
    {
      path: 'settings',
      title: 'QR ordering',
      group: 'setup',
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./staff/SettingsScreen'),
    },
  ],
  atPin: () => import('./staff/AtPin'),
  parts: [
    // Guests who wait sound on every page, also on a kitchen screen that is used as the till.
    {
      slot: 'app.always',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/Ring'),
    },
    {
      slot: 'app.kitchen-screen',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/Ring'),
    },
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/NeedsPart'),
    },
    {
      slot: 'table.card',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/TablePart'),
    },
  ],
});
