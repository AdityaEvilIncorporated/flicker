import { randomUUID } from 'node:crypto';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { withNotices, type VisitNotice } from '@flicker/station/live';
import { describe, expect, test, vi } from 'vitest';
import { MENU_NOTICE } from '../menu-notice';
import { qrWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();
const { t1, t2 } = sampleTables;

const dosa = () => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
});

type Shop = Awaited<ReturnType<typeof world.restaurant>>;
type Phone = Awaited<ReturnType<ReturnType<Shop['phone']>['openVisit']>>;

async function floor(on: Parameters<typeof world.restaurant>[0] = ['menu', 'tables', 'orders']) {
  const shop = await world.restaurant(on);
  const waiter = await shop.till('waiter');
  const { codes } = await shop.owner.ok('POST', '/places/codes', { placeIds: [t1, t2] });
  const codeOf = (tableId: string): string =>
    codes.find((c: { placeId: string }) => c.placeId === tableId).code;
  const scan = (tableId: string) => shop.phone().openVisit(codeOf(tableId));
  const seat = async (tableId: string) => {
    const sittingId = randomUUID();
    await world.tables.calls.openSitting({ changeId: randomUUID(), sittingId, tableId });
    return sittingId;
  };
  const order = async (phone: Phone) => {
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa() });
    await phone.ok('POST', '/cart/send', { orderId });
    return orderId;
  };
  const read = async (orderId: string) => (await waiter.ok('GET', `/orders/${orderId}`)).order;
  return { shop, waiter, codes, scan, seat, order, read };
}

const at = async (tableId: string) => {
  const answer = await world.tables.calls.readSitting({ by: { kind: 'table', tableId } });
  return answer.ok ? (answer.value.sitting?.sittingId ?? null) : undefined;
};
const placeInOrders = async (orderId: string) => {
  const answer = await world.orders.calls.readOrder({ orderId });
  return answer.ok ? answer.value.place : undefined;
};

