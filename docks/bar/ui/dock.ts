import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;
const SELLERS = [...MANAGERS, 'cashier', 'waiter'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'bar',
  screens: [
    {
      path: 'tabs',
      title: 'Bar tabs',
      roles: SELLERS,
      nav: 'last',
      now: () => import('./tabs-now'),
      load: () => import('./TabsScreen'),
    },
    {
      path: 'bills',
      title: 'Bar bills',
      group: 'money',
      roles: [...MANAGERS, 'cashier'],
      load: () => import('./BillsScreen'),
    },
    {
      path: 'bottles',
      title: 'Bottles',
      group: 'stock',
      roles: MANAGERS,
      load: () => import('./BottlesScreen'),
    },
    {
      path: 'drinks',
      title: 'Drinks',
      group: 'setup',
      hint: 'Sizes, prices, tax',
      roles: MANAGERS,
      load: () => import('./DrinksScreen'),
    },
    {
      path: 'rules',
      title: 'Bar rules',
      group: 'setup',
      hint: 'Age, hours, dry days',
      roles: ['owner'],
      load: () => import('./RulesScreen'),
    },
  ],
  parts: [{ slot: 'home.needs', roles: SELLERS, load: () => import('./Needs') }],
});
