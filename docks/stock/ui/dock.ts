import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;
/** A cook counts and says what was thrown away. */
const COUNTERS = [...MANAGERS, 'kitchen'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'stock',
  screens: [
    {
      path: 'list',
      title: 'Stock',
      group: 'stock',
      now: () => import('./low-now'),
      roles: COUNTERS,
      load: () => import('./StockScreen'),
    },
    {
      path: 'purchases',
      title: 'Purchases',
      group: 'stock',
      roles: MANAGERS,
      load: () => import('./PurchasesScreen'),
    },
    {
      path: 'recipes',
      allOutlets: true,
      title: 'Recipes',
      group: 'setup',
      hint: 'What a dish uses',
      roles: MANAGERS,
      load: () => import('./RecipesScreen'),
    },
  ],
  parts: [{ slot: 'home.needs', roles: COUNTERS, load: () => import('./Needs') }],
});
