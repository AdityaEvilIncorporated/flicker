import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import type { StaffView } from '../api/store';
import { chosen, orderInput, orderLine, ordersWorld, TODAY, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = ordersWorld();

describe('alone, at the counter', () => {
  test('pay first: it waits for the money, then goes to the kitchen and is collected', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take({
      lines: [typed('Tea', 2_000, { amount: { unit: 'piece', count: 3 } }), typed('Bun', 2_500)],
      totalPaise: 8_500,
    });
    expect(order).toMatchObject({
      stage: 'waiting',
      kind: 'counter',
      place: null,
      token: 'A-1',
      tokenDay: TODAY,
      payFirst: true,
      markedPaid: false,
      totalPaise: 8_500,
    });
    // No other dock hears of an order that still waits.
    expect(await shop.events(order.orderId)).toEqual([]);
    expect(await till.refused(`/orders/${order.orderId}/stage`, { stage: 'accepted' })).toEqual({
      reason: 'not_paid',
    });

    const paid = await till.pay(order);
    expect(paid).toMatchObject({ stage: 'accepted', markedPaid: true, closedAt: null });
    await till.step(order, 'preparing');
    await till.step(order, 'ready');
    const done = await till.step(order, 'collected');
    expect(done).toMatchObject({ stage: 'collected', closedAt: expect.any(String) });
    expect((await shop.events(order.orderId)).sort()).toEqual([
      'accepted',
      'marked_paid',
      'stage_changed',
      'stage_changed',
      'stage_changed',
    ]);
    const { body } = await till.call('GET', `/orders/${order.orderId}`);
    expect(body.stages.map((s: { stage: string }) => s.stage)).toEqual([
      'waiting',
      'accepted',
      'preparing',
      'ready',
      'collected',
    ]);
  });

  test('pay later, or kitchen at once: the settings decide', async () => {
    const later = await world.restaurant();
    await later.setting({ counterPayFirst: false });
    const till = await later.till();
    const order = await till.take();
    expect(order).toMatchObject({ stage: 'accepted', payFirst: false });
    // A small place hands it over without tapping the steps between, and is paid after.
    const eaten = await till.step(order, 'collected');
    expect(eaten).toMatchObject({ stage: 'collected', markedPaid: false, closedAt: null });
    expect((await till.pay(order)).closedAt).not.toBeNull();

    const atOnce = await world.restaurant();
    await atOnce.setting({ kitchenAfterPayment: false });
    const other = await atOnce.till();
    const cooking = await other.take();
    expect(cooking).toMatchObject({ stage: 'accepted', payFirst: true });
    // Pay first still means that nobody walks off with it unpaid.
    const path = `/orders/${cooking.orderId}/stage`;
    expect((await other.refused(path, { stage: 'collected' })).reason).toBe('not_paid');
    await other.pay(cooking);
    expect((await other.step(cooking, 'collected')).stage).toBe('collected');
  });

  test('parcel and phone orders have no table, and a phone order is paid at pickup', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('manager');
    const parcel = await till.take({ channel: 'parcel' });
    expect(parcel).toMatchObject({ kind: 'parcel', stage: 'waiting', token: 'A-1' });

    const customerId = randomUUID();
    await shop.owner.send('POST', '/api/customers', { id: customerId, name: 'A regular' });
    const pickupAt = '2026-12-28T15:30:00.000Z';
    const phone = await till.take({ channel: 'parcel', phone: { customerId, pickupAt } });
    expect(phone).toMatchObject({
      kind: 'phone',
      stage: 'accepted',
      token: 'A-2',
      customerId,
      pickupAt,
    });
    const unknown = orderInput({
      token: await till.token(),
      phone: { customerId: randomUUID(), pickupAt: null },
    });
    expect((await till.refused('/orders', unknown)).reason).toBe('customer_not_found');
    // Another restaurant's customer is as good as none.
    const next = await (await world.restaurant()).till('manager');
    const theirs = orderInput({
      token: await next.token(),
      phone: { customerId, pickupAt: null },
    });
    expect((await next.refused('/orders', theirs)).reason).toBe('customer_not_found');
  });

  test('a practice order goes the whole way, is marked, and uses up no token', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const body = orderInput({ practice: true });
    const practice = await till.ok('/orders', body);
    expect(practice).toMatchObject({
      practice: true,
      token: null,
      tokenDay: null,
      kind: 'counter',
      stage: 'waiting',
    });
    // Sent again it is the same one, and a real order cannot take its id.
    expect((await till.ok('/orders', body)).orderId).toBe(practice.orderId);
    expect(await till.refused('/orders', { ...body, practice: false })).toEqual({
      reason: 'id_used',
    });

    await till.pay(practice);
    for (const stage of ['preparing', 'ready', 'collected']) await till.step(practice, stage);
    // Other docks see the mark too.
    const seen = await shop.ask().readOrder({ orderId: practice.orderId });
    expect(seen).toMatchObject({ ok: true, value: { practice: true, stage: 'collected' } });
    // The next real order, also one that the server numbers, starts at 1.
    expect(await till.take()).toMatchObject({ token: 'A-1', practice: false });
  });

  test('Tables says whether an order at a table is practice, not whoever sends it', async () => {
    const shop = await world.restaurant(['tables']);
    const till = await shop.till();
    const { tables } = world.fakes();
    await tables.calls.openPractice({ changeId: randomUUID() });
    const at = (tableId: string) => ({ tableId, sittingId: randomUUID() });
    const body = orderInput({ table: at(sampleTables.p1) });
    const practice = await till.ok('/orders', body);
    expect(practice).toMatchObject({ practice: true, token: null, place: { name: 'Practice 1' } });
    expect((await till.ok('/orders', body)).orderId).toBe(practice.orderId);
    const real = await till.ok('/orders', orderInput({ table: at(sampleTables.t1) }));
    expect(real.practice).toBe(false);

    // The same from another dock, whatever it says about a table.
    const take = async (sittingId: string, kind: 'table' | 'spot', said?: boolean) => {
      const orderId = randomUUID();
      const input = {
        ...{ changeId: orderId, orderId, channel: 'dine_in' as const, note: null },
        place: { kind, placeId: sampleTables.t1, name: 'T1', sittingId },
        lines: [orderLine()],
        ...(said === undefined ? {} : { practice: said }),
      };
      expect(await shop.ask().takeOrder(input)).toMatchObject({ ok: true });
      // Sent again, it is the same one.
      expect(await shop.ask().takeOrder(input)).toMatchObject({ ok: true });
      return (await till.read(orderId)).practice;
    };
    expect(await take(real.place?.sittingId ?? '', 'table', true)).toBe(false);
    expect(await take(practice.place?.sittingId ?? '', 'table')).toBe(true);
    // A place that Tables does not know, such as one of QR ordering's own.
    expect(await take(randomUUID(), 'spot', true)).toBe(true);
    expect(await take(randomUUID(), 'spot')).toBe(false);
    // None of them used up a token.
    expect((await till.take()).token).toBe('A-1');
  });

  test('a practice order is never at a table, on the phone, held, numbered or turned real', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    for (const more of [
      { table: { tableId: randomUUID(), sittingId: randomUUID() } },
      { phone: { customerId: null, pickupAt: null } },
      { draft: true },
      { token: await till.token() },
    ]) {
      const res = await till.call('POST', '/orders', orderInput({ practice: true, ...more }));
      expect(res.status, JSON.stringify(more)).toBe(400);
    }
    const { orderId } = await till.ok('/orders', orderInput({ practice: true }));
    // Nor has it a page that a customer could open.
    expect((await till.call('POST', '/links', { orderId })).status).toBe(404);
    await expect(
      withClient(world.cluster.url('flicker_app', 'data'), async (c) => {
        await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
        await c.query(`UPDATE dk_orders_orders SET practice = false WHERE id = $1`, [orderId]);
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  test('something by weight costs its weight, and a wrong total saves nothing', async () => {
    const till = await (await world.restaurant()).till();
    const sweets = typed('Sweets', 33_350, { amount: { unit: 'gram', grams: 10 } });
    const input = orderInput({ token: await till.token(), lines: [sweets], totalPaise: 333 });
    expect(await till.refused('/orders', input)).toEqual({
      reason: 'total_changed',
      totalPaise: 334,
      lines: [{ lineId: sweets.lineId, linePaise: 334 }],
    });
    expect((await till.call('GET', `/orders/${input.id}`)).status).toBe(404);
    expect((await till.ok('/orders', { ...input, totalPaise: 334 })).totalPaise).toBe(334);
  });
});

describe('stages', () => {
  test('only allowed steps, and none after it is finished', async () => {
    const shop = await world.restaurant();
    await shop.setting({ counterPayFirst: false });
    const till = await shop.till();
    const order = await till.take();
    const path = `/orders/${order.orderId}/stage`;
    // 'served' is for tables.
    for (const stage of ['draft', 'waiting', 'served', 'cancelled']) {
      expect(await till.refused(path, { stage })).toEqual({
        reason: 'wrong_step',
        stage: 'accepted',
      });
    }
    await till.step(order, 'ready');
    // Something was missing after all.
    expect((await till.step(order, 'preparing')).stage).toBe('preparing');
    expect((await till.refused(path, { stage: 'accepted' })).reason).toBe('wrong_step');
    await till.step(order, 'collected');
    for (const stage of ['accepted', 'preparing', 'ready', 'served', 'cancelled']) {
      expect((await till.refused(path, { stage })).reason).toBe('wrong_step');
    }
    const more = { lines: [typed('Bun', 2_500)], totalPaise: 2_500 };
    expect((await till.refused(`/orders/${order.orderId}/lines`, more)).reason).toBe(
      'order_closed',
    );
    expect(
      (await till.refused(`/orders/${order.orderId}/cancel`, { reason: 'Too late' })).reason,
    ).toBe('order_closed');
  });

  test('a held order is known to nobody until it is placed', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const remindAt = '2026-12-28T06:45:00.000Z';
    const held = await till.ok('/orders', orderInput({ draft: true, remindAt }));
    expect(held).toMatchObject({ stage: 'draft', token: null, remindAt });
    expect((await till.refused(`/orders/${held.orderId}/paid`, { totalPaise: 5_000 })).reason).toBe(
      'not_placed',
    );
    await till.add(held, [typed('Bun', 2_500)], 2_500);
    expect(await shop.events(held.orderId)).toEqual([]);

    const token = await till.token();
    const asBegun = async () => {
      const seen = await shop.ask().readOrder({ orderId: held.orderId });
      return seen.ok ? seen.value.begunAt : undefined;
    };
    const begunAt = await asBegun();
    expect(begunAt).toBeDefined();
    const placed = await till.ok(`/orders/${held.orderId}/place`, { token });
    // Billing asks this while it is read-only: placed late, but begun before.
    expect(await asBegun()).toBe(begunAt);
    expect(placed).toMatchObject({ stage: 'waiting', token: 'A-1', totalPaise: 7_500 });
    // Tapped twice.
    const again = await till.call('POST', `/orders/${held.orderId}/place`, { token });
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect(again.body.order.token).toBe('A-1');
  });
});

describe('lines are added and never changed', () => {
  test('adding makes a paid order unpaid and a ready one not ready', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take();
    await till.pay(order);
    await till.step(order, 'ready');
    const more = await till.add(order, [typed('Bun', 2_500, { course: 2, hold: true })], 2_500);
    expect(more).toMatchObject({
      stage: 'preparing',
      markedPaid: false,
      markedPaidPaise: 5_000,
      totalPaise: 7_500,
    });
    expect(more.lines.map((l) => [l.name, l.course, l.hold])).toEqual([
      ['Tea', null, false],
      ['Bun', 2, true],
    ]);
    expect(await shop.events(order.orderId)).toContain('lines_added');
    // An old screen still shows the first total.
    expect(await till.refused(`/orders/${order.orderId}/paid`, { totalPaise: 5_000 })).toEqual({
      reason: 'total_changed',
      totalPaise: 7_500,
    });
    expect(await till.pay(more)).toMatchObject({ markedPaid: true, markedPaidPaise: 7_500 });
  });

  describe('a table settled in one step', () => {
    const ask = (orders: readonly StaffView[], method = 'upi') => ({
      method,
      orders: orders.map((o) => ({
        orderId: o.orderId,
        markId: randomUUID(),
        totalPaise: o.totalPaise,
      })),
    });

    const settle = async (
      by: { call: (method: string, path: string, body: object) => Promise<{ body: unknown }> },
      body: object,
    ) => {
      const answer = (await by.call('POST', '/orders/paid', body)).body as { orders?: StaffView[] };
      expect(answer.orders).toBeDefined();
      return answer.orders ?? [];
    };

    test('each order gets one mark, however often it is sent', async () => {
      const shop = await world.restaurant();
      const till = await shop.till('manager');
      const waiter = await shop.till('waiter');
      const orders = [await till.take(), await till.take()];
      const body = ask(orders);
      const paid = await settle(waiter, body);
      expect(paid).toHaveLength(2);
      for (const o of paid) {
        expect(o).toMatchObject({ markedPaid: true, markedPaidPaise: 5_000, paidMethods: ['upi'] });
      }
      // The same again, at once with another till that never heard of it, and with other ids.
      await Promise.all([settle(waiter, body), settle(till, ask([...orders].reverse(), 'cash'))]);
      await settle(till, ask(orders, 'cash'));
      // An answer that was lost: the device then saves it under the same ids.
      for (const { orderId, markId, totalPaise } of body.orders) {
        await shop.sync(
          'mark_paid',
          waiter.deviceId,
          { orderId, amountPaise: totalPaise, method: 'upi' },
          { id: markId },
        );
      }
      for (const { orderId } of orders) {
        expect(await till.read(orderId)).toMatchObject({
          markedPaidPaise: 5_000,
          paidMethods: ['upi'],
        });
      }
    });

    test('at a practice table it is never real money in the activity log', async () => {
      const shop = await world.restaurant(['tables']);
      const till = await shop.till('manager');
      await world.fakes().tables.calls.openPractice({ changeId: randomUUID() });
      const table = { tableId: sampleTables.p1, sittingId: randomUUID() };
      const order = await till.ok('/orders', orderInput({ table }));
      const [paid] = await settle(till, ask([order]));
      expect(paid).toMatchObject({ practice: true, markedPaid: true });
      const logged = await world.superuser<{ action: string }>(
        `SELECT action FROM activity_log WHERE record_id = $1 AND action LIKE '%paid'`,
        [order.orderId],
      );
      expect(logged).toEqual([{ action: 'orders.practice_marked_paid' }]);
    });

    test('two tills at once count it once', async () => {
      const shop = await world.restaurant();
      const [one, two] = [await shop.till('manager'), await shop.till('waiter')];
      const orders = [await one.take(), await one.take(), await one.take()];
      await Promise.all([settle(one, ask(orders)), settle(two, ask([...orders].reverse()))]);
      for (const { orderId } of orders) {
        expect((await one.read(orderId)).markedPaidPaise).toBe(5_000);
      }
    });

    test('nothing is marked when one of them cannot be', async () => {
      const shop = await world.restaurant();
      const till = await shop.till();
      const [first, second] = [await till.take(), await till.take()];
      const body = ask([first, second]);
      await till.add(second, [typed('Bun', 2_500)], 2_500);
      expect(await till.refused('/orders/paid', body)).toMatchObject({ reason: 'total_changed' });
      expect((await till.read(first.orderId)).markedPaid).toBe(false);

      // Another restaurant's order is not there.
      const other = await (await world.restaurant()).till();
      const theirs = await other.take();
      expect(await till.refused('/orders/paid', ask([first, theirs]))).toEqual({
        reason: 'not_found',
      });
      expect((await till.read(first.orderId)).markedPaid).toBe(false);
      expect((await other.read(theirs.orderId)).markedPaid).toBe(false);
      // One order twice would be two payments.
      const twice = ask([first, first]);
      expect((await till.call('POST', '/orders/paid', twice)).status).toBe(400);
    });

    test('only the rest is counted on an order that was paid in part', async () => {
      const shop = await world.restaurant();
      const till = await shop.till();
      const order = await till.take();
      await till.pay(order);
      const more = await till.add(order, [typed('Bun', 2_500)], 2_500);
      const orders = await settle(till, ask([more], 'card'));
      expect(orders[0]).toMatchObject({ markedPaidPaise: 7_500, paidMethods: ['card'] });
    });
  });

  test('the database itself refuses to change or delete what was recorded', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await till.pay(await till.take());
    await withClient(world.cluster.url('flicker_app', 'data'), async (c) => {
      const attempt = async (text: string) => {
        await c.query('BEGIN');
        try {
          await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [shop.tenantId]);
          return (await c.query(text)).rowCount;
        } catch (err) {
          return (err as { code?: string }).code;
        } finally {
          await c.query('ROLLBACK');
        }
      };
      expect(await attempt(`UPDATE dk_orders_orders SET updated_at = now()`)).toBe(1);
      expect(await attempt(`UPDATE dk_orders_lines SET line_paise = 0, unit_paise = 0`)).toBe(
        '42501',
      );
      expect(await attempt(`UPDATE dk_orders_paid_marks SET amount_paise = 0`)).toBe('42501');
      expect(await attempt(`UPDATE dk_orders_orders SET note = 'x'`)).toBe('42501');
      for (const { table } of await world.superuser<{ table: string }>(
        `SELECT relname AS table FROM pg_class WHERE relname LIKE 'dk\\_orders\\_%' AND relkind = 'r'`,
      )) {
        expect(await attempt(`SELECT count(*) FROM ${table}`), table).toBe(1);
        // Marks of which phone is looking are no record, and are removed after a day.
        if (table === 'dk_orders_watchers') continue;
        expect(await attempt(`DELETE FROM ${table}`), table).toBe('42501');
      }
    });
    const other = await till.take();
    const otherLine = other.lines[0]?.lineId;
    const first = (await till.call('GET', '/orders')).body.orders.find(
      (o: { orderId: string }) => o.orderId !== other.orderId,
    );
    await expect(
      world.superuser(
        `INSERT INTO dk_orders_cancelled_lines (tenant_id, order_id, line_id, reason, cancelled_at)
         VALUES ($1, $2, $3, 'Wrong order', now())`,
        [shop.tenantId, first.orderId, otherLine],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  test('an order is full at 200 lines', async () => {
    const till = await (await world.restaurant()).till();
    const many = (n: number) => Array.from({ length: n }, (_, i) => typed(`Item ${i}`, 100));
    const order = await till.take({ lines: many(199), totalPaise: 19_900 });
    const path = `/orders/${order.orderId}/lines`;
    expect((await till.refused(path, { lines: many(2), totalPaise: 200 })).reason).toBe(
      'order_full',
    );
    expect((await till.add(order, many(1), 100)).lines).toHaveLength(200);
  });
});

describe('cancelling', () => {
  test('before it is accepted a reason is enough', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take({
      lines: [typed('Tea'), typed('Bun', 2_500)],
      totalPaise: 7_500,
    });
    const path = `/orders/${order.orderId}/lines/${order.lines[0]?.lineId}/cancel`;
    expect((await till.call('POST', path, {})).status).toBe(400);
    expect((await till.call('POST', path, { reason: '  ' })).status).toBe(400);
    const less = await till.ok(path, { reason: 'Changed their mind' });
    expect(less).toMatchObject({ stage: 'waiting', totalPaise: 2_500 });
    // Still there, with its reason.
    expect(less.lines[0]?.cancelled).toMatchObject({ reason: 'Changed their mind' });
    const gone = await till.ok(`/orders/${order.orderId}/cancel`, { reason: 'Left' });
    expect(gone).toMatchObject({ stage: 'cancelled', totalPaise: 0 });
    expect(gone.lines.map((l) => l.cancelled?.reason)).toEqual(['Changed their mind', 'Left']);
    expect(gone.closedAt).not.toBeNull();
  });

  test('once accepted it needs a manager, for this line and this amount', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take({
      lines: [typed('Tea'), typed('Bun', 2_500)],
      totalPaise: 7_500,
    });
    await till.pay(order);
    const [tea, bun] = order.lines;
    if (tea === undefined || bun === undefined) throw new Error('Two lines');
    const path = `/orders/${order.orderId}/lines/${tea.lineId}/cancel`;
    const reason = 'Wrong entry';
    const wrong = [
      null,
      randomUUID(),
      await shop.approve(till, bun.lineId, tea.linePaise),
      await shop.approve(till, tea.lineId, tea.linePaise - 1),
    ];
    for (const approvalId of wrong) {
      expect((await till.refused(path, { reason, approvalId })).reason).toBe('needs_approval');
    }
    const approvalId = await shop.approve(till, tea.lineId, tea.linePaise);
    const less = await till.ok(path, { reason, approvalId });
    expect(less).toMatchObject({ stage: 'accepted', totalPaise: 2_500, markedPaidPaise: 7_500 });
    // A second device that cancels the same line gets a yes and changes nothing.
    const again = await till.call('POST', path, { reason: 'Another reason' });
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect(again.body.order.lines[0].cancelled.reason).toBe(reason);

    // The manager's own till needs no second PIN, and the last line takes the order with it.
    const boss = await shop.till('manager');
    const done = await boss.ok(`/orders/${order.orderId}/lines/${bun.lineId}/cancel`, { reason });
    expect(done.stage).toBe('cancelled');
    expect((await shop.events(order.orderId)).slice(-3).sort()).toEqual([
      'cancelled',
      'line_cancelled',
      'line_cancelled',
    ]);
    const saved = await world.superuser(
      `SELECT approved_by FROM dk_orders_cancelled_lines WHERE order_id = $1 ORDER BY created_at`,
      [order.orderId],
    );
    expect(saved).toEqual([{ approved_by: shop.people.manager }, { approved_by: null }]);
    const log = await world.superuser(
      `SELECT action, amount_paise::int AS paise, approved_by FROM activity_log
        WHERE record_id = $1 AND action LIKE 'orders.%' ORDER BY at, id`,
      [order.orderId],
    );
    expect(log).toEqual([
      { action: 'orders.marked_paid', paise: 7_500, approved_by: null },
      { action: 'orders.line_cancelled', paise: 5_000, approved_by: shop.people.manager },
      { action: 'orders.line_cancelled', paise: 2_500, approved_by: null },
    ]);
  });

  test('the whole order takes one approval, for all that is left', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take();
    await till.pay(order);
    const path = `/orders/${order.orderId}/cancel`;
    expect((await till.refused(path, { reason: 'Left' })).reason).toBe('needs_approval');
    const approvalId = await shop.approve(till, order.orderId, 5_000);
    expect((await till.ok(path, { reason: 'Left', approvalId })).stage).toBe('cancelled');
  });
});

