import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'qr',
  // A table's printed address is `#/d/qr/view/<code>`.
  screens: [{ path: 'view', load: () => import('./diner/QrScreen') }],
});
