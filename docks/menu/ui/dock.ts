import { defineDockUi } from '@flicker/dock-sdk/ui';
import { Ban, QrCode, UtensilsCrossed } from 'lucide-react';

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
      nav: 'last',
      load: () => import('./staff/ItemsScreen'),
    },
    {
      path: 'sold-out',
      title: 'Sold out',
      hint: 'Mark what has run out',
      icon: Ban,
      roles: ['owner', 'manager', 'waiter', 'kitchen'],
      nav: 'last',
      load: () => import('./staff/SoldOutScreen'),
    },
    {
      path: 'public',
      title: 'Public menu',
      hint: 'Printed code and WhatsApp orders',
      icon: QrCode,
      roles: ['owner', 'manager'],
      more: ['owner', 'manager'],
      load: () => import('./public/StaffScreen'),
    },
  ],
});
