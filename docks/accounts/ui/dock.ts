import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'accounts',
  screens: [
    {
      path: 'month',
      acrossOutlets: true,
      title: 'Accounts',
      hint: 'The month, roughly',
      roles: MANAGERS,
      load: () => import('./MonthScreen'),
    },
    {
      path: 'expenses',
      title: 'Expenses',
      roles: MANAGERS,
      load: () => import('./ExpensesScreen'),
    },
    {
      path: 'customers',
      title: 'Paying later',
      hint: 'What customers owe',
      roles: MANAGERS,
      load: () => import('./CustomersScreen'),
    },
  ],
  parts: [
    {
      slot: 'billing.pay',
      roles: [...MANAGERS, 'cashier'],
      load: () => import('./BillPart'),
    },
  ],
});
