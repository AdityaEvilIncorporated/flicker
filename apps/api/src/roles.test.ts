import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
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
import { punchCardDock } from '@flicker/dock-punch-card';
import { followUpsDock } from '@flicker/dock-follow-ups';
import { gamesDock } from '@flicker/dock-games';
import { rewardsDock } from '@flicker/dock-rewards';
import { qrDock } from '@flicker/dock-qr';
import { outletsDock } from '@flicker/dock-outlets';
import { reportsDock } from '@flicker/dock-reports';
import { mountDocks } from '@flicker/dock-sdk';
import { shiftsDock } from '@flicker/dock-shifts';
import { stockDock } from '@flicker/dock-stock';
import { staffDock } from '@flicker/dock-staff';
import { tablesDock } from '@flicker/dock-tables';
import { mountActivity } from '@flicker/station/activity';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { mountLegal } from '@flicker/station/legal';
import { mountSettings } from '@flicker/station/settings';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [
  menuDock,
  ordersDock,
  billingDock,
  tablesDock,
  kitchenDock,
  printingDock,
  qrDock,
  paymentsDock,
  punchCardDock,
  mealPlansDock,
  shiftsDock,
  outletsDock,
  barDock,
  reportsDock,
  stockDock,
  rewardsDock,
  staffDock,
  followUpsDock,
  cateringDock,
  gamesDock,
  accountsDock,
  deliveryDock,
];
let world: ReturnType<typeof createTestRestaurants>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const { app, databases, dataDb, staff } = world;
  mountDocks(app, docks, {
    controlDb: databases.control,
    dataDb,
    resolveSession: staff.resolveTenantSession,
  });
  mountSettings(app, {
    dataDb,
    staff,
    manifests: docks.map((d) => d.manifest),
    approvedDocks: async () => new Set(docks.map((d) => d.manifest.id)),
    onChange: () => undefined,
  });
  mountActivity(app, { dataDb, staff });
  mountCustomers(app, { dataDb, staff });
  mountExport(app, { databases, staff });
  mountLegal(app, { databases, staff });
});
afterAll(() => world.close());