describe('tokens', () => {
  test('each device has its letter and counts by itself', async () => {
    const shop = await world.restaurant();
    const one = await shop.till('waiter', 'One');
    const two = await shop.till('waiter', 'Two');
    expect([(await one.take()).token, (await two.take()).token]).toEqual(['A-1', 'B-1']);
    expect((await one.take()).token).toBe('A-2');

    const given = await one.token();
    expect(given).toEqual({ day: TODAY, letter: 'A', number: 3 });
    const with_ = (token: object | null) => orderInput({ token });
    expect((await one.refused('/orders', with_(null))).reason).toBe('token_needed');
    expect(await one.refused('/orders', with_({ ...given, number: 2 }))).toEqual({
      reason: 'token_taken',
      next: 3,
    });
    // Neither another device's letter nor another day.
    expect((await two.refused('/orders', with_(given))).reason).toBe('wrong_letter');
    expect((await one.refused('/orders', with_({ ...given, day: '2026-12-27' }))).reason).toBe(
      'wrong_day',
    );
  });

  test('numbers start again at midnight in India', async () => {
    const till = await (await world.restaurant()).till();
    world.clock.now = new Date('2026-12-28T18:29:59Z');
    const late = await till.token();
    expect((await till.take()).tokenDay).toBe('2026-12-28');
    world.clock.now = new Date('2026-12-28T18:30:01Z');
    // Given out a moment before midnight, sent a moment after.
    const lagging = await till.ok('/orders', orderInput({ token: { ...late, number: 2 } }));
    expect(lagging).toMatchObject({ token: 'A-2', tokenDay: '2026-12-28' });
    expect(await till.take()).toMatchObject({ token: 'A-1', tokenDay: '2026-12-29' });
  });

  test('a letter that another device has or had is refused', async () => {
    const shop = await world.restaurant();
    const one = await shop.till('manager', 'One');
    const two = await shop.till('manager', 'Two');
    const waiter = await shop.till('waiter', 'Three');
    const change = (at: typeof one, letter: string) =>
      at.call('POST', '/tokens/letter', { letter });
    expect((await change(waiter, 'K')).status).toBe(403);
    for (const bad of ['I', 'O', 'a', 'ABCD', ''])
      expect((await change(one, bad)).status).toBe(400);
    // Two has not taken an order yet, but B is what it would get.
    expect((await change(one, 'B')).body.refusal.reason).toBe('letter_taken');
    expect((await one.take()).token).toBe('A-1');
    expect((await change(one, 'K')).body).toEqual({ day: TODAY, letter: 'K', next: 1 });
    expect((await one.take()).token).toBe('K-1');
    expect((await change(two, 'A')).body.refusal.reason).toBe('letter_taken');
    // Its own old letter goes on where it stopped.
    expect((await change(one, 'A')).body).toEqual({ day: TODAY, letter: 'A', next: 2 });
  });

  test('a new device whose own letter is taken gets another one', async () => {
    const shop = await world.restaurant();
    const one = await shop.till('manager', 'One');
    await one.call('POST', '/tokens/letter', { letter: 'B' });
    const two = await shop.till('waiter', 'Two');
    const { letter } = await two.token();
    expect(['A', 'B']).not.toContain(letter);
    expect((await two.take()).token).toBe(`${letter}-1`);
  });

  test('an owner without a shared device gets numbers from the server, also many at once', async () => {
    const shop = await world.restaurant();
    const taken = await Promise.all(
      Array.from({ length: 12 }, () => shop.orders.ok('/orders', orderInput())),
    );
    expect(taken.map((o) => o.token).sort()).toEqual(
      Array.from({ length: 12 }, (_, i) => `W-${i + 1}`).sort(),
    );
  });
});

