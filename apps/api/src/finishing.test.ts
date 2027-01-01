import type { StationEnv } from '@flicker/station';
import { accountsDock } from '@flicker/dock-accounts';
import { barDock } from '@flicker/dock-bar';
import { billingDock } from '@flicker/dock-billing';
import { deliveryDock } from '@flicker/dock-delivery';
import { cateringDock } from '@flicker/dock-catering';
import { kitchenDock } from '@flicker/dock-kitchen';
import { mealPlansDock } from '@flicker/dock-meal-plans';
import { menuDock } from '@flicker/dock-menu';
import { ordersDock } from '@flicker/dock-orders';
import { paymentsDock } from '@flicker/dock-payments';
import { printingDock } from '@flicker/dock-printing';
import { qrDock } from '@flicker/dock-qr';
import { outletsDock } from '@flicker/dock-outlets';
import { reportsDock } from '@flicker/dock-reports';
import { shiftsDock } from '@flicker/dock-shifts';
import { stockDock } from '@flicker/dock-stock';
import { staffDock } from '@flicker/dock-staff';
import { tablesDock } from '@flicker/dock-tables';
import { Hono } from 'hono';
import { expect, test } from 'vitest';

/** Needed only once someone asks. Nobody does here. */
const later: never = new Proxy(() => undefined, { get: () => later }) as never;

test('every address that a read-only dock still answers is a real one', () => {
  const docks = [
    menuDock,
    ordersDock,
    billingDock,
    tablesDock,
    kitchenDock,
    printingDock,
    qrDock,
    paymentsDock,
    mealPlansDock,
    shiftsDock,
    outletsDock,
    barDock,
    reportsDock,
    stockDock,
    staffDock,
    stockDock,
    accountsDock,
    deliveryDock,
    cateringDock,
  ];
  const counted = docks.map((dock) => {
    const app = new Hono<StationEnv>();
    dock.registerRoutes(app, later);
    dock.registerDinerRoutes?.(app, later);
    const pages: string[] = [];
    dock.registerPublicRoutes?.({ get: (path) => void pages.push(`GET ${path}`) }, later);
    const open = dock.whenReadOnly?.publicPages ?? [];
    expect(open.filter((page) => !pages.includes(page))).toEqual([]);
    const real = new Set(app.routes.map((r) => `${r.method} ${r.path}`));
    const finishes = dock.whenReadOnly?.finishes ?? [];
    // A slip here would leave an open order that nobody can finish.
    expect(finishes.filter((route) => !real.has(route))).toEqual([]);
    return [dock.manifest.id, finishes.length > 0];
  });
  // Menu has nothing open, so nothing at all can be changed in it.
  expect(Object.fromEntries(counted)).toEqual({
    menu: false,
    orders: true,
    billing: true,
    tables: true,
    kitchen: true,
    printing: true,
    payments: true,
    'meal-plans': true,
    shifts: true,
    outlets: false,
    bar: true,
    reports: false,
    stock: true,
    staff: true,
    accounts: true,
    delivery: true,
    catering: true,
    qr: true,
  });
});
