import { randomUUID } from 'node:crypto';
import type { CallerIdentity } from '@flicker/dock-sdk';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { chosen, orderInput, orderLine, ordersWorld, TODAY, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();
type Shop = Awaited<ReturnType<typeof world.restaurant>>;

const no = (reason: string) => ({ ok: false, refusal: { reason } });
const DINER = { kind: 'diner', visit: {} } as CallerIdentity;

const staff = (
  shop: Shop,
  role: 'waiter' | 'manager' | 'kitchen',
  deviceId: string = randomUUID(),
): CallerIdentity => ({
  kind: 'staff',
  principal: {
    kind: 'staff',
    tenantId: shop.tenantId,
    role,
    staffId: role === 'manager' ? shop.people.manager : shop.people.waiter,
    name: role,
    sessionId: randomUUID(),
    device: {
      tenantId: shop.tenantId,
      id: deviceId,
      outletId: shop.outletId,
      name: 'Till',
      billSeries: 'A',
      idleLockMinutes: 15,
      kitchenScreen: false,
    },
  },
});

const parcel = (changes: object = {}) => ({
  changeId: randomUUID(),
  orderId: randomUUID(),
  channel: 'parcel' as const,
  place: null,
  note: null,
  lines: [orderLine()],
  ...changes,
});

const saved = async (shop: Shop) => {
  const rows = await world.superuser<{ orders: number; lines: number; events: number }>(
    `SELECT (SELECT count(*)::int FROM dk_orders_orders WHERE tenant_id = $1) AS orders,
            (SELECT count(*)::int FROM dk_orders_lines WHERE tenant_id = $1) AS lines,
            (SELECT count(*)::int FROM events WHERE tenant_id = $1) AS events`,
    [shop.tenantId],
  );
  return rows[0];
};

describe('asked by another dock', () => {
  test('an order is taken as accepted, with every line as it was sent, for anyone who may ask', async () => {
    const shop = await world.restaurant();
    const lines = [
      orderLine({
        name: 'Dosa',
        itemId: randomUUID(),
        categoryId: randomUUID(),
        note: 'no onion',
        unitPaise: 12_000,
        linePaise: 24_000,
        amount: { unit: 'piece', count: 2 },
        course: 2,
        hold: true,
      }),
      orderLine(),
    ];
    for (const [i, caller] of [
      DINER,
      { kind: 'event' } as const,
      staff(shop, 'waiter'),
    ].entries()) {
      const input = parcel({
        lines: lines.map((l) => ({ ...l, lineId: randomUUID() })),
        note: 'Ring the bell',
      });
      const orders = shop.ask(caller);
      // Pay first is for this dock's own counter: whoever asks has settled that already.
      expect(await orders.takeOrder(input)).toEqual({
        ok: true,
        value: { orderId: input.orderId, stage: 'accepted', token: `W-${i + 1}` },
      });
      expect(await orders.readOrder({ orderId: input.orderId })).toMatchObject({
        ok: true,
        value: {
          totalPaise: 29_000,
          note: 'Ring the bell',
          markedPaid: false,
          lines: input.lines.map((l) => ({ ...l, cancelled: null })),
        },
      });
      expect(await shop.events(input.orderId)).toEqual(['accepted']);
    }
    expect(await shop.ask(staff(shop, 'kitchen')).takeOrder(parcel())).toEqual(no('not_allowed'));
    expect((await saved(shop))?.orders).toBe(3);
  });

  test('the same order in two calls is one order, and its id is never used again', async () => {
    const shop = await world.restaurant();
    const orders = shop.ask();
    const input = parcel();
    const first = await orders.takeOrder(input);
    // Sent again by itself, and by another device with a change id of its own.
    expect(await orders.takeOrder(input)).toEqual(first);
    expect(await orders.takeOrder({ ...input, changeId: randomUUID() })).toEqual(first);
    expect(
      await orders.takeOrder({
        ...input,
        changeId: randomUUID(),
        lines: [orderLine({ name: 'Coffee' })],
      }),
    ).toEqual(no('id_used'));
    const itemId = randomUUID();
    const categoryId = randomUUID();
    const baseLine = orderLine({
      itemId,
      categoryId,
      variantName: 'Large',
      choices: [{ name: 'Cheese', count: 1, unitPaise: 1_000 }],
      parts: [{ itemId, categoryId, name: 'Dosa', count: 1 }],
      unitPaise: 5_000,
      linePaise: 5_000,
    });
    const rich = parcel({ lines: [baseLine] });
    expect((await orders.takeOrder(rich)).ok).toBe(true);
    for (const different of [
      { channel: 'dine_in' as const },
      { note: 'Different note' },
      {
        place: {
          kind: 'spot' as const,
          placeId: randomUUID(),
          name: 'S1',
          sittingId: randomUUID(),
        },
      },
      { lines: [{ ...baseLine, variantName: 'Small' }] },
      { lines: [{ ...baseLine, choices: [{ name: 'Butter', count: 1, unitPaise: 1_000 }] }] },
      { lines: [{ ...baseLine, parts: [{ itemId, categoryId, name: 'Idli', count: 1 }] }] },
      { lines: [{ ...baseLine, unitPaise: 6_000, linePaise: 6_000 }] },
      { lines: [{ ...baseLine, categoryId: randomUUID() }] },
    ]) {
      expect(await orders.takeOrder({ ...rich, changeId: randomUUID(), ...different })).toEqual(
        no('id_used'),
      );
    }
    expect(await saved(shop)).toEqual({ orders: 2, lines: 2, events: 2 });
  });

  test('a guest order counts from when it was sent, and never from later than now', async () => {
    const shop = await world.restaurant();
    const orders = shop.ask();
    const begun = async (begunAt?: string) => {
      const input = parcel(begunAt !== undefined ? { begunAt } : {});
      expect((await orders.takeOrder(input)).ok).toBe(true);
      const seen = await orders.readOrder({ orderId: input.orderId });
      if (!seen.ok) throw new Error('Not there');
      return seen.value;
    };
    const sentAt = '2026-12-28T06:00:00.000Z';
    expect(await begun(sentAt)).toMatchObject({
      begunAt: sentAt,
      placedAt: '2026-12-28T06:30:00.000Z',
    });
    const usual = (await begun()).begunAt;
    expect(usual).toBe('2026-12-28T06:30:00.000Z');
    expect((await begun('2030-01-01T00:00:00.000Z')).begunAt).toBe(usual);
  });

  test('lines are added until the order is finished', async () => {
    const shop = await world.restaurant();
    const orders = shop.ask(DINER);
    const { orderId, ...rest } = parcel();
    await orders.takeOrder({ orderId, ...rest });
    const bun = orderLine({ name: 'Bun' });
    const add = { changeId: randomUUID(), orderId, lines: [bun] };
    const yes = { ok: true, value: { orderId, lineIds: [bun.lineId] } };
    expect(await orders.addLines(add)).toEqual(yes);
    expect(await orders.addLines({ ...add, changeId: randomUUID() })).toEqual(yes);
    expect(await shop.events(orderId)).toEqual(['accepted', 'lines_added']);

    const many = Array.from({ length: 199 }, () => orderLine());
    expect(await orders.addLines({ ...add, changeId: randomUUID(), lines: many })).toEqual(
      no('order_full'),
    );
    const till = await shop.till();
    await till.step(await till.read(orderId), 'collected');
    const late = { ...add, changeId: randomUUID(), lines: [orderLine()] };
    expect(await orders.addLines(late)).toEqual(no('order_closed'));
    expect(await orders.addLines({ ...late, orderId: randomUUID() })).toEqual(no('not_found'));
    expect(await orders.readOrder({ orderId: randomUUID() })).toEqual(no('not_found'));
  });

  test('cancelling needs a manager, or their approval for this line', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const lines = [orderLine(), orderLine({ name: 'Bun' })];
    const { orderId, ...rest } = parcel({ lines });
    await shop.ask().takeOrder({ orderId, ...rest });
    const [tea, bun] = lines as [(typeof lines)[0], (typeof lines)[0]];
    const cancel = (lineId: string, approvalId: string | null = null) => ({
      changeId: randomUUID(),
      orderId,
      lineId,
      reason: 'Changed their mind',
      approvalId,
    });
    const waiter = shop.ask(staff(shop, 'waiter', till.deviceId));
    expect(await waiter.cancelLine(cancel(tea.lineId))).toEqual(no('needs_approval'));
    // Nobody else can cancel, whatever they send.
    expect(await shop.ask(DINER).cancelLine(cancel(tea.lineId))).toEqual(no('not_allowed'));
    expect(await shop.ask().cancelLine(cancel(tea.lineId))).toEqual(no('not_allowed'));

    const approvalId = await shop.approve(till, tea.lineId, tea.linePaise);
    const done = { ok: true, value: { orderId, lineId: tea.lineId } };
    expect(await waiter.cancelLine(cancel(tea.lineId, approvalId))).toEqual(done);
    expect(await waiter.cancelLine(cancel(tea.lineId))).toEqual(done);
    expect(await waiter.cancelLine(cancel(randomUUID()))).toEqual(no('not_found'));

    const boss = shop.ask(staff(shop, 'manager', till.deviceId));
    expect(await boss.cancelLine(cancel(bun.lineId))).toMatchObject({ ok: true });
    expect(await boss.readOrder({ orderId })).toMatchObject({
      value: { stage: 'cancelled', totalPaise: 0 },
    });
    expect((await till.read(orderId)).lines).toHaveLength(2);
  });

  test('another restaurant finds nothing', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    const input = parcel();
    await mine.ask().takeOrder(input);
    const orders = theirs.ask();
    const { orderId } = input;
    expect(await orders.readOrder({ orderId })).toEqual(no('not_found'));
    const more = { changeId: randomUUID(), orderId, lines: [orderLine()] };
    expect(await orders.addLines(more)).toEqual(no('not_found'));
    expect(await orders.takeOrder(input)).toMatchObject({ ok: true });
    expect(await saved(mine)).toEqual({ orders: 1, lines: 1, events: 1 });
  });
});

