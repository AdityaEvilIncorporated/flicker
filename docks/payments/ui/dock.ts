import { defineDockUi } from '@flicker/dock-sdk/ui';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'payments',
  screens: [
    {
      path: 'day',
      title: 'Payments',
      group: 'money',
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./PaymentsScreen'),
    },
    {
      path: 'upi',
      title: 'UPI code',
      group: 'setup',
      roles: ['owner'],
      load: () => import('./UpiScreen'),
    },
  ],
  atPin: () => import('./AtPin'),
  parts: [
    // Guests who wait sound on every page, also on a kitchen screen that is used as the till.
    {
      slot: 'app.always',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./Ring'),
    },
    {
      slot: 'app.kitchen-screen',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./Ring'),
    },
    {
      slot: 'billing.pay',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./PayPart'),
    },
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./Claims'),
    },
  ],
});