describe('an order sent before the waiter seats the party', () => {
  test('follows them when they are seated, move, and it is accepted', async () => {
    const { shop, waiter, scan, seat, order, read } = await floor();
    const phone = await scan(t1);
    const orderId = await order(phone);
    expect(await read(orderId)).toMatchObject({ sittingId: null, placeId: t1, placeName: 'T1' });

    const party = await seat(t1);
    await shop.deliver('tables.sitting.started', party);
    expect(await read(orderId)).toMatchObject({ sittingId: party, placeId: t1, placeName: 'T1' });

    world.tables.move(party, t2, [phone.visitId]);
    await shop.deliver('tables.sitting.moved', party);
    expect(await read(orderId)).toMatchObject({ sittingId: party, placeId: t2, placeName: 'T2' });

    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    expect(await placeInOrders(orderId)).toMatchObject({ sittingId: party, placeId: t2 });
    expect(await at(t1)).toBeNull();
  });

  test('finds them without any message, also when others sit at the old table', async () => {
    const { shop, waiter, scan, seat, order, read } = await floor();
    const phone = await scan(t1);
    const first = await order(phone);
    const second = await order(phone);
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);
    const next = await seat(t1);

    // The next guests' message comes first and takes nothing that is not theirs.
    await shop.deliver('tables.sitting.started', next);
    expect(await read(first)).toMatchObject({ sittingId: null });
    await waiter.ok('POST', `/orders/${first}/accept`, {});
    expect(await placeInOrders(first)).toMatchObject({ sittingId: party, placeId: t2, name: 'T2' });

    await shop.deliver('tables.sitting.started', party);
    expect(await read(second)).toMatchObject({ sittingId: party, placeId: t2, placeName: 'T2' });
  });

  test('is seen and can be withdrawn by its phone after the move, and by nobody new', async () => {
    const { shop, scan, seat, order } = await floor();
    const phone = await scan(t1);
    const orderId = await order(phone);
    await phone.ok('POST', '/cart/items', { item: dosa() });
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);

    const stranger = await scan(t1);
    // Until Tables says so by message, a new phone at the old table cannot know they left. After it:
    await shop.deliver('tables.sitting.started', party);
    expect((await stranger.ok('GET', '/orders')).orders).toEqual([]);
    expect((await stranger.call('POST', `/orders/${orderId}/withdraw`, {})).status).toBe(404);

    // The old cart goes with the party on their next tap. New guests start with an empty one.
    const kept = await phone.ok('POST', '/cart/items', { item: dosa() });
    expect(kept.cart).toMatchObject({ sittingId: party, placeName: 'T2' });
    expect(kept.cart.items).toHaveLength(2);
    expect((await stranger.ok('GET', '/cart')).cart.items).toEqual([]);

    await phone.ok('POST', `/orders/${orderId}/withdraw`, {});
  });

  test('is refused once its phone has left, and never reaches the next guests', async () => {
    const { shop, waiter, codes, scan, seat, order, read } = await floor();
    const phone = await scan(t1);
    const orderId = await order(phone);
    const code = codes.find((c: { placeId: string }) => c.placeId === t1);
    await shop.owner.ok('POST', `/places/${t1}/code/replace`, { codeId: code.id });
    const next = await seat(t1);
    await shop.deliver('tables.sitting.started', next);
    expect(await read(orderId)).toMatchObject({ sittingId: null, status: 'waiting' });
    const refused = await waiter.call('POST', `/orders/${orderId}/accept`, {});
    expect([refused.status, refused.body.reason]).toEqual([409, 'table_closed']);
    expect(await placeInOrders(orderId)).toBeUndefined();

    world.tables.free(next);
    await shop.deliver('tables.sitting.ended', next);
    expect(await read(orderId)).toMatchObject({ status: 'rejected', rejectReason: 'table_freed' });
  });

  test('stays when another party leaves, and opens their sitting when accepted', async () => {
    const { shop, waiter, scan, seat, order, read } = await floor();
    const other = await seat(t2);
    const orderId = await order(await scan(t1));
    world.tables.free(other);
    await shop.deliver('tables.sitting.ended', other);
    expect(await read(orderId)).toMatchObject({ status: 'waiting' });
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    expect(await at(t1)).toBe((await read(orderId)).sittingId);
  });
});

describe('a cart filled before the waiter seats the party', () => {
  const dishes = async (phone: Phone) => (await phone.ok('GET', '/cart')).cart.items.length;
  const add = (phone: Phone) => phone.ok('POST', '/cart/items', { item: dosa() });

  test('follows them when the messages come after they moved', async () => {
    const { shop, scan, seat } = await floor();
    const phone = await scan(t1);
    await add(phone);
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);
    // The next guests already look at the cart, and add to it.
    const next = await seat(t1);
    const stranger = await scan(t1);
    await shop.deliver('tables.sitting.started', party);
    await shop.deliver('tables.sitting.moved', party);
    await shop.deliver('tables.sitting.started', next);
    expect([await dishes(phone), await dishes(stranger)]).toEqual([1, 0]);
  });

  test('gives each dish to the party of the phone that added it', async () => {
    const { shop, scan, seat } = await floor();
    const [phone, stranger] = [await scan(t1), await scan(t1)];
    await add(phone);
    await add(stranger);
    await add(stranger);
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);
    await shop.deliver('tables.sitting.started', party);
    expect([await dishes(phone), await dishes(stranger)]).toEqual([1, 2]);
  });

  test('a moved phone reading or adding before the sitting event never sees or takes another guest’s dishes', async () => {
    const { scan, seat } = await floor();
    const [phone, stranger] = [await scan(t1), await scan(t1)];
    await add(phone);
    await add(stranger);
    await add(stranger);
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);
    // Reading before tables.sitting.started delivers shows only the moved phone's own dish.
    expect(await dishes(phone)).toBe(1);
    // Writing splits only the moved phone's dish into the moved sitting.
    await add(phone);
    expect([await dishes(phone), await dishes(stranger)]).toEqual([2, 2]);
  });

  test('new guests waiting at an old table do not fill a moved party’s waiting limit', async () => {
    const { shop, scan, seat, order } = await floor();
    await shop.setting('maxWaitingPerPlace', 1);
    const phone = await scan(t1);
    const stranger = await scan(t1);
    const party = await seat(t1);
    world.tables.move(party, t2, [phone.visitId]);
    // Stranger sends an unseated order at the old table t1.
    await order(stranger);
    // Moved phone at t2 is still allowed to send its own order.
    await expect(order(phone)).resolves.toMatch(/^[0-9a-f-]{36}$/);
  });

  test('is joined with that of their other table, before and after they have one', async () => {
    const { shop, scan, seat, read } = await floor();
    const [one, two] = [await scan(t1), await scan(t2)];
    await add(one);
    await add(two);
    const [first, second] = [await seat(t1), await seat(t2)];
    world.tables.merge(first, second);
    await shop.deliver('tables.sitting.started', second);
    await shop.deliver('tables.sitting.merged', first);
    expect([await dishes(one), await dishes(two)]).toEqual([2, 2]);
    const orderId = randomUUID();
    await two.ok('POST', '/cart/send', { orderId });
    expect((await read(orderId)).lines).toHaveLength(2);
  });
});