// A new address that a waiter or a cook can use must be added here, so somebody has to decide it.
/** Neither needs a right that only one of them has. */
const BOTH = [
  'GET delivery/deliveries/:id',
  'GET delivery/open',
  'POST delivery/deliveries/:id/packed',
  'POST delivery/lines/:id/tick',
  'GET catering/sheets',
  'GET catering/sheets/:id',
  'GET kitchen/board',
  'GET kitchen/done',
  'GET kitchen/orders/:id',
  'GET kitchen/routing',
  'GET kitchen/slips',
  'GET kitchen/stations',
  'GET kitchen/to-tell',
  'GET menu',
  'GET menu/now',
  'GET menu/photos/:id',
  'GET printing/jobs',
  'GET printing/jobs/:id',
  'GET printing/logo',
  'GET printing/printers',
  'GET printing/settings',
  'GET staff/mine',
  'GET switches',
  'GET tables/issues',
  'PATCH qr/orders/:orderId/stage',
  'POST /api/approvals',
  // Asks for no role: it needs the code on the owner's screen, and refuses a till.
  'POST /api/devices/join',
  'POST billing/bills/:id/service-charge/off',
  'POST kitchen/items/move',
  'POST kitchen/items/problem',
  'POST kitchen/orders/:id/cancel',
  'POST kitchen/orders/:id/hold',
  'POST kitchen/orders/:id/release',
  'POST kitchen/slips/printed',
  'POST kitchen/sold-out',
  'POST kitchen/tickets',
  'POST kitchen/tickets/:id/copy',
  'POST kitchen/tickets/told',
  'POST menu/price',
  'POST menu/sold-out',
  'POST orders/orders/:id/stage',
  'POST printing/jobs/:id/copy',
  'POST printing/jobs/:id/print',
  'POST printing/jobs/:id/renew',
  'POST printing/jobs/:id/result',
  'POST printing/jobs/:id/retry',
  'POST printing/jobs/:id/skip',
  'POST printing/jobs/take',
  'POST printing/printers/:id/test',
  // Checking in and out oneself.
  'POST staff/checks',
  'POST tables/issues/:id/close',
];
/** Tables, orders, calls and collecting. */
const WAITER = [
  'GET delivery/runs',
  'POST delivery/runs/end',
  'GET bar/now',
  'GET billing/billed',
  'GET billing/bills/:id',
  'GET billing/tax',
  'GET orders/orders',
  'GET orders/orders/:id',
  'GET payments/bills/:id',
  'GET payments/claims',
  'GET payments/settings',
  'GET qr/calls',
  'GET qr/orders',
  'GET qr/orders/:orderId',
  'GET qr/orders/:orderId/check-prices',
  'GET qr/places',
  'GET qr/scan',
  'GET qr/service',
  'GET shifts/mine',
  'GET tables',
  'GET tables/guests',
  'GET tables/sittings/:id',
  'POST bar/lines/:id/remove',
  'POST bar/rounds',
  'POST bar/tabs/:id/close',
  'POST bar/tabs/:id/name',
  'POST billing/bills/:id/print',
  'POST billing/bills/:id/split',
  'POST orders/links',
  'POST orders/orders',
  'POST orders/orders/:id/cancel',
  'POST orders/orders/:id/lines',
  'POST orders/orders/:id/lines/:lineId/cancel',
  'POST orders/orders/:id/paid',
  'POST orders/orders/:id/place',
  'POST orders/orders/paid',
  'POST orders/tokens/mine',
  'POST payments/claims/:id/answer',
  'POST payments/claims/:id/confirm',
  'POST payments/payments',
  'POST payments/payments/:id/reverse',
  'POST qr/calls/:callId/done',
  'POST qr/calls/:callId/take',
  'POST qr/orders/:orderId/accept',
  'POST qr/orders/:orderId/changes',
  'POST qr/orders/:orderId/changes/:changeId/confirm',
  'POST qr/orders/:orderId/changes/:changeId/withdraw',
  'POST qr/orders/:orderId/disputes/:disputeId/close',
  'POST qr/orders/:orderId/mark-paid',
  'POST qr/orders/:orderId/reject',
  'POST qr/places/:placeId/free',
  'POST tables/guests',
  'POST tables/guests/:id/close',
  'POST tables/guests/:id/seat',
  'POST tables/sittings',
  'POST tables/sittings/:id/free',
  'POST tables/sittings/:id/handle',
  'POST tables/sittings/:id/issues',
  'POST tables/sittings/:id/merge',
  'POST tables/sittings/:id/move',
  'PUT tables/sittings/:id/bill',
  'PUT tables/sittings/:id/guests',
];
/** Tickets. */
const COOK = [
  'GET stock/items',
  'GET stock/items/:id',
  'GET stock/wasted',
  'POST kitchen/items/more-time',
  'POST kitchen/tickets/seen',
  'POST stock/counts',
  'POST stock/wasted',
];

test('what a waiter and a cook may ask the server, address by address', async () => {
  const place = await world.restaurant();
  for (const { manifest } of docks) {
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
        [place.tenantId, manifest.id],
      ),
    );
  }
  const waiter = await place.till('waiter');
  const cook = await place.till('waiter', 'Kitchen');
  const signIn = { staffId: randomUUID(), pin: '9143' };
  const hired = { id: signIn.staffId, name: 'The cook', role: 'kitchen', pin: signIn.pin };
  expect((await place.owner.send('POST', '/api/staff', hired)).status).toBe(201);
  expect((await cook.send('POST', '/api/staff-session', signIn)).status).toBe(201);

  const found = world.app.routes.filter((r) => r.method !== 'ALL');
  const routes = [...new Set(found.map((r) => `${r.method} ${r.path}`))].sort();
  /** What is not refused. An empty request changes nothing: it stops at the check after the role's. */
  const open = { waiter: [] as string[], cook: [] as string[] };
  for (const route of routes) {
    const [method = '', address = ''] = route.split(' ');
    // Turning features on is refused by the app around the features: app.test.ts tries it.
    if (/:dockId\/(en|dis)able/.test(address)) continue;
    // Guests, locked kitchen screens and the sign-in itself: these ask for no role.
    if (/:visit|:code|\/locked|staff-session|^\/api\/devices?$|outlets/.test(address)) continue;
    const path = address.replace(':dockId', 'menu').replace(/:\w+/g, () => randomUUID());
    const refused = async (who: typeof waiter) =>
      [401, 403].includes((await who.send(method, path, method === 'GET' ? undefined : {})).status);
    const short = route.replace('/api/docks/', '');
    if (!(await refused(waiter))) open.waiter.push(short);
    if (!(await refused(cook))) open.cook.push(short);
  }
  expect(open.waiter.sort()).toEqual([...BOTH, ...WAITER].sort());
  expect(open.cook.sort()).toEqual([...BOTH, ...COOK].sort());
});
