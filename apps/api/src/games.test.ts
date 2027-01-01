import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { ordersDock, ordersEventConsumer } from '@flicker/dock-orders';
import { paymentsConsumer, paymentsDock } from '@flicker/dock-payments';
import { gamesConsumer, gamesDock } from '@flicker/dock-games';
import { mountDocks } from '@flicker/dock-sdk';
import { createLogger } from '@flicker/station';
import { mountCustomers } from '@flicker/station/customers';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApiEvents } from './events';

/** The real Orders, Billing, Payments and Games together (T-123). */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [ordersDock, billingDock, paymentsDock, gamesDock];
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
    consumers: [ordersEventConsumer, paymentsConsumer, gamesConsumer],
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
  const game = { id: randomUUID(), gameId: randomUUID(), kind: 'scratch', active: true };
  await ok('POST', '/api/docks/games/games', {
    ...{ ...game, budgetPaise: 100_000, prizeDays: 30 },
    prizes: [{ id: randomUUID(), name: 'A free tea', costPaise: 2_000, chance: 1000 }],
  });

  /** A bill of so many rupees for one typed dish. */
  const bill = async (rupees: number, corrects: object | null = null) => {
    const known = await ok('POST', '/api/docks/billing/numbers/mine', { known: null });
    const dish = { name: 'Thali', unitPaise: rupees * 100, taxClass: null };
    const what = {
      ...{ orderIds: [], discount: null, serviceCharge: null },
      lines: [{ ...dish, amount: { unit: 'piece', count: 1 } }],
    };
    const correctsBillId = (corrects as { billId: string } | null)?.billId ?? null;
    const path = '/api/docks/billing/preview';
    const { totalPaise } = await ok('POST', path, { ...what, correctsBillId });
    const made = await ok('POST', '/api/docks/billing/bills', {
      ...{ id: randomUUID(), ...what, label: null, approvalId: null, corrects, totalPaise },
      number: {
        ...{ series: known.series, financialYear: known.financialYear },
        sequence: known.last + 1,
      },
    });
    return made.bill as { billId: string; totalPaise: number };
  };
  const pay = (billId: string, amountPaise: number) =>
    ok('POST', '/api/docks/payments/payments', {
      ...{ billId, method: 'cash', amountPaise, tenderedPaise: null, reference: null },
      ...{ shareIndex: null, duePaise: amountPaise, more: false },
    });
  const cardBody = (billId: string) => ({ id: randomUUID(), bill: { billId } });
  const card = async (billId: string): Promise<string> =>
    (await ok('POST', '/api/docks/games/cards', cardBody(billId))).card.code;
  const prize = async (code: string) =>
    (await ok('POST', '/api/docks/games/find', { card: code })).card.prize;
  return { ok, call, bill, pay, cardBody, card, prize };
}

test('a paid bill brings one card, a correction keeps it, and a void takes the prize back', async () => {
  const shop = await restaurant();
  const first = await shop.bill(1_000);
  const early = await shop.call('POST', '/api/docks/games/cards', shop.cardBody(first.billId));
  expect(early.body.refusal.reason).toBe('bill_not_paid');
  await shop.pay(first.billId, first.totalPaise);
  const code = await shop.card(first.billId);
  expect(await shop.prize(code)).toMatchObject({ name: 'A free tea', state: 'open' });

  const corrects = { billId: first.billId, reason: 'One dish too many', approvalId: null };
  const second = await shop.bill(800, corrects);
  expect(await shop.card(second.billId)).toBe(code);
  expect((await shop.prize(code)).state).toBe('open');

  await shop.ok('POST', `/api/docks/billing/bills/${second.billId}/void`, {
    ...{ reason: 'They left', approvalId: null },
  });
  await vi.waitFor(async () => expect((await shop.prize(code)).state).toBe('gone'), {
    timeout: 15_000,
  });
});
