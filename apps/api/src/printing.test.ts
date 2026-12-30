import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock, billingSyncKinds } from '@flicker/dock-billing';
import { kitchenConsumer, kitchenDock, kitchenSyncKinds } from '@flicker/dock-kitchen';
import { ordersDock, ordersEventConsumer, ordersSyncKinds } from '@flicker/dock-orders';
import { printingDock, printingSyncKinds } from '@flicker/dock-printing';
import { mountDocks } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { createApiEvents } from './events';
import { createApiOffline } from './offline';

/** The real Orders, Kitchen, Billing and Printing together (T-092). */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [ordersDock, kitchenDock, billingDock, printingDock];
let world: ReturnType<typeof createTestRestaurants>;
const tenants: string[] = [];
let events: ReturnType<typeof createApiEvents>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const { control } = world.databases;
  mountDocks(world.app, docks, {
    controlDb: control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
  createApiOffline({
    databases: { control, data: world.dataDb },
    auth: { readSession: async () => null, endSession: async () => undefined },
    secret: 'unit-test-placeholder-only-value-not-real',
    docks,
    kinds: [...ordersSyncKinds, ...kitchenSyncKinds, ...billingSyncKinds, ...printingSyncKinds],
  }).mount(world.app);
  const nobody = () => undefined;
  events = createApiEvents({
    // The list of restaurants comes from here. Nothing else asks this database.
    databases: {
      control,
      data: world.dataDb,
      jobs: { withoutTenant: async () => tenants.map((id) => ({ id })) } as never,
    },
    docks,
    consumers: [ordersEventConsumer, kitchenConsumer],
    live: {
      ...{ publish: nobody, publishVisit: nobody, publishPublic: nobody },
      recheckVisits: nobody as never,
    },
    logger: createLogger({ write: nobody }),
    sweepMs: 50,
  });
  events.start();
});
afterAll(async () => {
  await events.stop();
  await world.close();
});

const typed = (name: string) => ({
  ...{ lineId: randomUUID() as string, note: null },
  typed: { name, unitPaise: 10_000, taxClass: 'gst_5' },
  amount: { unit: 'piece', count: 1 },
});

