import { defineDinerUi } from '@flicker/dock-sdk/ui';

export default defineDinerUi({
  id: 'payments',
  screens: [],
  // On the page of a guest's table: their bill, and paying it.
  parts: [{ slot: 'table.pay', load: () => import('./guest/TablePay') }],
});
