import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { ordersDock, ordersEventConsumer } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock } from '@flicker/dock-payments';
import { createRewardsDock, rewardsConsumer } from '@flicker/dock-rewards';
import { mountDocks } from '@flicker/dock-sdk';
import { shiftsDock } from '@flicker/dock-shifts';
import { createLogger } from '@flicker/station';
import { mountCustomers } from '@flicker/station/customers';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApiEvents } from './events';

/** The real Orders, Billing, Payments, Shifts and Rewards together (T-121). */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const rewardsDock = createRewardsDock({ mayHaveCredit: () => true });
const docks = [ordersDock, billingDock, paymentsDock, shiftsDock, rewardsDock];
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
  mountCustomers(world.app, world);
  const nobody = () => undefined;
  events = createApiEvents({
    // The list of restaurants comes from here. Nothing else asks this database.
    databases: {
      control,
      data: world.dataDb,
      jobs: { withoutTenant: async () => tenants.map((id) => ({ id })) } as never,
    },
    docks,
    consumers: [ordersEventConsumer, paymentsConsumer, rewardsConsumer],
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

async function restaurant() {
  const place = await world.restaurant();
  tenants.push(place.tenantId);
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  for (const { manifest } of docks) {
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
      [place.tenantId, manifest.id],
    );
  }
  await control(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
     VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', NULL, '12345678901234')`,
    [place.tenantId, randomUUID()],
  );
  const till = await place.till('manager');
  const call = async (method: string, path: string, body?: object, id?: string) => {
    const res = await till.send(method, path, body, id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  };
  const ok = async (method: string, path: string, body?: object, id?: string) => {
    const res = await call(method, path, body, id);
    expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  };
  const tax = {
    ...{ regime: 'unregistered', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  };
  expect((await place.owner.send('POST', '/api/docks/billing/tax', tax)).status).toBe(200);
  await ok('POST', '/api/docks/rewards/points', {
    ...{ id: randomUUID(), active: true, earnPaise: 1_000, pointPaise: 50 },
    ends: { kind: 'months', months: 12 },
  });
  const customerId = randomUUID();
  await ok('POST', '/api/customers', { id: customerId, name: 'Meera' });

  /** A bill of so many rupees for one typed dish. */
  const billInput = async (
    rupees: number,
    { pick, corrects = null }: { pick?: Pick_; corrects?: object | null } = {},
  ) => {
    const known = await ok('POST', '/api/docks/billing/numbers/mine', { known: null });
    const lines = [
      {
        ...{ name: 'Thali', unitPaise: rupees * 100, taxClass: null },
        amount: { unit: 'piece', count: 1 },
      },
    ];
    const discount =
      pick === undefined ? null : { type: pick.type, value: pick.value, reason: pick.name };
    const what = { orderIds: [], lines, discount, serviceCharge: null };
    const correctsBillId = (corrects as { billId: string } | null)?.billId ?? null;
    const path = '/api/docks/billing/preview';
    const { totalPaise } = await ok('POST', path, { ...what, correctsBillId });
    return {
      ...{ id: randomUUID(), ...what, label: null, approvalId: null, corrects, totalPaise },
      ...(pick === undefined ? {} : { offer: { pickId: pick.pickId } }),
      number: {
        ...{ series: known.series, financialYear: known.financialYear },
        sequence: known.last + 1,
      },
    };
  };
  const bill = async (rupees: number, more: Parameters<typeof billInput>[1] = {}) =>
    (await ok('POST', '/api/docks/billing/bills', await billInput(rupees, more))).bill as {
      billId: string;
      totalPaise: number;
    };
  const pay = (billId: string, amountPaise: number) =>
    ok('POST', '/api/docks/payments/payments', {
      ...{ billId, method: 'cash', amountPaise, tenderedPaise: null, reference: null },
      ...{ shareIndex: null, duePaise: amountPaise, more: false },
    });
  const note = (billId: string) =>
    ok('POST', '/api/docks/rewards/visits', { id: randomUUID(), customerId, billId });
  const pickOf = async (rupees: number, what: object, more: object = {}) =>
    (
      await ok('POST', '/api/docks/rewards/picks', {
        ...{ id: randomUUID(), customerId, subtotalPaise: rupees * 100, what },
        ...more,
      })
    ).pick as Pick_;
  const guest = async () =>
    (await ok('POST', '/api/docks/rewards/guests/find', { customerId })).guest;
  const points = (count: number) =>
    vi.waitFor(async () => expect((await guest()).points).toBe(count), { timeout: 15_000 });
  return { ...place, ok, call, billInput, bill, pay, note, pickOf, guest, points };
}
interface Pick_ {
  readonly pickId: string;
  readonly name: string;
  readonly type: 'percent' | 'amount';
  readonly value: number;
}

test('a paid bill brings points, they come off the next one, and a void undoes both', async () => {
  const shop = await restaurant();
  const first = await shop.bill(1_000);
  await shop.note(first.billId);
  expect((await shop.guest()).points).toBe(0);
  await shop.pay(first.billId, first.totalPaise);
  await shop.points(100);

  const second = await shop.bill(500, { pick: await shop.pickOf(500, { points: 60 }) });
  expect(second.totalPaise).toBe(47_000);
  expect((await shop.guest()).points).toBe(40);
  await shop.pay(second.billId, second.totalPaise);
  await shop.points(87);

  const corrects = { billId: second.billId, reason: 'One dish too many', approvalId: null };
  const pick = await shop.pickOf(300, { points: 60 }, { correctsBillId: second.billId });
  const third = await shop.bill(300, { pick, corrects });
  expect(third.totalPaise).toBe(27_000);
  const path = `/api/docks/rewards/bills/${third.billId}`;
  await vi.waitFor(
    async () => {
      expect(await shop.ok('GET', path)).toMatchObject({ guest: { visits: 2 }, hasOffer: true });
    },
    { timeout: 15_000 },
  );
  await shop.ok('POST', `/api/docks/billing/bills/${third.billId}/void`, {
    ...{ reason: 'They left', approvalId: null },
  });
  await shop.points(100);
  expect((await shop.guest()).visits).toBe(1);
});

test('an offer that Rewards refuses leaves no bill and no gap in the numbers', async () => {
  const shop = await restaurant();
  const offerId = randomUUID();
  await shop.ok('POST', `/api/docks/rewards/offers/${offerId}`, {
    ...{ id: randomUUID(), kind: 'automatic', active: true, name: 'Ten', totalLimit: 1 },
    discount: { type: 'percent', value: 10 },
  });
  const [one, two] = [await shop.pickOf(100, { offerId }), await shop.pickOf(100, { offerId })];
  await shop.bill(100, { pick: one });
  const input = await shop.billInput(100, { pick: two });
  const refused = await shop.call('POST', '/api/docks/billing/bills', input);
  expect(refused.status).toBe(409);
  expect(refused.body.refusal.reason).toBe('offer_ended');
  const after = await shop.billInput(100);
  expect(after.number.sequence).toBe(input.number.sequence);
  await shop.ok('POST', '/api/docks/billing/bills', after);
});

test('credit pays a bill, goes back when the bill is less, and can be undone by hand', async () => {
  const shop = await restaurant();
  const first = await shop.bill(100);
  await shop.note(first.billId);
  const { customerId, memberId } = await shop.guest();
  const credit = async () => (await shop.guest()).creditPaise;
  await shop.ok('POST', '/api/docks/rewards/credit', {
    ...{ id: randomUUID(), customerId, amountPaise: 100_000, method: 'cash' },
  });
  const pay = async (billId: string, amountPaise: number, duePaise: number) => {
    const id = randomUUID();
    const body = { id, amountPaise, bill: { billId, duePaise } };
    await shop.ok('POST', `/api/docks/rewards/guests/${memberId}/credit/use`, body);
    return id;
  };
  const money = async (billId: string) =>
    (await shop.ok('GET', `/api/docks/payments/bills/${billId}`)).bill;

  const second = await shop.bill(500);
  await shop.note(second.billId);
  await pay(second.billId, 30_000, 50_000);
  await shop.pay(second.billId, 20_000);
  expect(await money(second.billId)).toMatchObject({ duePaise: 0, accountPaise: 30_000 });
  // It counts as paid, so it brings points.
  await shop.points(50);

  // Corrected to less than the cash that came: all the credit goes back, and the rest as money.
  const corrects = { billId: second.billId, reason: 'One dish too many', approvalId: null };
  const third = await shop.bill(150, { corrects });
  await vi.waitFor(async () => expect(await credit()).toBe(100_000), { timeout: 15_000 });
  expect(await money(third.billId)).toMatchObject({ accountPaise: 0, overPaise: 5_000 });

  const used = await pay(first.billId, 10_000, 10_000);
  await shop.points(25);
  await shop.ok('POST', `/api/docks/rewards/credit/${used}/undo`, { id: randomUUID() });
  expect(await credit()).toBe(100_000);
  expect(await money(first.billId)).toMatchObject({ duePaise: 10_000, accountPaise: 0 });
  const day = await shop.ok('GET', `/api/docks/payments/payments`);
  expect(day.total).toBe(1);
});

test('credit that is undone at another device leaves the drawer where its cash was counted', async () => {
  const shop = await restaurant();
  const office = await shop.till('manager', 'Office');
  await shop.ok('POST', '/api/docks/shifts/shifts', { openingPaise: 50_000 }, randomUUID());
  const drawer = async () => {
    const { shift, holders } = await shop.ok('GET', '/api/docks/shifts/now');
    expect(holders).toEqual([]);
    return shift.sums.expectedPaise;
  };
  const { billId } = await shop.bill(100);
  await shop.note(billId);
  const { customerId, memberId } = await shop.guest();
  const undo = async (rowId: string) => {
    const path = `/api/docks/rewards/credit/${rowId}/undo`;
    expect((await office.send('POST', path, { id: randomUUID() })).status).toBe(200);
  };

  const [soldId, outId] = [randomUUID(), randomUUID()];
  const sold = { id: soldId, customerId, amountPaise: 30_000, method: 'cash' };
  await shop.ok('POST', '/api/docks/rewards/credit', sold);
  await shop.ok('POST', '/api/docks/rewards/credit', sold);
  expect(await drawer()).toBe(80_000);
  await shop.ok('POST', `/api/docks/rewards/guests/${memberId}/credit/pay-out`, {
    ...{ id: outId, amountPaise: 12_000, method: 'cash' },
  });
  expect(await drawer()).toBe(68_000);

  await undo(outId);
  expect(await drawer()).toBe(80_000);
  await undo(soldId);
  expect(await drawer()).toBe(50_000);
  expect((await shop.guest()).creditPaise).toBe(0);
});
