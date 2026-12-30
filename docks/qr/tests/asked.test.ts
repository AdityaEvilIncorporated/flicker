import { randomUUID } from 'node:crypto';
import type { OrderLine } from '@flicker/schemas';
import { sample } from '@flicker/schemas/testing';
import type { StaffPrincipal } from '@flicker/station/staff';
import { expect, test, vi } from 'vitest';
import { qrWorld } from './world';

/** Dishes that staff add in the Orders dock, as that dock asks for them (T-086). */
vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();

type Shop = Awaited<ReturnType<typeof world.restaurant>>;
const ON = { qr: 'on', caller: 'on', menu: 'on', orders: 'on', kitchen: 'on' } as const;

/** On a till of the shop, where the call writes to the activity log. */
const asWaiter = (shop: Shop, deviceId: string = randomUUID()) =>
  shop.calls(ON, {
    kind: 'staff',
    principal: {
      kind: 'staff',
      tenantId: shop.tenantId,
      role: 'waiter',
      staffId: shop.people.waiter,
      name: 'The waiter',
      sessionId: randomUUID(),
      device: { id: deviceId } as StaffPrincipal['device'],
    },
  });

const typedLine = (name: string): OrderLine => ({
  lineId: randomUUID(),
  itemId: null,
  categoryId: null,
  name,
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: 5_000,
  linePaise: 5_000,
  taxClass: null,
  note: null,
  course: 2,
  hold: true,
});

const chosenDosa = () => ({
  lineId: randomUUID(),
  itemId: sample.dosa,
  variantId: null,
  choices: [{ choiceId: sample.cheese, count: 1 }],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
});

/** An order from a phone that staff accepted, so Orders has it. */
async function accepted() {
  const shop = await world.restaurant(['menu', 'orders', 'kitchen']);
  const waiter = await shop.till('waiter');
  const place = await shop.createPlace('table', `T-${randomUUID().slice(0, 6)}`);
  const phone = await shop.phone().openVisit(place.code);
  await phone.ok('POST', '/cart/items', { item: chosenDosa() });
  const orderId = randomUUID();
  await phone.ok('POST', '/cart/send', { orderId });
  await waiter.ok('POST', `/orders/${orderId}/accept`, {});
  const ask = async (lines: OrderLine[], picked: ReturnType<typeof chosenDosa>[] = []) => {
    const changeId = randomUUID();
    const answer = await asWaiter(shop, waiter.id).askGuests({
      changeId,
      orderId,
      lines,
      picked: picked.map(({ lineId, variantId, choices }) => ({ lineId, variantId, choices })),
    });
    expect(answer).toEqual({ ok: true, value: { orderId } });
    return changeId;
  };
  const questions = async () => {
    const answer = await asWaiter(shop).readQuestions({ orderIds: [orderId] });
    if (!answer.ok) throw new Error(answer.refusal.reason);
    return answer.value.orders[0]?.questions;
  };
  const inOrders = async () => {
    const answer = await world.orders.calls.readOrder({ orderId });
    if (!answer.ok) throw new Error(answer.refusal.reason);
    return answer.value;
  };
  const path = (changeId: string, what: string) => `/orders/${orderId}/changes/${changeId}/${what}`;
  return { shop, waiter, phone, place, orderId, ask, questions, inOrders, path };
}

test('the phone is asked, and only a yes gives the dishes to Orders, exactly as they were', async () => {
  const { shop, phone, orderId, ask, questions, inOrders, path } = await accepted();
  expect(await questions()).toEqual([]);
  const line = typedLine('Vada');
  const id = await ask([line]);
  const { orders } = await phone.ok('GET', '/orders');
  expect(orders[0].changes).toMatchObject([
    { changeId: id, kind: 'add', status: 'waiting', totalPaise: 5_000, lines: [{ name: 'Vada' }] },
  ]);
  expect(JSON.stringify(orders)).not.toContain(shop.people.waiter);
  expect((await inOrders()).lines).toHaveLength(1);
  expect(await shop.events('qr.order.question_changed')).toEqual([orderId]);

  for (let i = 0; i < 2; i++) await phone.ok('POST', path(id, 'agree'));
  // The price, the course and the missing item are as Orders said.
  expect((await inOrders()).lines.slice(1)).toEqual([
    { ...line, cancelled: null, added: { with: expect.any(String), offline: false } },
  ]);
  expect(await questions()).toMatchObject([{ changeId: id, status: 'agreed', lines: [line] }]);
  expect(await shop.events('qr.order.question_changed')).toEqual([orderId, orderId]);
});