test.each(['code replaced', 'visit over'])(
  'what phones that have left sent is not the next guests’ (%s)',
  async (how) => {
    const { shop, codes, scan, seat, order } = await floor();
    const phone = await scan(t1);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await order(phone));
    await phone.ok('POST', '/cart/items', { item: dosa() });
    let next: Phone;
    if (how === 'code replaced') {
      const { id } = codes.find((c: { placeId: string }) => c.placeId === t1);
      const { code } = await shop.owner.ok('POST', `/places/${t1}/code/replace`, { codeId: id });
      next = await shop.phone().openVisit(code.code);
      expect((await next.ok('GET', '/cart')).cart.items).toEqual([]);
    } else {
      await world.superuser(
        `UPDATE dk_qr_orders SET sent_at = now() - interval '20 hours' WHERE tenant_id = $1`,
        [shop.tenantId],
      );
      next = await scan(t1);
    }
    await shop.deliver('tables.sitting.started', await seat(t1));
    expect((await next.ok('GET', '/orders')).orders).toEqual([]);
    expect((await next.call('POST', `/orders/${ids[0]}/withdraw`, {})).status).toBe(404);
    const mine = await order(next);
    const { orders } = await next.ok('GET', '/orders');
    expect(orders.map((o: { orderId: string }) => o.orderId)).toEqual([mine]);
    expect(orders[0]).not.toHaveProperty('acceptedByStaffId');
  },
);

test('after a move, an order that needs no accepting goes to the new table', async () => {
  const { shop, waiter, scan, seat, order, read } = await floor();
  await shop.setting('acceptMode', 'first_order');
  const party = await seat(t1);
  const phone = await scan(t1);
  await waiter.ok('POST', `/orders/${await order(phone)}/accept`, {});
  world.tables.move(party, t2, [phone.visitId]);
  const orderId = await order(phone);
  expect(await read(orderId)).toMatchObject({ autoAccepted: true, placeId: t2, placeName: 'T2' });
  expect(await placeInOrders(orderId)).toMatchObject({ sittingId: party, placeId: t2 });
});

test('a cart left hours ago at a table is not the next guests’', async () => {
  const { shop, scan } = await floor();
  await (await scan(t1)).ok('POST', '/cart/items', { item: dosa() });
  await world.superuser(
    `UPDATE dk_qr_carts SET updated_at = now() - interval '3 hours' WHERE tenant_id = $1`,
    [shop.tenantId],
  );
  const next = await scan(t1);
  expect((await next.ok('GET', '/cart')).cart.items).toEqual([]);
  expect((await next.ok('POST', '/cart/items', { item: dosa() })).cart.items).toHaveLength(1);
});

