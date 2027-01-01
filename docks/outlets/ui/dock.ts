import { defineDockUi } from '@flicker/dock-sdk/ui';

const MANAGERS = ['owner', 'manager'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'outlets',
  screens: [
    {
      path: 'compare',
      allOutlets: true,
      title: 'Compare outlets',
      roles: MANAGERS,
      load: () => import('./CompareScreen'),
    },
    {
      path: 'outlets',
      // It names the outlet itself, and a manager who belongs to one gets only that one.
      acrossOutlets: 'itself',
      title: 'Outlets',
      group: 'setup',
      hint: 'Names, prices and dishes',
      roles: MANAGERS,
      load: () => import('./OutletsScreen'),
    },
  ],
});
