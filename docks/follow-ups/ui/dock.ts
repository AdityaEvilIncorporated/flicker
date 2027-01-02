import { defineDockUi } from '@flicker/dock-sdk/ui';

const COUNTER = ['owner', 'manager', 'cashier'] as const;
const MANAGERS = ['owner', 'manager'] as const;

/** Kept small: the app reads this at start. Screens are fetched when first opened. */
export default defineDockUi({
  id: 'follow-ups',
  screens: [
    {
      path: 'send',
      title: 'Messages to send',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./SendScreen'),
    },
    {
      path: 'chats',
      title: 'Replies on WhatsApp',
      now: () => import('./chats-now'),
      group: 'guests',
      roles: COUNTER,
      load: () => import('./ChatsScreen'),
    },
    {
      path: 'guests',
      title: 'Who gets messages',
      group: 'guests',
      roles: COUNTER,
      load: () => import('./GuestsScreen'),
    },
    {
      path: 'offers',
      allOutlets: true,
      title: 'Offers by message',
      group: 'guests',
      roles: MANAGERS,
      load: () => import('./OffersScreen'),
    },
    {
      path: 'feedback',
      allOutlets: true,
      title: 'Feedback',
      group: 'guests',
      roles: MANAGERS,
      load: () => import('./FeedbackScreen'),
    },
    {
      path: 'setup',
      allOutlets: true,
      title: 'Messages to guests',
      group: 'setup',
      roles: MANAGERS,
      load: () => import('./SetupScreen'),
    },
  ],
});
