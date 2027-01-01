import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock, paymentsSyncKinds } from '@flicker/dock-payments';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { punchCardDock, punchCardSyncKinds } from '@flicker/dock-punch-card';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { rewardsConsumer, rewardsDock } from '@flicker/dock-rewards';
import { staffDock, staffSyncKinds } from '@flicker/dock-staff';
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
  reportsDock,
  rewardsDock,
  staffDock,
];
export const eventConsumers = [
  ordersEventConsumer,
  tablesConsumer,
  kitchenConsumer,
  qrEventConsumer,
  paymentsConsumer,
  rewardsConsumer,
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
  ...staffSyncKinds,
];