describe('sent twice', () => {
  test('one order, however often and from wherever it is sent', async () => {
    const shop = await world.restaurant();
    const one = await shop.till('waiter', 'One');
    const two = await shop.till('waiter', 'Two');
    const input = orderInput({ token: await one.token() });
    const results = await Promise.all([
      one.call('POST', '/orders', input),
      one.call('POST', '/orders', input),
      two.call('POST', '/orders', { ...input, token: await two.token() }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
    const tokens = results.map((r) => r.body.order.token);
    expect(new Set(tokens).size).toBe(1);
    expect(results.filter((r) => r.headers.get('x-idempotent-replay') === 'true')).toHaveLength(2);
    const { body } = await one.call('GET', '/orders');
    expect([body.total, body.orders[0].lines.length]).toEqual([1, 1]);

    // The same id with something else in it is a mistake, and never replaces the first.
    const [line] = input.lines;
    for (const lines of [
      [typed('Coffee')],
      [{ ...line, amount: { unit: 'piece', count: 2 } }],
      [line, typed('Coffee', 0)],
      [{ ...line, course: 2 }],
      [{ ...line, course: 2, hold: true }],
      [{ ...line, typed: { name: 'Tea', unitPaise: 5_000, taxClass: 'gst_5' } }],
    ]) {
      const other = { ...input, lines };
      expect((await one.refused('/orders', other)).reason).toBe('id_used');
    }
    for (const different of [
      { channel: 'parcel' },
      { note: 'Different note' },
      { phone: { customerId: null, pickupAt: null } },
      { draft: true, token: null },
    ]) {
      expect((await one.refused('/orders', { ...input, ...different })).reason).toBe('id_used');
    }

    // A held order retried after being placed still replays for draft: true and refuses draft: false.
    const held = orderInput({ draft: true });
    await one.ok('/orders', held);
    await one.ok(`/orders/${held.id}/place`, { token: await one.token() });
    const draftReplay = await one.call('POST', '/orders', held);
    expect(draftReplay.status).toBe(200);
    expect(draftReplay.headers.get('x-idempotent-replay')).toBe('true');
    expect((await one.refused('/orders', { ...held, draft: false })).reason).toBe('id_used');
  });

  test('the same lines, payment or step sent again changes nothing', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take();
    const bunLine = typed('Bun', 2_500, { course: 1, hold: true });
    const bun = { lines: [bunLine], totalPaise: 2_500 };
    const path = `/orders/${order.orderId}`;
    await Promise.all([till.ok(`${path}/lines`, bun), till.ok(`${path}/lines`, bun)]);
    expect((await till.read(order.orderId)).lines).toHaveLength(2);
    for (const changed of [
      { ...bunLine, course: 2 },
      { ...bunLine, hold: false },
      { ...bunLine, typed: { name: 'Bun', unitPaise: 2_500, taxClass: 'gst_5' } },
    ]) {
      expect(
        (await till.refused(`${path}/lines`, { lines: [changed], totalPaise: 2_500 })).reason,
      ).toBe('id_used');
    }

    const changeId = randomUUID();
    const total = { totalPaise: 7_500 };
    await till.ok(`${path}/paid`, total, changeId);
    expect((await till.refused(`${path}/paid`, { totalPaise: 7_000 }, changeId)).reason).toBe(
      'id_used',
    );
    await Promise.all([till.ok(`${path}/paid`, total, changeId), till.ok(`${path}/paid`, total)]);
    expect((await till.read(order.orderId)).markedPaidPaise).toBe(7_500);
    await Promise.all([till.step(order, 'ready'), till.step(order, 'ready')]);
    const { body } = await till.call('GET', path);
    expect(body.stages.map((s: { stage: string }) => s.stage)).toEqual([
      'waiting',
      'accepted',
      'ready',
    ]);
  });

  test("lines cannot be added under the order's own id", async () => {
    const till = await (await world.restaurant()).till();
    const input = orderInput({ token: await till.token() });
    const order = await till.ok('/orders', input);
    const bun = { lines: [typed('Bun', 2_500)], totalPaise: 2_500 };
    const path = `/orders/${order.orderId}/lines`;
    expect((await till.refused(path, bun, order.orderId)).reason).toBe('id_used');
    await till.ok(path, bun);
    expect((await till.ok('/orders', input)).lines).toHaveLength(2);
  });

  test('a line belongs to one order for ever', async () => {
    const till = await (await world.restaurant()).till();
    const line = typed('Tea');
    await till.take({ lines: [line] });
    const stolen = orderInput({ token: await till.token(), lines: [line] });
    expect((await till.refused('/orders', stolen)).reason).toBe('id_used');
    // Nothing of it was kept, not even its token.
    expect((await till.call('GET', `/orders/${stolen.id}`)).status).toBe(404);
    expect((await till.take()).token).toBe('A-2');
  });
});

describe('with Menu', () => {
  test('prices come from there, also for choices, variants and weight', async () => {
    const till = await (await world.restaurant(['menu'])).till();
    const order = await till.take({
      lines: [
        chosen(sample.dosa, {
          choices: [{ choiceId: sample.cheese, count: 2 }],
          amount: { unit: 'piece', count: 2 },
          note: 'extra crispy',
          course: 1,
        } as object),
        chosen(sample.coffee, { variantId: sample.coffeeLarge }),
        chosen(sample.tikka, { amount: { unit: 'gram', grams: 250 } }),
      ],
      totalPaise: 36_000 + 5_000 + 22_500,
    });
    expect(order.lines.map((l) => [l.name, l.variantName, l.linePaise, l.taxClass])).toEqual([
      ['Masala Dosa', null, 36_000, 'gst_5'],
      ['Filter Coffee', 'Large', 5_000, 'gst_5'],
      ['Paneer Tikka', null, 22_500, 'gst_5'],
    ]);
    expect(order.lines[0]).toMatchObject({ note: 'extra crispy', course: 1, hold: false });
  });

  test('a changed price or something sold out is shown before anything is saved', async () => {
    const till = await (await world.restaurant(['menu'])).till();
    world.fakes().menu.edit(sample.dosa, { unitPaise: 13_000 });
    const input = orderInput({
      token: await till.token(),
      lines: [chosen(sample.dosa)],
      totalPaise: 12_000,
    });
    expect(await till.refused('/orders', input)).toMatchObject({
      reason: 'total_changed',
      totalPaise: 13_000,
    });
    // A price from the screen is not even read.
    const cheap = { ...input, lines: [{ ...input.lines[0], linePaise: 1 }] };
    expect((await till.call('POST', '/orders', cheap)).status).toBe(400);
    world.fakes().menu.edit(sample.dosa, { soldOut: true });
    expect(await till.refused('/orders', input)).toMatchObject({
      reason: 'items_refused',
      problems: [{ problem: 'sold_out', soldOutId: sample.dosa }],
    });
  });

  test('a saved order keeps its price, and a repeat is not priced again', async () => {
    const till = await (await world.restaurant(['menu'])).till();
    const input = orderInput({
      token: await till.token(),
      lines: [chosen(sample.dosa)],
      totalPaise: 12_000,
    });
    await till.ok('/orders', input);
    world.fakes().menu.edit(sample.dosa, { unitPaise: 20_000, name: 'Dosa', soldOut: true });
    const again = await till.ok('/orders', input);
    expect([again.totalPaise, again.lines[0]?.name]).toEqual([12_000, 'Masala Dosa']);
  });

  test('typing a price needs the right to change prices, until Menu is off', async () => {
    const shop = await world.restaurant(['menu']);
    const till = await shop.till();
    expect((await till.refused('/orders', orderInput({ token: await till.token() }))).reason).toBe(
      'use_the_menu',
    );
    const boss = await shop.till('manager');
    expect((await boss.take()).totalPaise).toBe(5_000);

    await shop.turn('menu', false);
    expect((await till.take()).totalPaise).toBe(5_000);
    const dosa = orderInput({
      token: await till.token(),
      lines: [chosen(sample.dosa)],
      totalPaise: 12_000,
    });
    expect((await till.refused('/orders', dosa)).reason).toBe('menu_is_off');

    await shop.turn('menu', true);
    vi.spyOn(world.fakes().menu.calls, 'priceItems').mockResolvedValueOnce({
      ok: false,
      refusal: { reason: 'not_allowed' },
    });
    expect((await till.call('POST', '/orders', dosa)).status).toBe(403);
  });
});

describe('the dock itself', () => {
  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant();
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      // The matrix itself asks without a sign-in when it turns the dock on or off.
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? shop.session
          : world.get().staff.resolveTenantSession(c),
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: async (tenantId, dockId, flags) => {
        await world.setSwitch(tenantId, dockId, flags);
      },
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/orders/orders', {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/json',
            'x-record-id': id,
            'x-email-session': shop.ownerKey,
          },
          body: JSON.stringify(orderInput({ id })),
        }),
      probeRead: (app) =>
        app.request('/api/docks/orders/orders', {
          headers: { 'x-email-session': shop.ownerKey },
        }),
      readContains: async (res, id) => {
        const { orders } = (await res.json()) as { orders: { orderId: string }[] };
        return orders.some((o) => o.orderId === id);
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });

  test('switched off, old orders stay readable and nothing changes', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take();
    await shop.turn('orders', false);
    expect((await till.read(order.orderId)).stage).toBe('waiting');
    for (const [path, body] of [
      ['/orders', orderInput()],
      [`/orders/${order.orderId}/paid`, { totalPaise: 5_000 }],
      [`/orders/${order.orderId}/cancel`, { reason: 'Left' }],
    ] as const) {
      expect((await till.call('POST', path, body)).status).toBe(403);
    }
    await shop.turn('orders', true);
    expect((await till.pay(order)).stage).toBe('accepted');
  });

  test('another restaurant sees and changes nothing, with the same ids', async () => {
    const mine = await world.restaurant();
    const theirs = await world.restaurant();
    const till = await mine.till();
    const other = await theirs.till('manager');
    const input = orderInput({ token: await till.token() });
    await till.ok('/orders', input);
    const path = `/orders/${input.id}`;
    expect((await other.call('GET', path)).status).toBe(404);
    expect((await other.call('GET', '/orders')).body).toEqual({
      orders: [],
      total: 0,
      next: null,
      rules: { counterPayFirst: true, kitchenAfterPayment: true },
    });
    for (const [end, body] of [
      ['/lines', { lines: [typed('Bun', 0)], totalPaise: 0 }],
      ['/paid', { totalPaise: 5_000 }],
      ['/stage', { stage: 'ready' }],
      ['/cancel', { reason: 'Not mine' }],
      ['/place', {}],
    ] as const) {
      expect((await other.refused(`${path}${end}`, body)).reason, end).toBe('not_found');
    }
    // The same ids there are another order, and both live on.
    await other.token();
    await other.ok('/orders', input);
    await other.pay(await other.read(input.id));
    expect([(await till.read(input.id)).stage, (await other.read(input.id)).stage]).toEqual([
      'waiting',
      'accepted',
    ]);
  });

  test('who may do what', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take();
    await till.pay(order);
    const cook = randomUUID();
    await shop.owner.send('POST', '/api/staff', {
      id: cook,
      name: 'The cook',
      role: 'kitchen',
      pin: '4719',
    });
    await shop.signIn(till, cook, '4719');
    const path = `/orders/${order.orderId}`;
    expect((await till.step(order, 'ready')).stage).toBe('ready');
    // Orders have amounts and names. A cook has the tickets of the kitchen.
    for (const read of ['/orders', '/orders?open=false', path, '/preorders']) {
      expect((await till.call('GET', read)).status, read).toBe(403);
    }
    for (const [to, body] of [
      ['/orders', orderInput()],
      [`${path}/stage`, { stage: 'collected' }],
      [`${path}/paid`, { totalPaise: 5_000 }],
      [`${path}/lines`, { lines: [typed('Bun', 0)], totalPaise: 0 }],
      [`${path}/cancel`, { reason: 'No' }],
    ] as const) {
      expect((await till.call('POST', to, body)).status, to).toBe(403);
    }
    await shop.signIn(till, shop.cashierId, '8264');
    expect((await till.step(order, 'collected')).stage).toBe('collected');
  });

  test('a waiter has the open orders, and not the sales or the lists of customers', async () => {
    const shop = await world.restaurant();
    const waiter = await shop.till('waiter');
    const order = await waiter.take();
    const customerId = randomUUID();
    await shop.owner.send('POST', '/api/customers', { id: customerId, name: 'A regular' });
    expect((await waiter.call('GET', '/orders')).body.total).toBe(1);
    expect((await waiter.read(order.orderId)).orderId).toBe(order.orderId);
    for (const path of ['/orders?open=false', '/preorders']) {
      expect((await waiter.call('GET', path)).status, path).toBe(403);
      expect((await shop.orders.call('GET', path)).status, path).toBe(200);
    }
    const accept = `/preorders/${order.orderId}/accept`;
    expect((await waiter.call('POST', accept, {})).status).toBe(403);
    const phone = { customerId, pickupAt: null };
    const named = orderInput({ token: await waiter.token(), channel: 'parcel', phone });
    expect((await waiter.call('POST', '/orders', named)).status).toBe(403);
  });

  test('pages reach every order once, and turning it off counts all open ones', async () => {
    const shop = await world.restaurant();
    await world.superuser(
      `INSERT INTO dk_orders_orders (tenant_id, id, channel, stage, source, placed_at, created_at, closed_at)
       SELECT $1, gen_random_uuid(), 'parcel', 'accepted', 'event', now(),
              timestamptz '2026-12-28' + (n / 3) * interval '1 microsecond',
              CASE WHEN n > 120 THEN now() END
         FROM generate_series(1, 130) n`,
      [shop.tenantId],
    );
    await world.superuser(
      `INSERT INTO dk_orders_lines (tenant_id, id, order_id, position, added_with, name, unit, quantity,
                                    unit_paise, line_paise, added_at)
       SELECT tenant_id, gen_random_uuid(), id, 1, id, 'Tea', 'piece', 1, 100, 100, now()
         FROM dk_orders_orders WHERE tenant_id = $1`,
      [shop.tenantId],
    );
    const ids = new Set<string>();
    let after: string | null = null;
    let pages = 0;
    do {
      const query: string = after === null ? '' : `?after=${after}`;
      const { body } = await shop.orders.call('GET', `/orders${query}`);
      expect(body.total).toBe(120);
      for (const o of body.orders) ids.add(o.orderId);
      after = body.next;
      pages += 1;
    } while (after !== null && pages < 9);
    expect([ids.size, pages]).toEqual([120, 3]);
    expect((await shop.orders.call('GET', '/orders?open=false')).body.total).toBe(10);
    const off = await shop.owner.send('POST', '/api/docks/orders/disable', {});
    expect(off.status).toBe(409);
    const said = (await off.json()) as { openItems: unknown[]; openItemsTotal: number };
    expect([said.openItems.length, said.openItemsTotal]).toEqual([50, 120]);
  });

  test("the owner's download has the orders, their tokens and why something was cancelled", async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const order = await till.take({ note: 'By the window' });
    await till.ok(`/orders/${order.orderId}/cancel`, { reason: 'Left early' });
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const file = (name: string) => strFromU8(files[`dk_orders_${name}.csv`] ?? new Uint8Array());
    expect(file('orders')).toMatch(/number_day,number_letter,number,/);
    expect(file('orders')).toContain('2026-12-28,A,1');
    expect(file('orders')).toContain('By the window');
    expect(file('lines')).toContain('Tea');
    expect(file('cancelled_lines')).toContain('Left early');
  });
});
