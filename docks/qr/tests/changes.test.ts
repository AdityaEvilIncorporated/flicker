import { randomUUID } from 'node:crypto';
import type { AnswerContext } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import { qrCalls } from '@flicker/schemas';
import { sample } from '@flicker/schemas/testing';
import { expect, test, vi } from 'vitest';
import { listConfirmedAtTable } from '../api/changes/confirmed';
import { qrWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = qrWorld();

const dish = (itemId: string, count: number, lineId: string = randomUUID()) => ({
  lineId,
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count },
  note: null,
});
const dosa = (count: number, lineId?: string) => dish(sample.dosa, count, lineId);
const combo = (count: number, lineId?: string) => dish(sample.combo, count, lineId);

type Shop = Awaited<ReturnType<typeof world.restaurant>>;

async function tableWithOrder(shop: Shop, items = [dosa(1), combo(1)]) {
  const place = await shop.createPlace('table', `T-${randomUUID().slice(0, 6)}`);
  const phone = await shop.phone().openVisit(place.code);
  const friend = await shop.phone().openVisit(place.code);
  for (const item of items) await phone.ok('POST', '/cart/items', { item });
  const orderId = randomUUID();
  await phone.ok('POST', '/cart/send', { orderId });
  const seen = async (by = phone) =>
    (await by.ok('GET', '/orders')).orders.find((o: { orderId: string }) => o.orderId === orderId);
  return { place, phone, friend, orderId, items, seen };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const live = (order: any) => order.lines.filter((l: any) => l.cancelled === null);

test('a staff edit waits for the diner: nothing changes until they say OK', async () => {
  const shop = await world.restaurant(['menu', 'orders', 'kitchen']);
  const waiter = await shop.till('waiter');
  const { friend, orderId, items, seen } = await tableWithOrder(shop);
  const [first, second] = items as [ReturnType<typeof dosa>, ReturnType<typeof dosa>];

  const change = {
    id: randomUUID(),
    kind: 'edit',
    items: [dosa(2, first.lineId)],
    reason: 'Combo is finished',
  };
  const asked = await waiter.call('POST', `/orders/${orderId}/changes`, change);
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  // The same again, as after a lost answer, asks nothing twice.
  expect((await waiter.call('POST', `/orders/${orderId}/changes`, change)).status).toBe(200);

  const waiting = await seen(friend);
  expect(live(waiting)).toHaveLength(2);
  expect(waiting.totalPaise).toBe(26_000);
  expect(waiting.changes).toHaveLength(1);
  expect(waiting.changes[0]).toMatchObject({
    changeId: change.id,
    status: 'waiting',
    reason: 'Combo is finished',
    totalPaise: 24_000,
  });
  expect(JSON.stringify(waiting)).not.toContain(waiter.staffId);

  // Neither the kitchen nor Orders gets it, and nobody accepts around the question.
  const early = await waiter.call('POST', `/orders/${orderId}/accept`, {});
  expect(early.status).toBe(409);
  expect(early.body.reason).toBe('change_waiting');
  const more = await waiter.call('POST', `/orders/${orderId}/changes`, {
    ...change,
    id: randomUUID(),
  });
  expect(more.body.reason).toBe('change_waiting');

  // Anyone at the table may answer.
  await friend.ok('POST', `/orders/${orderId}/changes/${change.id}/agree`);
  const agreed = await seen();
  expect(live(agreed)).toHaveLength(1);
  expect(live(agreed)[0].amount.count).toBe(2);
  expect(agreed.totalPaise).toBe(24_000);
  expect(
    agreed.lines.find((l: { lineId: string }) => l.lineId === second.lineId).cancelled,
  ).not.toBeNull();
  // Again is the same answer; the other answer is too late.
  await friend.ok('POST', `/orders/${orderId}/changes/${change.id}/agree`);
  const late = await friend.call('POST', `/orders/${orderId}/changes/${change.id}/decline`);
  expect(late.status).toBe(409);
  expect(late.body).toMatchObject({ reason: 'already_decided', decision: 'agreed' });

  await waiter.ok('POST', `/orders/${orderId}/accept`, {});
  const { history } = await waiter.ok('GET', `/orders/${orderId}`);
  expect(history.map((h: { action: string }) => h.action)).toEqual([
    'sent',
    'change_proposed',
    'change_agreed',
    'accepted',
  ]);
});

test('a no keeps the order as it was, and staff can take a question back', async () => {
  const shop = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const { phone, orderId, items, seen } = await tableWithOrder(shop);
  const [first] = items as [ReturnType<typeof dosa>];
  const ask = async () => {
    const id = randomUUID();
    await waiter.ok('POST', `/orders/${orderId}/changes`, {
      id,
      kind: 'edit',
      items: [dosa(3, first.lineId)],
    });
    return id;
  };
  await phone.ok('POST', `/orders/${orderId}/changes/${await ask()}/decline`);
  const kept = await seen();
  expect(live(kept)).toHaveLength(2);
  expect(kept.totalPaise).toBe(26_000);

  const second = await ask();
  await waiter.ok('POST', `/orders/${orderId}/changes/${second}/withdraw`);
  const late = await phone.call('POST', `/orders/${orderId}/changes/${second}/agree`);
  expect(late.body).toMatchObject({ reason: 'already_decided', decision: 'withdrawn' });

  const same = await waiter.call('POST', `/orders/${orderId}/changes`, {
    id: randomUUID(),
    kind: 'edit',
    items,
  });
  expect(same.body.reason).toBe('nothing_changed');

  // An order that is over has no question left.
  const third = await ask();
  await phone.ok('POST', `/orders/${orderId}/withdraw`, {});
  expect((await seen()).changes.at(-1)).toMatchObject({ changeId: third, status: 'closed' });
  expect(
    (await waiter.call('POST', `/orders/${orderId}/changes/${third}/confirm`)).body,
  ).toMatchObject({
    reason: 'already_decided',
    decision: 'closed',
  });
});

test('"Confirmed at table" is labelled for both, kept in the history and counted', async () => {
  const shop = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const a = await tableWithOrder(shop);
  const [first] = a.items as [ReturnType<typeof dosa>];
  await waiter.ok('POST', `/orders/${a.orderId}/changes`, {
    id: randomUUID(),
    kind: 'edit',
    items: [dosa(2, first.lineId)],
    confirmedAtTable: true,
  });
  const shown = await a.seen();
  expect(live(shown)).toHaveLength(1);
  expect(shown.changes).toMatchObject([{ status: 'confirmed_at_table' }]);

  const b = await tableWithOrder(shop);
  const id = randomUUID();
  await waiter.ok('POST', `/orders/${b.orderId}/changes`, {
    id,
    kind: 'edit',
    items: [dosa(2, b.items[0]?.lineId)],
  });
  await waiter.ok('POST', `/orders/${b.orderId}/changes/${id}/confirm`);
  const mine = await waiter.ok('GET', `/orders/${b.orderId}`);
  expect(mine.order.changes).toMatchObject([
    { status: 'confirmed_at_table', decidedByStaffId: waiter.staffId },
  ]);
  expect(mine.history.at(-1)).toMatchObject({
    action: 'change_confirmed',
    actorId: waiter.staffId,
  });

  const c = await tableWithOrder(shop);
  const declined = randomUUID();
  await waiter.ok('POST', `/orders/${c.orderId}/changes`, {
    id: declined,
    kind: 'edit',
    items: [dosa(5)],
  });
  await c.phone.ok('POST', `/orders/${c.orderId}/changes/${declined}/decline`);
  expect(await shop.owner.ok('GET', '/changes/summary')).toEqual({
    days: 30,
    agreedOnPhone: 0,
    confirmedAtTable: 2,
    declined: 1,
  });
  expect((await waiter.call('GET', '/changes/summary')).status).toBe(403);

  // Reports asks for the same, and sees nobody else's.
  const confirmed = async (tenantId: string, day = businessDate(new Date())) => {
    const session = { tenantId };
    const answer = await world.db().withTenant(session, (tx) =>
      listConfirmedAtTable({ tx, session } as AnswerContext, {
        ...{ span: { fromDay: day, toDay: day }, after: null, limit: 50 },
      }),
    );
    return qrCalls.listConfirmedAtTable.answer.parse(answer);
  };
  const list = await confirmed(shop.tenantId);
  expect(list).toMatchObject({
    value: { total: 2, changes: [{ id, staffId: waiter.staffId, title: b.place.place.name }, {}] },
  });
  const none = { ok: true, value: { changes: [], total: 0, totalPaise: 0 } };
  expect(await confirmed(shop.tenantId, '2026-01-01')).toEqual(none);
  expect(await confirmed((await world.restaurant(['menu'])).tenantId)).toEqual(none);
});

test('dishes added to an accepted order wait too, kept here or in Orders', async () => {
  for (const docks of [
    ['menu', 'kitchen'],
    ['menu', 'orders', 'kitchen'],
  ] as const) {
    const shop = await world.restaurant(docks);
    const waiter = await shop.till('waiter');
    const { phone, orderId, seen } = await tableWithOrder(shop, [dosa(1)]);
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    const tickets = () => world.kitchen.asked.filter((q) => q.call === 'takeTicket').length;
    const before = tickets();

    const added = combo(1);
    const id = randomUUID();
    const path = `/orders/${orderId}/changes`;
    await waiter.ok('POST', path, { id, kind: 'add', items: [added] });
    expect(live(await seen())).toHaveLength(1);
    expect(tickets()).toBe(before);

    await phone.ok('POST', `${path}/${id}/agree`);
    await phone.ok('POST', `${path}/${id}/agree`);
    const now = await seen();
    expect(live(now).map((l: { lineId: string }) => l.lineId)).toContain(added.lineId);
    expect(live(now)).toHaveLength(2);
    expect(now.totalPaise).toBe(26_000);

    // An accepted order is not rewritten from here, and a finished one takes nothing more.
    const edit = await waiter.call('POST', path, {
      id: randomUUID(),
      kind: 'edit',
      items: [dosa(1)],
    });
    expect(edit.body.reason).toBe('already_accepted');
    if (!docks.includes('orders' as never)) {
      const open = randomUUID();
      await waiter.ok('POST', path, { id: open, kind: 'add', items: [dosa(1)] });
      await waiter.ok('POST', `/orders/${orderId}/mark-paid`, {});
      expect((await phone.call('POST', `${path}/${open}/agree`)).body.decision).toBe('closed');
      const paid = await waiter.call('POST', path, {
        id: randomUUID(),
        kind: 'add',
        items: [dosa(1)],
      });
      expect(paid.body.reason).toBe('order_closed');
      expect((await seen()).totalPaise).toBe(26_000);
    }
  }
});

test('only the party itself answers, and only staff who may accept can ask', async () => {
  const shop = await world.restaurant(['menu']);
  const other = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const kitchen = await shop.till('kitchen');
  const { orderId, items, phone, seen } = await tableWithOrder(shop);
  const stranger = await tableWithOrder(shop);
  const foreigner = await tableWithOrder(other);
  const [first] = items as [ReturnType<typeof dosa>];
  const change = { id: randomUUID(), kind: 'edit', items: [dosa(4, first.lineId)] };
  const path = `/orders/${orderId}/changes`;

  expect((await kitchen.call('POST', path, change)).status).toBe(403);
  expect((await other.owner.call('POST', path, change)).status).toBe(404);
  await waiter.ok('POST', path, change);
  for (const phone of [stranger.phone, foreigner.phone]) {
    for (const step of [`changes/${change.id}/agree`, `changes/${change.id}/decline`]) {
      expect((await phone.call('POST', `/orders/${orderId}/${step}`)).status).toBe(404);
    }
    const dispute = { id: randomUUID(), lineId: first.lineId };
    expect((await phone.call('POST', `/orders/${orderId}/disputes`, dispute)).status).toBe(404);
  }
  expect((await other.owner.call('POST', `${path}/${change.id}/confirm`)).status).toBe(404);
  // The change of one order is not found through another one.
  const mixed = `/orders/${stranger.orderId}/changes/${change.id}/agree`;
  expect((await stranger.phone.call('POST', mixed)).status).toBe(404);

  await shop.setting('approverMode', 'manager_only');
  expect((await waiter.call('POST', `${path}/${change.id}/confirm`)).status).toBe(403);
  expect((await seen()).changes[0].status).toBe('waiting');
  await phone.ok('POST', `${path}/${change.id}/agree`);
});

test('"I didn\'t order this" brings staff and never takes the dish off', async () => {
  const shop = await world.restaurant(['menu']);
  const waiter = await shop.till('waiter');
  const { phone, friend, orderId, items, seen } = await tableWithOrder(shop);
  const line = items[1]?.lineId ?? '';
  const path = `/orders/${orderId}/disputes`;
  const dispute = { id: randomUUID(), lineId: line };
  const first = await friend.call('POST', path, dispute);
  expect(first.status, JSON.stringify(first.body)).toBe(201);
  expect((await friend.call('POST', path, dispute)).status).toBe(200);
  // Two at the table who say the same are one thing to sort out.
  expect((await phone.call('POST', path, { id: randomUUID(), lineId: line })).status).toBe(200);

  const told = await seen();
  expect(live(told)).toHaveLength(2);
  expect(told.totalPaise).toBe(26_000);
  expect(told.disputes).toMatchObject([{ lineId: line }]);
  const board = await waiter.ok('GET', '/calls');
  expect(board.disputes).toMatchObject([{ orderId, disputeId: dispute.id }]);
  expect(board.calls).toMatchObject([{ reason: 'order_help', ringsForMe: true }]);
  expect(board.calls[0].note).toContain('Did not order');

  await waiter.ok('POST', `${path}/${dispute.id}/close`);
  await waiter.ok('POST', `${path}/${dispute.id}/close`);
  expect(await waiter.ok('GET', '/calls')).toMatchObject({ disputes: [], calls: [] });
  const after = await seen();
  expect(live(after)).toHaveLength(2);
  expect(after.disputes).toEqual([]);

  expect((await phone.call('POST', path, { id: randomUUID(), lineId: randomUUID() })).status).toBe(
    404,
  );
  await phone.ok('POST', `/orders/${orderId}/withdraw`, {});
  const over = await phone.call('POST', path, { id: randomUUID(), lineId: line });
  expect(over.body.reason).toBe('order_closed');
});

test.each([
  ['served', 'orders.order.stage_changed'],
  ['cancelled', 'orders.order.cancelled'],
  ['paid', 'orders.order.marked_paid'],
] as const)('a question ends once Orders says the order is %s', async (how, message) => {
  const shop = await world.restaurant(['menu', 'orders']);
  const waiter = await shop.till('waiter');
  const { orderId, phone, seen } = await tableWithOrder(shop);
  await waiter.ok('POST', `/orders/${orderId}/accept`, {});
  const add = () => ({ id: randomUUID(), kind: 'add', items: [dosa(1)] });
  const asked = add();
  await waiter.ok('POST', `/orders/${orderId}/changes`, asked);

  // Something else moved on: the question stays.
  await shop.deliver('orders.order.stage_changed', orderId);
  expect((await seen()).changes[0].status).toBe('waiting');

  if (how === 'paid') world.orders.markPaid(orderId);
  else world.orders.setStage(orderId, how);
  // Before the message, a late yes puts nothing on it.
  const late = await phone.call('POST', `/orders/${orderId}/changes/${asked.id}/agree`);
  expect([late.status, late.body.reason]).toEqual([409, 'order_closed']);
  await shop.deliver(message, orderId);
  expect((await seen()).changes[0].status).toBe('closed');
  expect(live(await seen())).toHaveLength(2);
  const again = await waiter.call('POST', `/orders/${orderId}/changes`, add());
  expect([again.status, again.body.reason]).toEqual([409, 'order_closed']);
});
