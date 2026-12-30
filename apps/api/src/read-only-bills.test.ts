import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { ordersDock } from '@flicker/dock-orders';
import { qrDock, qrSyncKinds } from '@flicker/dock-qr';
import { mountDocks } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { menuCalls } from '@flicker/schemas';
import { fakeMenu, sample } from '@flicker/schemas/testing';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApiOffline } from './offline';

/**
 * The real QR ordering, Orders and Billing together (T-077): a restaurant becomes read-only between
 * the moment that a guest sends an order and the moment that staff say yes to it.
 */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const PAID = ['orders', 'qr', 'billing'];
let world: ReturnType<typeof createTestRestaurants>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const secret = 'unit-test-placeholder-only-value-not-real';
  const diners = createDinerService({ databases: world.databases, secret });
  diners.mount(world.app, { openDocks: () => Promise.resolve(['menu', ...PAID]) });
  const { calls } = fakeMenu();
  const menu = standInDock({ id: 'menu', number: 1, contract: menuCalls, calls });
  const docks = [menu, ordersDock, qrDock, billingDock];
  mountDocks(world.app, docks, {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
    diners,
  });
  createApiOffline({
    databases: { control: world.databases.control, data: world.dataDb },
    auth: { readSession: async () => null, endSession: async () => undefined },
    secret,
    docks,
    kinds: qrSyncKinds,
  }).mount(world.app);
});
afterAll(() => world.close());

async function restaurant() {
  const place = await world.restaurant();
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  for (const dock of ['menu', ...PAID]) {
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
      [place.tenantId, dock],
    );
  }
  await control(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
     VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', NULL, '12345678901234')`,
    [place.tenantId, randomUUID()],
  );
  const till = await place.till('manager');
  const post = async (path: string, body: object, as: Pick<typeof till, 'send'> = till) => {
    const res = await as.send('POST', path, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  const ok = async (...asked: Parameters<typeof post>) => {
    const { status, body } = await post(...asked);
    expect(status, JSON.stringify(body)).toBeLessThan(300);
    return body;
  };
  const rules = {
    ...{ regime: 'unregistered', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  };
  await ok('/api/docks/billing/tax', rules, place.owner);

  /** A phone at a table of its own. */
  const sitDown = async () => {
    const spot = { id: randomUUID(), kind: 'table', name: `T-${randomUUID().slice(0, 8)}` };
    const { code } = (await ok('/api/docks/qr/places', { ...spot, section: null }, place.owner))
      .code;
    let cookie = '';
    const request = async (path: string, body: object) => {
      const res = await world.app.request(path, {
        method: 'POST',
        headers: {
          ...{ origin: 'https://app.flicker.example.com', cookie },
          ...{ 'content-type': 'application/json', 'x-record-id': randomUUID() },
        },
        body: JSON.stringify(body),
      });
      const set = res.headers.getSetCookie().map((h) => h.split(';')[0] ?? '');
      if (set.length > 0) cookie = set.join('; ');
      const answer = await res.json();
      expect(res.status, JSON.stringify(answer)).toBeLessThan(300);
      return answer as { visitId: string };
    };
    const { visitId } = await request('/api/visits', { code });
    const phone = (path: string, body: object) =>
      request(`/api/visits/${visitId}/docks/qr${path}`, body);
    const send = async () => {
      const orderId = randomUUID();
      await phone('/cart/items', { item: dosa() });
      await phone('/cart/send', { orderId });
      return orderId;
    };
    return { code: code as string, visitId, name: spot.name, send };
  };

  return {
    ...{ tenantId: place.tenantId, post, ok, sitDown },
    accept: (orderId: string) => ok(`/api/docks/qr/orders/${orderId}/accept`, {}),
    /** What Billing says to a bill for this order: its total, or why not. */
    async bill(orderId: string) {
      const what = { orderIds: [orderId], lines: [], discount: null, serviceCharge: null };
      const seen = await post('/api/docks/billing/preview', { ...what, correctsBillId: null });
      const { series, financialYear, last } = await ok('/api/docks/billing/numbers/mine', {
        known: null,
      });
      const made = await post('/api/docks/billing/bills', {
        ...{ id: randomUUID(), ...what, label: null, approvalId: null, corrects: null },
        number: { series, financialYear, sequence: last + 1 },
        totalPaise: seen.body.totalPaise ?? 1,
      });
      expect(made.body.refusal?.reason).toBe(seen.body.refusal?.reason);
      return made.status < 300 ? (made.body.bill.totalPaise as number) : made.body.refusal?.reason;
    },
    /** From now on nothing new begins in these. */
    async stop(docks: readonly string[]) {
      await wait(20);
      const since = new Date();
      await control(
        `UPDATE tenant_docks SET trial_ends_at = $2 WHERE tenant_id = $1 AND dock_id = ANY ($3)`,
        [place.tenantId, since, docks],
      );
      await wait(20);
      return since;
    },
  };
}
type Table = Awaited<ReturnType<Awaited<ReturnType<typeof restaurant>>['sitDown']>>;

const dosa = () => ({
  ...{ lineId: randomUUID(), itemId: sample.dosa, variantId: null, choices: [], note: null },
  amount: { unit: 'piece', count: 1 },
});

test.each([
  ['only Billing is', ['billing']],
  ['all of them are', PAID],
])('sent before and accepted after gets its bill when %s read-only', async (_, stopped) => {
  const shop = await restaurant();
  const table = await shop.sitDown();
  const orderId = await table.send();
  await shop.stop(stopped);
  await shop.accept(orderId);
  expect(await shop.bill(orderId)).toBe(12_000);
});

test('sent after the moment is refused', async () => {
  const shop = await restaurant();
  const table = await shop.sitDown();
  await shop.stop(['billing']);
  const orderId = await table.send();
  await shop.accept(orderId);
  expect(await shop.bill(orderId)).toBe('read_only');
});

test('scanned without internet: the time on the device counts, but not before the guests came', async () => {
  const shop = await restaurant();
  const { pass } = await shop.ok('/api/offline/start', {});
  const early = await shop.sitDown();
  const before = new Date().toISOString();
  const since = await shop.stop(['billing']);
  const late = await shop.sitDown();

  const scan = async ({ code, visitId, name }: Table, madeAt: string) => {
    const id = randomUUID();
    const items = [{ ...dosa(), name: 'Masala Dosa' }];
    const body = JSON.stringify({ code, visitId, note: null, placeName: name, items });
    const { results } = await shop.ok('/api/sync', {
      tenantId: shop.tenantId,
      records: [{ id, kind: 'qr.order.scanned', madeAt, pass, body }],
    });
    expect(results).toEqual([{ id, status: 'saved' }]);
    await shop.accept(id);
    return shop.bill(id);
  };
  expect(await scan(early, before)).toBe(12_000);
  expect(await scan(early, new Date(since.getTime() + 1).toISOString())).toBe('read_only');
  // Its clock was put back: these guests were not there yet.
  expect(await scan(late, before)).toBe('read_only');
});