describe('a call that is cut off or comes again', () => {
  test('an order is never saved without all its lines, and sending it again works', async () => {
    const shop = await world.restaurant();
    const lines = Array.from({ length: 40 }, () => orderLine());
    const input = parcel({ lines });
    for (let round = 0; round < 10; round++) {
      const work = world.db().withTenant(shop.session, async (tx) => {
        void shop.ask(DINER, { tx }).takeOrder(input);
        // Gives up at another moment each time: before the order, or among its parts.
        await new Promise((done) => setTimeout(done, round / 2));
      });
      await expect(work).rejects.toThrow('not awaited');
      expect(await saved(shop)).toEqual({ orders: 0, lines: 0, events: 0 });
    }
    expect(await shop.ask(DINER).takeOrder(input)).toMatchObject({
      ok: true,
      value: { token: 'W-1' },
    });
    expect(await saved(shop)).toEqual({ orders: 1, lines: 40, events: 1 });
  });

  test('the asking dock fails after the order: both or neither', async () => {
    const shop = await world.restaurant();
    const input = parcel();
    const work = world.db().withTenant(shop.session, async (tx) => {
      expect(await shop.ask(DINER, { tx }).takeOrder(input)).toMatchObject({ ok: true });
      throw new Error('The asking dock failed');
    });
    await expect(work).rejects.toThrow('The asking dock failed');
    expect(await saved(shop)).toEqual({ orders: 0, lines: 0, events: 0 });
    expect(await shop.ask(DINER).takeOrder(input)).toMatchObject({ ok: true });
  });

  test('sent again after Orders is switched off, it gets its first answer', async () => {
    const shop = await world.restaurant();
    const input = parcel();
    const first = await shop.ask(DINER).takeOrder(input);
    const add = { changeId: randomUUID(), orderId: input.orderId, lines: [orderLine()] };
    const added = await shop.ask(DINER).addLines(add);
    expect([first.ok, added.ok]).toEqual([true, true]);

    const off = shop.ask(DINER, { states: { orders: 'off' } });
    expect(await off.takeOrder(input)).toEqual(first);
    expect(await off.addLines(add)).toEqual(added);
    // What it has not saved yet is refused, and reading goes on.
    expect(await off.takeOrder(parcel())).toEqual(no('not_available'));
    expect(await off.takeOrder({ ...input, changeId: randomUUID() })).toEqual(no('not_available'));
    // Old orders can still be read, so a dock that needs a new one has to ask.
    const staffOff = shop.ask(staff(shop, 'waiter'), { states: { orders: 'off' } });
    expect(await staffOff.isTakingOrders({})).toEqual(no('not_available'));
    expect(await shop.ask(staff(shop, 'waiter')).isTakingOrders({})).toEqual({
      ok: true,
      value: { taking: true },
    });
    expect(await off.readOrder({ orderId: input.orderId })).toMatchObject({ ok: true });
    // The same change cannot be used by someone of another kind.
    expect(await shop.ask().takeOrder(input)).toEqual(no('id_used'));
    expect(await saved(shop)).toEqual({ orders: 1, lines: 2, events: 2 });
  });
});

