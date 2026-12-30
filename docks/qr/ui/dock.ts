import { defineDockUi } from '@flicker/dock-sdk/ui';
import { BellRing, MapPin, QrCode, Settings2 } from 'lucide-react';

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'qr',
  screens: [
    {
      path: 'orders',
      title: 'QR orders',
      hint: 'Accept what tables send',
      icon: QrCode,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      nav: true,
      load: () => import('./staff/OrdersScreen'),
    },
    {
      path: 'calls',
      title: 'Table calls',
      hint: 'Water, bill and help',
      icon: BellRing,
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/CallsScreen'),
    },
    {
      path: 'places',
      title: 'Order places',
      hint: 'Rooms, outdoor spots and printed codes',
      icon: MapPin,
      roles: ['owner', 'manager', 'waiter'],
      more: ['owner', 'manager', 'waiter'],
      load: () => import('./staff/PlacesScreen'),
    },
    {
      path: 'settings',
      title: 'QR ordering',
      hint: 'Pause orders, who accepts, waiting time',
      icon: Settings2,
      roles: ['owner', 'manager', 'cashier'],
      more: ['owner', 'manager', 'cashier'],
      load: () => import('./staff/SettingsScreen'),
    },
  ],
  parts: [
    {
      slot: 'home.needs',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/NeedsPart'),
    },
    {
      slot: 'table.card',
      roles: ['owner', 'manager', 'waiter', 'cashier'],
      load: () => import('./staff/TablePart'),
    },
  ],
});
