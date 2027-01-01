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
