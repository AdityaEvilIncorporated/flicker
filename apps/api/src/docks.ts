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
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { followUpsConsumer, followUpsDock } from '@flicker/dock-follow-ups';
import { gamesConsumer, gamesDock } from '@flicker/dock-games';
import { createRewardsDock, rewardsConsumer } from '@flicker/dock-rewards';
import { staffDock, staffSyncKinds } from '@flicker/dock-staff';
import { stockConsumer, stockDock, stockSyncKinds } from '@flicker/dock-stock';
import { tablesConsumer, tablesDock, tablesSyncKinds } from '@flicker/dock-tables';

/**
 * Restaurants that may sell prepaid credit, by id with commas between. A CA or a lawyer has to look at
 * it before it is for everybody (`specs/money.md`), so nobody may unless the server says so.
 */
const creditFor = new Set(
  (process.env['FLICKER_PREPAID_CREDIT_FOR'] ?? '').split(',').map((id) => id.trim().toLowerCase()),
);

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
  createRewardsDock({ mayHaveCredit: (tenantId) => creditFor.has(tenantId) }),
  staffDock,
  followUpsDock,
  stockDock,
  gamesDock,
  deliveryDock,
  accountsDock,
];
export const eventConsumers = [
  ordersEventConsumer,
  tablesConsumer,
  kitchenConsumer,
  qrEventConsumer,
  paymentsConsumer,
  rewardsConsumer,
  followUpsConsumer,
  stockConsumer,
  gamesConsumer,
  deliveryConsumer,
  accountsConsumer,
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
  ...stockSyncKinds,
  ...deliverySyncKinds,
];