test('a cart holds as much as one order', async () => {
  const { shop, scan } = await floor();
  const phone = await scan(t1);
  const { cart } = await phone.ok('POST', '/cart/items', { item: dosa() });
  await world.superuser(
    `INSERT INTO dk_qr_cart_items (tenant_id, id, cart_id, item_id, amount, added_by_visit_id)
     SELECT $1, gen_random_uuid(), $2, $3, '{"unit":"piece","count":1}', $4 FROM generate_series(1, 199)`,
    [shop.tenantId, cart.cartId, sample.dosa, phone.visitId],
  );
  const refused = await phone.call('POST', '/cart/items', { item: dosa() });
  expect([refused.status, refused.body.reason]).toEqual([409, 'cart_full']);
  expect((await phone.call('POST', '/cart/send', { orderId: randomUUID() })).status).toBe(201);
});

test('an order kept here goes to the kitchen, and cancelling it needs a manager', async () => {
  const { shop, waiter, scan, order, read } = await floor(['menu', 'tables', 'kitchen']);
  const orderId = await order(await scan(t1));
  await waiter.ok('POST', `/orders/${orderId}/accept`, {});
  const states = async () => {
    const answer = await world.kitchen.calls.readItemStates({ orderIds: [orderId] });
    return answer.ok ? answer.value.items.map((i) => i.state) : [];
  };
  expect(await states()).toEqual(['new']);

  const path = `/orders/${orderId}/stage`;
  expect((await waiter.call('PATCH', path, { stage: 'cancelled' })).status).toBe(400);
  const cancel = { stage: 'cancelled', reason: 'Too slow' };
  expect((await waiter.call('PATCH', path, cancel)).body.error.code).toBe('APPROVAL_REQUIRED');
  const approvalId = await shop.approve(waiter, 'orders.cancel_accepted', orderId, 12_000);
  await waiter.ok('PATCH', path, { ...cancel, approvalId });
  expect(await read(orderId)).toMatchObject({ stage: 'cancelled' });
  expect(await states()).toEqual(['cancelled']);
  expect((await waiter.call('POST', `/orders/${orderId}/mark-paid`, {})).status).toBe(409);
});

test('an order kept here opens again when the cook takes back what was served', async () => {
  const { shop, waiter, scan, order, read, seat } = await floor(['menu', 'tables', 'kitchen']);
  await seat(t1);
  const phone = await scan(t1);
  const on = { qr: 'on', tables: 'on', kitchen: 'on' } as const;
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const recalled = (id: string, at: Date) => shop.deliver('kitchen.order.recalled', id, on, at);
  const served = async () => {
    const orderId = await order(phone);
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    await waiter.ok('PATCH', `/orders/${orderId}/stage`, { stage: 'served' });
    for (const { lineId } of (await read(orderId)).lines) world.kitchen.setState(lineId, 'ready');
    return orderId;
  };
  const orderId = await served();
  await shop.deliver('kitchen.order.items_changed', orderId, on, later(1));
  // Tapped before the waiter said that it was served.
  await recalled(orderId, later(-5));
  expect(await read(orderId)).toMatchObject({ stage: 'served' });
  const other = await world.restaurant(['menu', 'tables', 'kitchen']);
  await other.deliver('kitchen.order.recalled', orderId, on, later(1));
  expect(await read(orderId)).toMatchObject({ stage: 'served' });
  for (let i = 0; i < 2; i++) await recalled(orderId, later(1));
  expect(await read(orderId)).toMatchObject({ stage: 'ready' });

  const paid = await served();
  await waiter.ok('POST', `/orders/${paid}/mark-paid`, {});
  await recalled(paid, later(1));
  expect(await read(paid)).toMatchObject({ stage: 'served', markedPaid: true });
});