async function restaurant(on: readonly string[] = docks.map((d) => d.manifest.id)) {
  const place = await world.restaurant();
  tenants.push(place.tenantId);
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  for (const dock of on) {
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
  type Sender = Pick<typeof place.owner, 'send'>;
  const ok = async (at: Sender, method: string, path: string, body?: object, id?: string) => {
    const res = await at.send(method, path, body, id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const json = (await res.json()) as any;
    expect(res.status, `${path} ${JSON.stringify(json)}`).toBeLessThan(300);
    return json;
  };
  const { owner, tenantId } = place;
  await ok(owner, 'POST', '/api/docks/billing/tax', {
    ...{ regime: 'unregistered', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await ok(owner, 'PATCH', `/api/docks/kitchen/stations/${tenantId}`, { slip: true });
  const till = await place.till('manager');

  const order = async (names: string[]) => {
    const { day, letter, next } = await ok(till, 'POST', '/api/docks/orders/tokens/mine', {});
    const id = randomUUID();
    const lines = names.map(typed);
    const input = {
      ...{ id, channel: 'parcel', note: null, lines, totalPaise: names.length * 10_000 },
      token: { day, letter, number: next },
    };
    await ok(till, 'POST', '/api/docks/orders/orders', input);
    // Parcels are paid first, and only then does the kitchen begin.
    const paid = { totalPaise: input.totalPaise };
    await ok(till, 'POST', `/api/docks/orders/orders/${id}/paid`, paid);
    return { id, lines };
  };
  const board = async () => (await ok(till, 'GET', '/api/docks/kitchen/board')).tickets;
  /** Waits until the kitchen has heard of it. */
  const cooking = (count: number) =>
    vi.waitFor(async () => expect(await board()).toHaveLength(count), { timeout: 15_000 });
  const bill = async (orderIds: string[]) => {
    const known = await ok(till, 'POST', '/api/docks/billing/numbers/mine', { known: null });
    const what = { orderIds, lines: [], discount: null, serviceCharge: null };
    const path = '/api/docks/billing/preview';
    const { totalPaise } = await ok(till, 'POST', path, { ...what, correctsBillId: null });
    return ok(till, 'POST', '/api/docks/billing/bills', {
      ...{ id: randomUUID(), ...what, label: null, approvalId: null, corrects: null, totalPaise },
      number: {
        ...{ series: known.series, financialYear: known.financialYear },
        sequence: known.last + 1,
      },
    });
  };
  const jobs = async () => (await ok(till, 'GET', '/api/docks/printing/jobs?show=all')).jobs;
  return { ...place, ok, till, order, board, cooking, bill, jobs };
}
type Job = { kind: string; state: string; copy: boolean; thingId: string; partId: string | null };

describe('with a printer', () => {
  test('an order gives a kitchen slip and a bill, and each comes out once', async () => {
    const shop = await restaurant();
    const { ok, till, owner } = shop;
    const printerId = randomUUID();
    const printer = { name: 'Counter', paperMm: 80, reach: 'usb', purpose: 'both' };
    await ok(owner, 'POST', '/api/docks/printing/printers', printer, printerId);
    const settings = { bills: 'always', kitchen: 'always', footer: null };
    await ok(owner, 'PUT', '/api/docks/printing/settings', settings);
    const print = async () => {
      const takeId = randomUUID();
      const path = '/api/docks/printing/jobs';
      const { taken } = await ok(till, 'POST', `${path}/take`, { takeId, printerId });
      if (taken === null) return null;
      await ok(till, 'POST', `${path}/${taken.job.id}/result`, { takeId, result: 'printed' });
      return taken.slip;
    };

    const { id } = await shop.order(['Idli', 'मसाला डोसा']);
    await shop.cooking(1);
    const slip = await print();
    expect(slip).toMatchObject({ copy: false, content: { kind: 'kitchen', mark: 'new' } });
    expect(slip.content.lines).toHaveLength(2);
    // The Hindi name is not on the paper, so somebody has to say it.
    const { tickets } = await ok(till, 'GET', '/api/docks/kitchen/to-tell');
    expect(tickets).toMatchObject([{ orderId: id, slipProblem: 'names' }]);

    const { bill, slip: asked } = await shop.bill([id]);
    expect(asked).toEqual({ state: 'waiting', copy: false, losesText: true });
    const paper = await print();
    expect(paper).toMatchObject({
      copy: false,
      content: { kind: 'bill', number: bill.number, totalPaise: bill.totalPaise, void: false },
    });
    expect(await print()).toBeNull();

    const again = await ok(till, 'POST', `/api/docks/billing/bills/${bill.billId}/print`, {});
    expect(again.slip).toMatchObject({ state: 'waiting', copy: true });
    expect(await print()).toMatchObject({ copy: true, content: { number: bill.number } });
    expect(await print()).toBeNull();
  });

  test.each([
    ['left as it is', false],
    ['skipped by staff', true],
  ])('Print after the printer did not answer, %s, gives a copy', async (_, skipped) => {
    const shop = await restaurant();
    const { ok, till, owner } = shop;
    const printerId = randomUUID();
    const printer = { name: 'Counter', paperMm: 80, reach: 'usb', purpose: 'bills' };
    await ok(owner, 'POST', '/api/docks/printing/printers', printer, printerId);
    const settings = { bills: 'always', kitchen: 'always', footer: null };
    await ok(owner, 'PUT', '/api/docks/printing/settings', settings);
    const { id } = await shop.order(['Idli']);
    const { bill } = await shop.bill([id]);
    const path = '/api/docks/printing/jobs';
    const take = async (takeId: string = randomUUID()) =>
      (await ok(till, 'POST', `${path}/take`, { takeId, printerId })).taken;
    const takeId = randomUUID();
    const { job } = await take(takeId);
    const silent = { takeId, result: 'failed', error: 'no_answer' };
    await ok(till, 'POST', `${path}/${job.id}/result`, silent);
    if (skipped) await ok(till, 'POST', `${path}/${job.id}/skip`);
    const again = await ok(till, 'POST', `/api/docks/billing/bills/${bill.billId}/print`, {});
    expect(again.slip).toMatchObject({ state: 'waiting', copy: true });
    expect((await take()).slip.copy).toBe(true);
    expect(await take()).toBeNull();
  });

  test('an order that a device made and printed without internet does not print again', async () => {
    const shop = await restaurant();
    const { ok, till } = shop;
    const { pass } = await ok(till, 'POST', '/api/offline/start', {});
    const { day, letter, next } = await ok(till, 'POST', '/api/docks/orders/tokens/mine', {});
    const [id, more] = [randomUUID(), randomUUID()];
    const madeAt = new Date().toISOString();
    const line = (name: string) => {
      const { typed: what, ...rest } = typed(name);
      return {
        ...{ ...rest, ...what, itemId: null, categoryId: null, variantName: null },
        ...{ choices: [], parts: [], linePaise: 10_000, course: null, hold: false },
      };
    };
    const record = (kind: string, body: object, recordId: string = randomUUID()) => ({
      ...{ id: recordId, kind, madeAt, pass, body: JSON.stringify(body) },
    });
    const send = async (...records: ReturnType<typeof record>[]) => {
      const body = { tenantId: shop.tenantId, records };
      const { results } = await ok(till, 'POST', '/api/sync', body);
      expect(results.map((r: { status: string }) => r.status)).toEqual(records.map(() => 'saved'));
    };
    const token = { day, letter, number: next };
    const order = { channel: 'parcel', note: null, place: null, token, lines: [line('Idli')] };
    const taken = record('orders.order.add', order, id);
    const added = record('orders.order.add_lines', { orderId: id, lines: [line('Vada')] }, more);
    const paid = record('orders.order.mark_paid', { orderId: id, amountPaise: 20_000 });
    // What this device printed itself: one slip for each time that something was added.
    const printed = (thingId: string) =>
      record('printing.kitchen.printed', {
        ...{ thingId, partId: shop.tenantId, takeId: null, printerId: null },
      });
    await send(taken, added, paid);
    await shop.cooking(1);
    await send(printed(id), printed(more));
    await send(taken, added, paid);
    const jobs: Job[] = await shop.jobs();
    expect(jobs.map((j) => [j.thingId, j.partId, j.state]).sort()).toEqual(
      [
        [id, shop.tenantId, 'printed'],
        [more, shop.tenantId, 'printed'],
      ].sort(),
    );
  });
});

test('with Printing off, orders and bills are made as before', async () => {
  const shop = await restaurant(['orders', 'kitchen', 'billing']);
  const { id } = await shop.order(['Idli']);
  await shop.cooking(1);
  expect((await shop.bill([id])).slip).toBeNull();
  const { rows } = await withClient(cluster.url('postgres', 'data'), (c) =>
    c.query('SELECT 1 FROM dk_printing_jobs WHERE tenant_id = $1', [shop.tenantId]),
  );
  expect(rows).toEqual([]);
});
