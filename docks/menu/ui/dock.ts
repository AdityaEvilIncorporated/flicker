import { defineDockUi } from '@flicker/dock-sdk/ui';
import { Ban, UtensilsCrossed } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'menu',
  screens: [
    {
      path: 'items',
      title: 'Menu',
      hint: 'Items, prices and hours',
      icon: UtensilsCrossed,
      roles: ['owner', 'manager'],
      nav: true,
      load: () => import('./staff/ItemsScreen'),
    },
    {
      path: 'sold-out',
      title: 'Sold out',
      hint: 'Mark what has run out',
      icon: Ban,
      roles: ['owner', 'manager', 'waiter', 'kitchen'],
      nav: true,
      load: () => import('./staff/SoldOutScreen'),
    },
  ],
});
