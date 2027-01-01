import { accountsConsumer, accountsDock } from '@flicker/dock-accounts';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { deliveryConsumer, deliveryDock, deliverySyncKinds } from '@flicker/dock-delivery';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock, paymentsSyncKinds } from '@flicker/dock-payments';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { punchCardDock, punchCardSyncKinds } from '@flicker/dock-punch-card';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { outletsDock } from '@flicker/dock-outlets';
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { stockConsumer, stockDock, stockSyncKinds } from '@flicker/dock-stock';
import { rewardsConsumer, rewardsDock } from '@flicker/dock-rewards';
import { staffDock, staffSyncKinds } from '@flicker/dock-staff';
import { followUpsConsumer, followUpsDock } from '@flicker/dock-follow-ups';
import { gamesConsumer, gamesDock } from '@flicker/dock-games';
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
  outletsDock,
  reportsDock,
  stockDock,
  rewardsDock,
  staffDock,
  followUpsDock,
  gamesDock,
  accountsDock,
  deliveryDock,
];
export const eventConsumers = [
  ordersEventConsumer,
  tablesConsumer,
  kitchenConsumer,
  qrEventConsumer,
  paymentsConsumer,
  stockConsumer,
  rewardsConsumer,
  followUpsConsumer,
  gamesConsumer,
  accountsConsumer,
  deliveryConsumer,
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
  ...stockSyncKinds,
  ...staffSyncKinds,
  ...deliverySyncKinds,
];