test('an order kept here keeps its place in the kitchen up to date when the party moves', async () => {
  const { shop, waiter, scan, seat, order } = await floor(['menu', 'tables', 'kitchen']);
  const party = await seat(t1);
  const phone = await scan(t1);
  const taken = await order(phone);
  const waiting = await order(phone);
  await waiter.ok('POST', `/orders/${taken}/accept`, {});
  expect(world.kitchen.labelOf(taken)).toBe('T1');

  world.tables.move(party, t2, [phone.visitId]);
  await shop.deliver('tables.sitting.moved', party, { qr: 'on', tables: 'on', kitchen: 'on' });
  expect(world.kitchen.labelOf(taken)).toBe('T2');
  // Not said yes to yet: the kitchen does not have it, and gets it with the new table.
  await waiter.ok('POST', `/orders/${waiting}/accept`, {});
  expect(world.kitchen.labelOf(waiting)).toBe('T2');
});

test('what an earlier party left unpaid is not asked of the next', async () => {
  const shop = await world.restaurant(['menu']);
  const room = await shop.createPlace('room', 'Room 1');
  const waiter = await shop.till('waiter');
  const visit = async () => {
    const phone = await shop.phone().openVisit(room.code);
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa() });
    await phone.ok('POST', '/cart/send', { orderId });
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    return orderId;
  };
  await visit();
  const free = `/places/${room.placeId}/free`;
  const archive = await shop.owner.call('POST', `/places/${room.placeId}/archive`, {
    confirm: true,
  });
  expect(archive.body.reason).toBe('free_first');
  // A manager enters a PIN on a shared device too.
  const manager = await shop.till('manager');
  expect((await manager.call('POST', free, { confirm: true })).status).toBe(403);
  const approvalId = await shop.approve(waiter, 'tables.close_unpaid', room.placeId, 12_000);
  await waiter.ok('POST', free, { confirm: true, approvalId });

  await waiter.ok('POST', `/orders/${await visit()}/mark-paid`, {});
  await waiter.ok('POST', free, {});
  await shop.owner.ok('POST', `/places/${room.placeId}/archive`, {});
  const off = await shop.owner.send('POST', '/api/docks/qr/disable', {}, randomUUID());
  expect((await off.json()) as object).toMatchObject({ openItemsTotal: 0 });
});

test('a dish that runs out reaches every open phone of that restaurant, and no other', async () => {
  const [here, there] = [await floor(), await floor()];
  const phones = [await here.scan(t1), await here.scan(t2)];
  await there.scan(t1);
  const told: VisitNotice[] = [];
  await withNotices(
    () => here.shop.deliver('menu.item.sold_out', sample.dosa),
    () => undefined,
    { publishVisit: (notices) => told.push(...notices) },
  );
  expect(told.map((n) => n.visitId).sort()).toEqual(phones.map((p) => p.visitId).sort());
  for (const { notice } of told) {
    expect(notice).toEqual({ kind: 'record', dockId: 'qr', recordId: MENU_NOTICE });
  }
});

