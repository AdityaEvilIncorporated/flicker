import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { cateringDock } from '@flicker/dock-catering';
import { paymentsDock } from '@flicker/dock-payments';
import { mountDocks } from '@flicker/dock-sdk';
import { shiftsDock } from '@flicker/dock-shifts';
import { mountCustomers } from '@flicker/station/customers';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

/** The real Billing, Payments, Shifts and Catering together (T-134). */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [billingDock, paymentsDock, shiftsDock, cateringDock];
let world: ReturnType<typeof createTestRestaurants>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const diners = createDinerService({
    databases: world.databases,
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  diners.mount(world.app, { openDocks: async () => ['catering'] });
  mountDocks(world.app, docks, {
    diners,
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
  mountCustomers(world.app, world);
});
afterAll(() => world.close());

const inDays = (days: number) =>
  new Date(Date.now() + 5.5 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

async function restaurant() {
  const place = await world.restaurant();
  const { tenantId } = place;
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  for (const { manifest } of docks) {
    await control(
      'INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)',
      [tenantId, manifest.id],
    );
  }
  const start = '08ABCDE1234F1Z';
  await control(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
     VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
    [tenantId, randomUUID(), start + gstinCheckDigit(start)],
  );
  const asker =
    (from: Pick<typeof place.owner, 'send'>) =>
    async (path: string, body?: object, id: string = randomUUID()) => {
      const to = path.startsWith('/api/') ? path : `/api/docks/${path}`;
      const res = await from.send(body === undefined ? 'GET' : 'POST', to, body, id);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
  const [till, office] = [await place.till('manager'), await place.till('manager', 'Office')];
  return { ask: asker(till), office: asker(office), owner: asker(place.owner) };
}
type Shop = Awaited<ReturnType<typeof restaurant>>;

async function addEvent(shop: Shop, taxClass: string) {
  const [id, versionId, customerId] = [randomUUID(), randomUUID(), randomUUID()];
  await shop.ask('/api/customers', { id: customerId, name: 'Made Up Guest' }, customerId);
  const event = {
    ...{ id, versionId, customerId, title: 'Lunch', place: 'Lotus Hall', day: inDays(20) },
    ...{ minute: 780, guests: 100, terms: null, validUntil: inDays(5), taxClass },
    lines: [{ name: 'Veg meal', note: null, count: null, unitPaise: 40_000 }],
  };
  return { id, versionId, answer: await shop.ask('catering/events', event, id) };
}

/** Sent, and agreed to on the customer's page. */
async function booked(shop: Shop) {
  const { id, versionId } = await addEvent(shop, 'exempt');
  const at = `catering/events/${id}`;
  const sent = await shop.ask(`${at}/send`, { versionId, seen: { number: 1, revision: 1 } });
  expect(sent.status).toBe(200);
  const { body: link } = await shop.ask(`${at}/link`, {});
  const headers = { origin: 'https://app.flicker.example.com', 'content-type': 'application/json' };
  const post = (path: string, body: object, more: object = {}, id: string = randomUUID()) =>
    world.app.request(path, {
      ...{ method: 'POST', body: JSON.stringify(body) },
      headers: { ...headers, 'x-record-id': id, ...more },
    });
  const begun = await post('/api/visits', { code: link.place });
  const { visitId } = (await begun.json()) as { visitId: string };
  const answerId = randomUUID();
  const agreed = await post(
    `/api/visits/${visitId}/docks/catering/agree`,
    { id: answerId, event: link.event, name: 'Made Up Guest', versionId },
    { cookie: (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
    answerId,
  );
  expect(agreed.status).toBe(200);
  return at;
}

test('a cash advance is in the drawer where it was noted, and a mistake leaves that one again', async () => {
  const shop = await restaurant();
  const at = await booked(shop);
  await shop.ask('shifts/shifts', { openingPaise: 50_000 });
  const drawer = async () => (await shop.ask('shifts/now')).body.shift.sums.expectedPaise as number;
  const note = async (kind: string, amountPaise: number, more: object = {}) => {
    const entry = { id: randomUUID(), kind, amountPaise, way: 'cash', day: inDays(0), ...more };
    expect((await shop.ask(`${at}/payments`, entry, entry.id)).status).toBe(200);
    expect((await shop.ask(`${at}/payments`, entry, entry.id)).status).toBe(200);
    return entry.id;
  };
  // At another device than where it was noted.
  const undo = async (entry: string) => {
    const body = { id: randomUUID(), reason: 'wrong_amount' };
    const res = await shop.office(`${at}/payments/${entry}/undo`, body, body.id);
    expect(res.status).toBe(200);
  };
  await note('payment', 30_000, { way: 'upi' });
  const yesterday = await note('payment', 20_000, { day: inDays(-1) });
  await undo(yesterday);
  expect(await drawer()).toBe(50_000);
  const advance = await note('payment', 2_000_000);
  expect(await drawer()).toBe(2_050_000);
  const back = await note('refund', 500_000);
  expect(await drawer()).toBe(1_550_000);
  await undo(back);
  expect(await drawer()).toBe(2_050_000);
  await undo(advance);
  expect(await drawer()).toBe(50_000);
  expect((await shop.ask('shifts/now')).body.holders).toEqual([]);
  // It is no payment for a bill, so no sum of sales has it.
  const sales = await shop.ask(`payments/day?day=${inDays(0)}`);
  expect(JSON.stringify(sales.body)).not.toContain('2000000');
});

test('Billing tells Catering that no GST may be charged under the composition scheme', async () => {
  const shop = await restaurant();
  const tax = async () => (await shop.ask('catering/form')).body.tax as string;
  const rules = {
    ...{ typedTaxClass: 'gst_5', roundToRupee: true, discountLimitPercent: 10 },
    serviceCharge: null,
  };
  expect(await tax()).toBe('unknown');
  expect((await shop.owner('billing/tax', { ...rules, regime: 'regular' })).status).toBe(200);
  expect(await tax()).toBe('regular');
  expect((await addEvent(shop, 'gst_5')).answer.status).toBe(200);
  expect((await shop.owner('billing/tax', { ...rules, regime: 'composition' })).status).toBe(200);
  expect(await tax()).toBe('composition');
  const { answer } = await addEvent(shop, 'gst_5');
  expect([answer.status, answer.body]).toEqual([409, { refusal: { reason: 'composition' } }]);
  expect((await addEvent(shop, 'exempt')).answer.status).toBe(200);
});
