import { accountsConsumer, accountsDock } from '@flicker/dock-accounts';
import { barDock, barSyncKinds } from '@flicker/dock-bar';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { deliveryConsumer, deliveryDock, deliverySyncKinds } from '@flicker/dock-delivery';
import { cateringDock } from '@flicker/dock-catering';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { mealPlansDock } from '@flicker/dock-meal-plans';
import { menuDock, menuSyncKinds } from '@flicker/dock-menu';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock, paymentsSyncKinds } from '@flicker/dock-payments';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { createPunchCardDock, createPunchCardSyncKinds } from '@flicker/dock-punch-card';
import { qrDock, qrEventConsumer, qrSyncKinds } from '@flicker/dock-qr';
import { outletsDock } from '@flicker/dock-outlets';
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock, shiftsSyncKinds } from '@flicker/dock-shifts';
import { stockConsumer, stockDock, stockSyncKinds } from '@flicker/dock-stock';
import { createRewardsDock, rewardsConsumer } from '@flicker/dock-rewards';
import { staffDock, staffSyncKinds } from '@flicker/dock-staff';
import { followUpsConsumer, followUpsDock } from '@flicker/dock-follow-ups';
import { gamesConsumer, gamesDock } from '@flicker/dock-games';
import { tablesConsumer, tablesDock, tablesSyncKinds } from '@flicker/dock-tables';
import { walletFromEnv } from './wallet';

/**
 * Only the test restaurant may sell prepaid credit (`TENANT` in `test-cafe/fill.ts`). A CA or a lawyer has
 * to look at it before it is for everybody (`specs/money.md`).
 */
const TEST_RESTAURANT = 'e4d62d75-eb81-4214-8f98-8a4f40471101';
export const mayHaveCredit = (tenantId: string) => tenantId === TEST_RESTAURANT;

/**
 * Until Google has approved us, only people on our own list there can add a pass, so nobody else sees the
 * button. Once it has, this becomes everybody (docks/punch-card/README.md, "Google Wallet").
 */
const passes = walletFromEnv(process.env, (tenantId) => tenantId === TEST_RESTAURANT);
const wallet = passes === undefined ? {} : { passes };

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
  createPunchCardDock(wallet),
  mealPlansDock,
  shiftsDock,
  outletsDock,
  reportsDock,
  stockDock,
  staffDock,
  followUpsDock,
  barDock,
  createRewardsDock({ mayHaveCredit }),
  cateringDock,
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
  ...createPunchCardSyncKinds(wallet),
  ...shiftsSyncKinds,
  ...barSyncKinds,
  ...stockSyncKinds,
  ...staffSyncKinds,
  ...deliverySyncKinds,
];
