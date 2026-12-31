import { defineDockUi } from '@flicker/dock-sdk/ui';
import { Stamp, Ticket } from 'lucide-react';

const COUNTER = ['owner', 'manager', 'cashier'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'punch-card',
  screens: [
    {
      path: 'cards',
      title: 'Punch cards',
      hint: 'Stamp a card, give a reward',
      icon: Stamp,
      roles: COUNTER,
      load: () => import('./CardsScreen'),
    },
    {
      path: 'rules',
      title: 'Punch card rules',
      hint: 'Stamps, reward and birthday',
      icon: Ticket,
      roles: ['owner', 'manager'],
      load: () => import('./RulesScreen'),
    },
  ],
  parts: [
    { slot: 'billing.bill', roles: COUNTER, load: () => import('./StampLink') },
    { slot: 'orders.order', roles: COUNTER, load: () => import('./StampLink') },
  ],
});
