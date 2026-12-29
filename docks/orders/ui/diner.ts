import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'orders',
  screens: [
    // One order's status: `#/d/orders/view/<restaurant's code>/<order's code>`.
    { path: 'view', load: () => import('./public/StatusScreen') },
    // The pickup screen for a TV: `#/d/orders/pickup/<restaurant's code>`.
    { path: 'pickup', load: () => import('./public/PickupScreen') },
  ],
});
