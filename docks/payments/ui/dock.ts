import { defineDockUi } from '@flicker/dock-sdk/ui';
import { IndianRupee, QrCode } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'payments',
  screens: [
    {
      path: 'day',
      title: 'Payments',
      hint: 'What was paid today, and what was not',
      icon: IndianRupee,
      roles: ['owner', 'manager', 'cashier'],
      load: () => import('./PaymentsScreen'),
    },
    {
      path: 'upi',
      title: 'UPI code',
      hint: 'Show guests a code with the amount in it',
      icon: QrCode,
      roles: ['owner'],
      load: () => import('./UpiScreen'),
    },
  ],
  parts: [
    {
      slot: 'billing.pay',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./PayPart'),
    },
  ],
});
