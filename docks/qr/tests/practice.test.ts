import { randomUUID } from 'node:crypto';
import { withClient } from '@flicker/db/testing';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { createQrDock } from '../api/index';
import { qrWorld } from './world';

/** Practice orders by QR (T-087): the same way as a guest's, marked, and never counted. */
vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();
type On = NonNullable<Parameters<typeof world.restaurant>[0]>;
type Shop = Awaited<ReturnType<typeof world.restaurant>>;

const dosa = () => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
});

async function open(on: On) {
  const shop = await world.restaurant(on);
  const practice = await shop.owner.ok('POST', '/practice', {});
  const phone = await world.phone().openVisit(practice.code.code);
  const send = async (): Promise<string> => {
    await phone.ok('POST', '/cart/items', { item: dosa() });
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId });
    return orderId;
  };
  return { shop, place: practice.place, code: practice.code.code as string, phone, send };
}

const steps = async (shop: Shop) =>
  world.db().withTenant({ tenantId: shop.tenantId }, async (tx) => {
    const session = { tenantId: shop.tenantId };
    return (await createQrDock().setup?.steps({ tx, session, states: {} })) ?? [];
  });
const step = async (shop: Shop, screen: string) =>
  (await steps(shop)).find((s) => s.screen === screen);

describe.each([
  { with: 'nothing else', on: ['menu'] as On },
  { with: 'Orders and Kitchen', on: ['menu', 'orders', 'kitchen'] as On },
  { with: 'Kitchen', on: ['menu', 'kitchen'] as On },
  { with: 'Tables', on: ['menu', 'tables'] as On },
  { with: 'Tables and Orders', on: ['menu', 'tables', 'orders'] as On },
])('with $with', ({ on }) => {
  test('a practice order is sent, accepted and marked for staff and on the phone', async () => {
    const { shop, place, phone, send, code } = await open(on);
    expect(place).toEqual(
      on.includes('tables')
        ? { placeId: sampleTables.p1, name: 'Practice 1', source: 'tables' }
        : { placeId: place.placeId, name: 'Practice', source: 'local' },
    );
    expect((await phone.ok('GET', '/state')).practice).toBe(true);
    if (!on.includes('tables')) {
      expect((await world.phone().readPublic(code)).body.practice).toBe(true);
    }
    const orderId = await send();
    const waiter = await shop.till('waiter');
    const { orders } = await waiter.ok('GET', '/orders');
    expect(orders).toMatchObject([{ orderId, practice: true, status: 'waiting' }]);
    expect(await step(shop, 'places/practice')).toMatchObject({ done: false });

    const { order } = await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    expect(order).toMatchObject({ practice: true, status: 'accepted' });
    expect((await phone.ok('GET', '/state')).orders).toMatchObject([
      { orderId, practice: true, status: 'accepted' },
    ]);
    if (on.includes('orders')) {
      const seen = await world.orders.calls.readOrder({ orderId });
      expect(seen).toMatchObject({ ok: true, value: { practice: true } });
    } else if (on.includes('kitchen')) {
      expect(world.kitchen.asked).toContainEqual({
        call: 'takeTicket',
        input: expect.objectContaining({ orderId, practice: true }),
      });
    }
    const log = await world.superuser<{ action: string }>(
      `SELECT action FROM activity_log WHERE record_id = $1`,
      [orderId],
    );
    expect(log).toEqual([{ action: 'qr.practice_order_accepted' }]);
    expect(await step(shop, 'places/practice')).toMatchObject({ done: true, needsOrdering: true });
  });
});

test('a second order that needs no yes from staff is practice too', async () => {
  const { shop, phone, send } = await open(['menu', 'orders']);
  await shop.setting('acceptMode', 'first_order');
  const waiter = await shop.till('waiter');
  await waiter.ok('POST', `/orders/${await send()}/accept`, {});
  const second = await send();
  const { orders } = await phone.ok('GET', '/state');
  expect(orders.find((o: { orderId: string }) => o.orderId === second)).toMatchObject({
    ...{ practice: true, status: 'accepted', autoAccepted: true },
  });
  const seen = await world.orders.calls.readOrder({ orderId: second });
  expect(seen).toMatchObject({ value: { practice: true } });
});

test('an order read from the phone without internet is practice too', async () => {
  const { shop, phone, code } = await open(['menu']);
  const waiter = await shop.till('waiter');
  const id = randomUUID();
  const items = [{ ...dosa(), name: 'Dosa' }];
  const scanned = { code, visitId: phone.visitId, note: null, placeName: 'Practice', items };
  await shop.scan(waiter.staffId, scanned, { id });
  expect((await waiter.ok('GET', '/orders')).orders).toMatchObject([
    { orderId: id, practice: true },
  ]);
});

