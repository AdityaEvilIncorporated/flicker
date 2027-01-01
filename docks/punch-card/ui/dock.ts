import { defineDockUi } from '@flicker/dock-sdk/ui';

const COUNTER = ['owner', 'manager', 'cashier'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'punch-card',
  screens: [
    {
      path: 'cards',
      title: 'Punch cards',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./CardsScreen'),
    },
    {
      path: 'rules',
      allOutlets: true,
      title: 'Punch card rules',
      group: 'setup',
      roles: ['owner', 'manager'],
      load: () => import('./RulesScreen'),
    },
  ],
  parts: [
    { slot: 'billing.bill', roles: COUNTER, load: () => import('./StampLink') },
    { slot: 'orders.order', roles: COUNTER, load: () => import('./StampLink') },
  ],
});