describe('at a table', () => {
  const at = (changes: object = {}, sittingId: string = randomUUID()) =>
    orderInput({ table: { tableId: sampleTables.t1, sittingId }, ...changes });

  test('the first order seats the party, the next one joins them', async () => {
    const shop = await world.restaurant(['tables']);
    const till = await shop.till();
    const sittingId = randomUUID();
    const input = at({}, sittingId);
    const first = await till.ok('/orders', input);
    expect(first).toMatchObject({
      kind: 'table',
      stage: 'accepted',
      token: null,
      payFirst: false,
      place: { kind: 'table', placeId: sampleTables.t1, name: 'T1', sittingId },
    });
    const second = await (await shop.till('waiter', 'Two')).ok('/orders', at());
    expect(second.place).toEqual(first.place);
    expect((await till.step(first, 'served')).closedAt).toBeNull();
    expect((await till.pay(first)).closedAt).not.toBeNull();
    expect(
      (await till.refused(`/orders/${second.orderId}/stage`, { stage: 'collected' })).reason,
    ).toBe('wrong_step');

    expect(await shop.ask().listOpenOrders({ sittingIds: [sittingId] })).toMatchObject({
      value: { orders: [{ orderId: second.orderId }] },
    });
    // The whole meal has the paid one too, also after Orders was switched off.
    for (const orders of ['on', 'off'] as const) {
      const waiter = shop.ask(staff(shop, 'waiter'), { states: { orders } });
      const meal = await waiter.listSittingOrders({ sittingId });
      expect(meal.ok && new Set(meal.value.orders.map((o) => o.orderId))).toEqual(
        new Set([first.orderId, second.orderId]),
      );
      expect(await waiter.listSittingOrders({ sittingId: randomUUID() })).toEqual({
        ok: true,
        value: { orders: [] },
      });
    }
    const elsewhere = await world.restaurant(['tables']);
    expect(
      await elsewhere.ask(staff(elsewhere, 'waiter')).listSittingOrders({ sittingId }),
    ).toEqual({ ok: true, value: { orders: [] } });
    expect(await shop.ask().listOpenOrders({ sittingIds: [randomUUID()] })).toEqual({
      ok: true,
      value: { orders: [] },
    });
  });

  test('without Tables, or without that table, nothing is saved', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    expect((await till.refused('/orders', at())).reason).toBe('tables_is_off');
    await shop.turn('tables', true);
    const nowhere = at({ table: { tableId: randomUUID(), sittingId: randomUUID() } });
    expect((await till.refused('/orders', nowhere)).reason).toBe('table_not_found');
    expect(await saved(shop)).toEqual({ orders: 0, lines: 0, events: 0 });
    // Parcels, tokens and tables with it do not go together.
    for (const wrong of [
      at({ channel: 'parcel' }),
      at({ token: { day: TODAY, letter: 'A', number: 1 } }),
      at({ phone: { customerId: null, pickupAt: null } }),
    ]) {
      expect((await till.call('POST', '/orders', wrong)).status).toBe(400);
    }
  });

  test('an added line follows the party, and none is added once they left', async () => {
    const shop = await world.restaurant(['tables']);
    const till = await shop.till();
    const order = await till.ok('/orders', at());
    const sittingId = order.place?.sittingId ?? '';
    // The message about it has not arrived yet.
    world.fakes().tables.move(sittingId, sampleTables.t2);
    const more = await till.add(order, [typed('Bun', 2_500)], 2_500);
    expect(more.place).toMatchObject({ name: 'T2', sittingId });
    expect(await shop.events(order.orderId)).toContain('moved');

    const bun = { lines: [typed('Bun', 2_500)], totalPaise: 2_500 };
    await till.ok(`/orders/${order.orderId}/lines`, bun);
    world.fakes().tables.free(sittingId);
    expect(
      (
        await till.refused(`/orders/${order.orderId}/lines`, {
          ...bun,
          lines: [typed('Tea', 2_500)],
        })
      ).reason,
    ).toBe('table_closed');
    // Sent again, what was saved stays a yes.
    expect((await till.ok(`/orders/${order.orderId}/lines`, bun)).lines).toHaveLength(3);
    const place = order.place;
    expect(await shop.ask().takeOrder(parcel({ channel: 'dine_in', place }))).toEqual(
      no('table_closed'),
    );
  });

  test('held for a table: nobody hears of it, and it goes where they sit when it is placed', async () => {
    const shop = await world.restaurant(['tables']);
    const till = await shop.till();
    const held = await till.ok('/orders', at({ draft: true }));
    expect(held).toMatchObject({ stage: 'draft', kind: 'table' });
    world.fakes().tables.move(held.place?.sittingId ?? '', sampleTables.t2);
    const placed = await till.ok(`/orders/${held.orderId}/place`, {});
    expect(placed).toMatchObject({ stage: 'accepted', token: null, place: { name: 'T2' } });
    world.fakes().tables.free(placed.place?.sittingId ?? '');
    const replay = await till.call('POST', `/orders/${held.orderId}/place`, {});
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-idempotent-replay')).toBe('true');

    const second = await till.ok('/orders', at({ draft: true }));
    world.fakes().tables.free(second.place?.sittingId ?? '');
    expect((await till.refused(`/orders/${second.orderId}/place`, {})).reason).toBe('table_closed');
  });

  test('sent again after a lost reply, it is a yes wherever the party sits by now', async () => {
    const shop = await world.restaurant(['tables']);
    const one = await shop.till('waiter', 'One');
    const two = await shop.till('waiter', 'Two');
    const { tables } = world.fakes();
    const first = await one.ok('/orders', at());
    const party = first.place?.sittingId ?? '';
    // This phone did not know yet that somebody sits there, so its own sitting is never used.
    const input = at();
    const again = async () => {
      const res = await two.call('POST', '/orders', input);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.headers.get('x-idempotent-replay')).toBe('true');
      return res.body.order.place;
    };
    expect((await two.ok('/orders', input)).place).toEqual(first.place);
    expect(await again()).toEqual(first.place);

    tables.move(party, sampleTables.t2);
    await shop.hear('tables.sitting.moved', party);
    expect(await again()).toMatchObject({ name: 'T2', sittingId: party });

    const other = await one.ok('/orders', at());
    const into = other.place?.sittingId ?? '';
    tables.merge(party, into);
    await shop.hear('tables.sitting.merged', party);
    expect(await again()).toMatchObject({ name: 'T1', sittingId: into });
    expect((await one.call('GET', '/orders')).body.total).toBe(3);

    // With no table at all it is another order.
    const parcelInput = { ...input, table: null, token: await two.token() };
    expect((await two.refused('/orders', parcelInput)).reason).toBe('id_used');
  });

  test('a repeat at a table asks no other dock again', async () => {
    const shop = await world.restaurant(['menu', 'tables']);
    const till = await shop.till();
    const input = at({ lines: [chosen(sample.dosa)], totalPaise: 12_000 });
    const first = await till.ok('/orders', input);
    const { tables, menu } = world.fakes();
    const asked = () => [tables.asked.length, menu.asked.length];
    const before = asked();
    tables.free(first.place?.sittingId ?? '');
    expect(await till.ok('/orders', input)).toEqual(first);
    expect(asked()).toEqual(before);
  });
});

