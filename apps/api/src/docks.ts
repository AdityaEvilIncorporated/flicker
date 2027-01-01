import { barDock, barSyncKinds } from '@flicker/dock-bar';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock, paymentsSyncKinds } from '@flicker/dock-payments';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { punchCardDock, punchCardSyncKinds } from '@flicker/dock-punch-card';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { tablesConsumer, tablesDock, tablesSyncKinds } from '@flicker/dock-tables';

/** What the real server runs. Each feature joins here when its screens are built. */
export const docks = [
  menuDock,
  ordersDock,
  tablesDock,
  kitchenDock,
  qrDock,
  billingDock,
  printingDock,
  paymentsDock,
  punchCardDock,
  shiftsDock,
  barDock,
];
export const eventConsumers = [
  ordersEventConsumer,
  tablesConsumer,
  kitchenConsumer,
  qrEventConsumer,
  paymentsConsumer,
];
export const syncKinds = [
  ...menuSyncKinds,
  ...ordersSyncKinds,
  ...tablesSyncKinds,
  ...kitchenSyncKinds,
  ...qrSyncKinds,
  ...billingSyncKinds,
  ...printingSyncKinds,
  ...paymentsSyncKinds,
  ...punchCardSyncKinds,
  ...shiftsSyncKinds,
  ...barSyncKinds,
];