test('several wait, and the phone is asked one after another', async () => {
  const { waiter, phone, orderId, ask, questions, inOrders, path } = await accepted();
  const first = await ask([typedLine('Vada')]);
  const second = await ask([typedLine('Bun')]);
  const third = await ask([typedLine('Tea')]);
  const onPhone = async () =>
    (await phone.ok('GET', '/orders')).orders[0].changes
      .filter((c: { status: string }) => c.status === 'waiting')
      .map((c: { changeId: string }) => c.changeId);
  expect((await questions())?.map((q) => q.status)).toEqual(['waiting', 'waiting', 'waiting']);
  expect(await onPhone()).toEqual([first]);
  await waiter.ok('POST', path(first, 'confirm'));
  expect(await onPhone()).toEqual([second]);
  await phone.ok('POST', path(second, 'decline'));
  expect(await onPhone()).toEqual([third]);
  // Something new on the screen of QR ordering waits its turn.
  const more = { id: randomUUID(), kind: 'add', items: [chosenDosa()] };
  const early = await waiter.call('POST', `/orders/${orderId}/changes`, more);
  expect(early.body.reason).toBe('change_waiting');
  await waiter.ok('POST', path(third, 'withdraw'));
  expect((await questions())?.map((q) => q.status)).toEqual([
    'confirmed_at_table',
    'declined',
    'withdrawn',
  ]);
  expect((await inOrders()).lines.map((l) => l.name)).toEqual(['Masala Dosa', 'Vada']);
});

test('"Confirmed at table" is labelled and counted', async () => {
  const { shop, waiter, orderId, ask, path } = await accepted();
  const id = await ask([typedLine('Vada')]);
  await waiter.ok('POST', path(id, 'confirm'));
  const { order } = await waiter.ok('GET', `/orders/${orderId}`);
  expect(order.changes).toMatchObject([
    { status: 'confirmed_at_table', decidedByStaffId: shop.people.waiter },
  ]);
  const summary = await shop.owner.ok('GET', '/changes/summary?days=1');
  expect(JSON.stringify(summary)).toMatch(/confirmed[^,]*1/i);
});

test('the guests keep the price they saw, and a dish that ran out is refused', async () => {
  const { phone, ask, inOrders, path } = await accepted();
  const item = chosenDosa();
  const priced = await world.menu.calls.priceItems({
    channel: 'dine_in',
    items: [item],
    agreed: [],
  });
  if (!priced.ok) throw new Error('not priced');
  // Told without internet, before the price went up.
  const lines = priced.value.lines.map((l) => ({
    ...l,
    unitPaise: 14_000,
    linePaise: 14_000,
    course: null,
    hold: false,
  }));
  const id = await ask(lines, [item]);
  const soldOut = { lineId: item.lineId, problem: 'sold_out' as const, soldOutId: sample.dosa };
  world.menu.answerNext('priceItems', {
    ok: false,
    refusal: { reason: 'items_refused', problems: [soldOut] },
  });
  expect((await phone.call('POST', path(id, 'agree'))).status).toBe(409);
  expect((await inOrders()).lines).toHaveLength(1);
  // Back again.
  await phone.ok('POST', path(id, 'agree'));
  expect((await inOrders()).lines.at(-1)).toMatchObject({ linePaise: 14_000 });
});

test('an order that is over closes all that waits', async () => {
  const { shop, orderId, ask, questions } = await accepted();
  await ask([typedLine('Vada')]);
  await ask([typedLine('Bun')]);
  world.orders.markPaid(orderId);
  await shop.deliver('orders.order.marked_paid', orderId);
  expect((await questions())?.map((q) => q.status)).toEqual(['closed', 'closed']);
});

test('orders that Orders does not have are not asked about', async () => {
  const shop = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const place = await shop.createPlace('table', 'T-kept');
  const phone = await shop.phone().openVisit(place.code);
  await phone.ok('POST', '/cart/items', { item: chosenDosa() });
  const orderId = randomUUID();
  await phone.ok('POST', '/cart/send', { orderId });
  const ask = (id: string) =>
    asWaiter(shop).askGuests({
      changeId: randomUUID(),
      orderId: id,
      lines: [typedLine('Vada')],
      picked: [],
    });
  await waiter.ok('POST', `/orders/${orderId}/accept`, {});
  for (const id of [orderId, randomUUID()]) {
    expect(await ask(id)).toEqual({ ok: false, refusal: { reason: 'not_found' } });
    const read = await asWaiter(shop).readQuestions({ orderIds: [id] });
    expect(read).toEqual({ ok: true, value: { orders: [] } });
  }
});

test('another restaurant can neither ask, read nor answer', async () => {
  const { orderId, ask, questions, path } = await accepted();
  const id = await ask([typedLine('Vada')]);
  const stranger = await world.restaurant(['menu', 'orders']);
  const calls = asWaiter(stranger);
  const read = await calls.readQuestions({ orderIds: [orderId] });
  expect(read).toEqual({ ok: true, value: { orders: [] } });
  const asked = await calls.askGuests({
    changeId: randomUUID(),
    orderId,
    lines: [typedLine('Bun')],
    picked: [],
  });
  expect(asked).toEqual({ ok: false, refusal: { reason: 'not_found' } });
  const waiter = await stranger.till('waiter');
  expect((await waiter.call('POST', path(id, 'confirm'))).status).toBe(404);
  expect(await questions()).toMatchObject([{ status: 'waiting' }]);
});