test('says which lines came together, without internet or not, and from which outlet', async () => {
  const shop = await world.restaurant();
  const till = await shop.till('waiter', 'One');
  const order = await till.take();
  const change = randomUUID();
  await till.add(order, [typed('Tea')], 5_000, change);
  const read = async (orderId: string) => {
    const answer = await shop.ask().readOrder({ orderId });
    if (!answer.ok) throw new Error('Not found');
    return answer.value;
  };
  const both = await read(order.orderId);
  expect(both.outletId).toBe(shop.outletId);
  expect(both.lines.map((l) => l.added)).toMatchObject([
    { with: order.orderId, offline: false },
    { with: change, offline: false },
  ]);

  // As the device names them, so that both ask for the same slip.
  const [id, more] = [randomUUID(), randomUUID()];
  const token = await till.token();
  const body = { channel: 'parcel', note: null, place: null, token, lines: [orderLine()] };
  expect(await shop.sync('add', till.deviceId, body, { id })).toBe('saved');
  const extra = { orderId: id, lines: [orderLine({ name: 'Bun' })] };
  const madeAt = new Date(world.clock.now.getTime() - 60_000);
  expect(await shop.sync('add_lines', till.deviceId, extra, { id: more, madeAt })).toBe('saved');
  const late = await read(id);
  expect(late.outletId).toBe(shop.outletId);
  expect(late.lines.map((l) => l.added)).toEqual([
    { with: id, offline: true, at: world.clock.now.toISOString() },
    // When it was made, and not when it arrived.
    { with: more, offline: true, at: madeAt.toISOString() },
  ]);
});