test('an order from a real code beside it is not practice', async () => {
  const { shop, send } = await open(['menu']);
  await send();
  const real = await shop.createPlace('table', 'T1');
  const guest = await world.phone().openVisit(real.code);
  await guest.ok('POST', '/cart/items', { item: dosa() });
  const orderId = randomUUID();
  await guest.ok('POST', '/cart/send', { orderId });
  const state = await guest.ok('GET', '/state');
  expect(state.practice).toBe(false);
  expect(state.orders).toMatchObject([{ orderId, practice: false }]);
});

test('the answers of guests are counted without those to practice orders', async () => {
  const { shop, send } = await open(['menu']);
  const waiter = await shop.till('waiter');
  const orderId = await send();
  await waiter.ok('POST', `/orders/${orderId}/changes`, {
    ...{ id: randomUUID(), kind: 'edit', confirmedAtTable: true },
    items: [{ ...dosa(), amount: { unit: 'piece', count: 2 } }],
  });
  expect(await shop.owner.ok('GET', '/changes/summary?days=7')).toMatchObject({
    confirmedAtTable: 0,
  });
});

describe('the practice code', () => {
  test('stays the same, keeps its name, and is not one printed for guests', async () => {
    const { shop, place, code } = await open(['menu']);
    const again = await shop.owner.ok('POST', '/practice', {});
    expect([again.place, again.code.code]).toEqual([place, code]);
    const rename = await shop.owner.call('PATCH', `/places/${place.placeId}`, { name: 'T1' });
    expect(rename.status).toBe(409);
    expect(await step(shop, 'places')).toMatchObject({ done: false });
    await shop.createPlace('table', 'T1');
    expect(await step(shop, 'places')).toMatchObject({ done: true, detail: '1 code made' });
    const { places } = await shop.owner.ok('GET', '/places');
    expect(places.map((p: { practice: boolean }) => p.practice).sort()).toEqual([false, true]);
  });

  test('of a practice table is not counted, whoever asked for it', async () => {
    const { shop } = await open(['menu', 'tables']);
    const second = await shop.owner.ok('POST', '/practice', { tableId: sampleTables.p2 });
    expect(second.place.name).toBe('Practice 2');
    // A real table's id does not turn it into one.
    const real = await shop.owner.ok('POST', '/practice', { tableId: sampleTables.t1 });
    expect(real.place.name).toBe('Practice 1');
    await shop.owner.ok('POST', '/places/codes', { placeIds: [sampleTables.p2] });
    expect(await step(shop, 'places')).toMatchObject({ done: false });
    await shop.owner.ok('POST', '/places/codes', { placeIds: [sampleTables.t1] });
    expect(await step(shop, 'places')).toMatchObject({ detail: '1 code made' });
  });

  test('is put away like any place, and the next one is new', async () => {
    const { shop, place, code } = await open(['menu']);
    await shop.owner.ok('POST', `/places/${place.placeId}/archive`, { confirm: true });
    expect((await world.phone().readPublic(code)).status).toBe(404);
    const next = await shop.owner.ok('POST', '/practice', {});
    expect(next.place.placeId).not.toBe(place.placeId);
  });

  test('is one for each restaurant, also when two ask at once', async () => {
    const shop = await world.restaurant(['menu']);
    const all = await Promise.all([1, 2, 3].map(() => shop.owner.ok('POST', '/practice', {})));
    expect(new Set(all.map((a) => a.code.code)).size).toBe(1);
  });

  test('is only for managers, and another restaurant cannot see or use it', async () => {
    const { shop, place, send } = await open(['menu']);
    const orderId = await send();
    expect((await (await shop.till('waiter')).call('POST', '/practice', {})).status).toBe(403);
    const other = await world.restaurant(['menu']);
    expect((await other.owner.ok('GET', '/places')).places).toEqual([]);
    expect((await other.owner.ok('GET', '/orders')).orders).toEqual([]);
    expect((await other.owner.call('POST', `/orders/${orderId}/accept`, {})).status).toBe(404);
    const away = await other.owner.call('POST', `/places/${place.placeId}/archive`, {});
    expect(away.status).toBe(404);
    const theirs = await other.owner.ok('POST', '/practice', {});
    expect(theirs.place.placeId).not.toBe(place.placeId);
  });

  test('has no step where table orders go to WhatsApp', async () => {
    const shop = await world.restaurant(['menu']);
    expect(await step(shop, 'places/practice')).toBeDefined();
    await shop.setting('tableOrdersOnWhatsapp', true);
    expect(await step(shop, 'places/practice')).toBeUndefined();
  });
});

test('the mark of an order never changes', async () => {
  const { shop, place, send } = await open(['menu']);
  const orderId = await send();
  for (const [table, id] of [
    ['dk_qr_orders', orderId],
    ['dk_qr_places', place.placeId],
  ]) {
    await expect(
      withClient(world.cluster.url('flicker_app', 'data'), async (c) => {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
        await c.query(`UPDATE ${table} SET practice = false WHERE id = $1`, [id]);
      }),
    ).rejects.toMatchObject({ code: '23514' });
  }
});
