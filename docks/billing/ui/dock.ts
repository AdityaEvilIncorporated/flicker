import { defineDockUi } from '@flicker/dock-sdk/ui';
import { ListOrdered, Percent, ReceiptText } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'billing',
  screens: [
    {
      path: 'bills',
      title: 'Bills',
      hint: 'Make, split and find bills',
      icon: ReceiptText,
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      nav: 'last',
      byLink: ['waiter'],
      load: () => import('./BillsScreen'),
    },
    {
      path: 'tax',
      title: 'Bills and tax',
      hint: 'GST, discounts and service charge',
      icon: Percent,
      roles: ['owner', 'manager'],
      load: () => import('./TaxScreen'),
    },
    {
      path: 'numbers',
      title: 'Bill numbers',
      hint: 'The month’s list for your accountant',
      icon: ListOrdered,
      roles: ['owner', 'manager'],
      load: () => import('./UsedScreen'),
    },
  ],
  parts: [
    {
      slot: 'orders.to-bill',
      roles: ['owner', 'manager', 'cashier', 'waiter'],
      load: () => import('./ToBill'),
    },
  ],
});