describe('paid on a bill', () => {
  test('a mark is undone with its payment, and the others stay', async () => {
    const shop = await world.restaurant();
    const { deviceId } = await shop.till();
    const orders = shop.ask(staff(shop, 'waiter', deviceId));
    const input = parcel();
    const { orderId } = input;
    await orders.takeOrder(input);
    const [line] = input.lines;
    const total = line?.linePaise ?? 0;
    const mark = async (amountPaise: number) => {
      const changeId = randomUUID();
      const answer = await orders.markPaid({ changeId, orderId, amountPaise, method: 'cash' });
      return { markId: changeId, paid: answer.ok && answer.value.markedPaid };
    };
    const undo = (...markIds: string[]) =>
      orders.undoPaid({ changeId: randomUUID(), orderId, markIds });
    const part = await mark(total - 1);
    const rest = await mark(1);
    expect([part.paid, rest.paid]).toEqual([false, true]);

    const undone = { ok: true, value: { orderId, markedPaid: false } };
    expect(await undo(part.markId)).toEqual(undone);
    // A repeat, and a mark that never was, change nothing.
    expect(await undo(part.markId, randomUUID())).toEqual(undone);
    expect((await mark(total)).paid).toBe(true);

    const kitchen = shop.ask(staff(shop, 'kitchen'));
    const ask = { changeId: randomUUID(), orderId, markIds: [rest.markId] };
    expect(await kitchen.undoPaid(ask)).toEqual(no('not_allowed'));
    const other = await world.restaurant();
    expect(await other.ask(staff(other, 'waiter')).undoPaid(ask)).toEqual(no('not_found'));
    expect(await orders.readOrder({ orderId })).toMatchObject({ value: { markedPaid: true } });
  });
});