describe('a table that was freed without internet, and is reported late', () => {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 20));

  test('the next guests keep their visit, cart, call and waiting order', async () => {
    const { shop, waiter, scan, seat, order, read } = await floor();
    const party = await seat(t1);
    await shop.deliver('tables.sitting.started', party);
    const left = await scan(t1);
    const old = await order(left);
    await left.ok('POST', '/cart/items', { item: dosa() });
    await left.ok('POST', '/calls', { id: randomUUID(), reason: 'bill', note: null });
    await pause();
    const freedAt = new Date();
    await pause();

    // Tables still says that the first party sits here, so everything is put with them.
    const next = await scan(t1);
    const theirs = await order(next);
    const dish = dosa();
    await next.ok('POST', '/cart/items', { item: dish });
    const call = randomUUID();
    await next.ok('POST', '/calls', { id: call, reason: 'water', note: null });
    expect(await read(theirs)).toMatchObject({ sittingId: party });

    world.tables.free(party, freedAt);
    // Before the message arrives, their phone is not told that the visit has ended.
    expect((await next.call('GET', '/cart')).status).toBe(200);
    await shop.deliver('tables.sitting.ended', party);

    expect(await read(old)).toMatchObject({ status: 'rejected', rejectReason: 'table_freed' });
    expect((await left.checkVisit()).status).toBe(401);
    expect(await read(theirs)).toMatchObject({ status: 'waiting', sittingId: null, placeId: t1 });
    const { cart } = await next.ok('GET', '/cart');
    expect(cart.items.map((i: { lineId: string }) => i.lineId)).toEqual([dish.lineId]);
    const seen = (await next.ok('GET', '/orders')).orders;
    expect(seen.map((o: { orderId: string }) => o.orderId)).toEqual([theirs]);
    const { calls } = await waiter.ok('GET', '/calls');
    expect(calls.map((c: { callId: string }) => c.callId)).toEqual([call]);

    // Accepting seats them as a new party.
    await waiter.ok('POST', `/orders/${theirs}/accept`, {});
    const seated = (await read(theirs)).sittingId;
    expect(seated).not.toBe(party);
    expect(await at(t1)).toBe(seated);
    await next.ok('POST', '/cart/send', { orderId: randomUUID() });
    // The same message again changes nothing.
    await shop.deliver('tables.sitting.ended', party);
    expect(await read(theirs)).toMatchObject({ status: 'accepted' });
  });

  // The next guests were seated without internet too, so both messages wait to be handled.
  test.each([
    ['nothing', false],
    ['GET /cart', false],
    ['GET /state', false],
    ['POST /cart/items', false],
    ['GET /cart', true],
    ['POST /cart/items', true],
  ])('and others seated since: %s in between, newer one first: %s', async (asks, newerFirst) => {
    const { shop, waiter, scan, seat, order, read } = await floor();
    const party = await seat(t1);
    await shop.deliver('tables.sitting.started', party);
    const left = await scan(t1);
    await left.ok('POST', '/cart/items', { item: dosa() });
    await pause();
    const freedAt = new Date();
    await pause();

    const next = await scan(t1);
    const theirs = await order(next);
    const dishes = [dosa()];
    await next.ok('POST', '/cart/items', { item: dishes[0] });
    const call = randomUUID();
    await next.ok('POST', '/calls', { id: call, reason: 'water', note: null });
    world.tables.free(party, freedAt);
    const seated = await seat(t1);

    if (asks.startsWith('GET')) await next.ok('GET', asks.slice(4));
    if (asks.startsWith('POST')) {
      dishes.push(dosa());
      await next.ok('POST', '/cart/items', { item: dishes[1] });
    }
    const messages = [
      () => shop.deliver('tables.sitting.ended', party),
      () => shop.deliver('tables.sitting.started', seated),
    ];
    if (newerFirst) messages.reverse();
    for (const arrives of messages) await arrives();

    const { cart } = await next.ok('GET', '/cart');
    expect(cart.items.map((i: { lineId: string }) => i.lineId).sort()).toEqual(
      dishes.map((d) => d.lineId).sort(),
    );
    expect(await read(theirs)).toMatchObject({ status: 'waiting', sittingId: seated });
    const seen = (await next.ok('GET', '/orders')).orders;
    expect(seen.map((o: { orderId: string }) => o.orderId)).toEqual([theirs]);
    const { calls } = await waiter.ok('GET', '/calls');
    expect(calls.map((c: { callId: string }) => c.callId)).toEqual([call]);
    // The same messages again change nothing.
    for (const arrives of messages) await arrives();
    expect((await next.ok('GET', '/cart')).cart.items).toHaveLength(dishes.length);
  });

  test('freed with internet, everyone there has left', async () => {
    const { shop, scan, seat, order, read } = await floor();
    const party = await seat(t1);
    const phone = await scan(t1);
    const orderId = await order(phone);
    await pause();
    world.tables.free(party);
    await shop.deliver('tables.sitting.ended', party);
    expect(await read(orderId)).toMatchObject({ status: 'rejected' });
    expect((await phone.checkVisit()).status).toBe(401);
  });
});
