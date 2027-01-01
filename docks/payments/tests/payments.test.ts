import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { NOON, orderLine, payment, paymentsWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = paymentsWorld();
const DAY = '2026-12-28';

describe('taking money', () => {
  test('cash, UPI and card pay a bill in parts, with the change that was given', async () => {
    const shop = await world.restaurant();
    const [till, waiter] = [await shop.till(), await shop.till('waiter')];
    const { billId } = shop.bill();
    expect(await till.read(billId)).toMatchObject({ owedPaise: 50_000, duePaise: 50_000 });

    const id = randomUUID();
    const part = { duePaise: 50_000, tenderedPaise: 50_000 };
    const first = await till.pay(billId, 20_000, part, id);
    expect(first).toMatchObject({ paidPaise: 20_000, duePaise: 30_000, overPaise: 0 });
    expect(first.payments[0]).toMatchObject({ id, method: 'cash', tenderedPaise: 50_000 });
    expect(await shop.events()).toEqual([]);

    // Sent again, it counts once. With another amount it is another payment.
    const again = await till.call('POST', '/payments', payment(billId, 20_000, part), id);
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect(again.body.bill.paidPaise).toBe(20_000);
    expect(await till.refused('/payments', payment(billId, 10_000, part), id)).toEqual({
      reason: 'id_used',
    });

    await waiter.pay(billId, 10_000, { duePaise: 30_000, method: 'card', reference: '4242' });
    const done = await waiter.pay(billId, 20_000, { method: 'upi', reference: '436512345678' });
    expect(done).toMatchObject({ duePaise: 0, paidPaise: 50_000 });
    expect(Object.values(done.people).sort()).toHaveLength(2);
    expect(await shop.events()).toEqual([billId]);
  });

  test('the amount on the screen has to be right, and more only by card or UPI when meant', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    const send = (changes: object) => till.refused('/payments', payment(billId, 50_000, changes));
    expect(await send({ duePaise: 40_000 })).toEqual({ reason: 'due_changed', duePaise: 50_000 });
    const more = { amountPaise: 60_000, duePaise: 50_000 };
    const tooMuch = { reason: 'paid_more', duePaise: 50_000 };
    expect(await send({ ...more, more: true })).toEqual(tooMuch);
    expect(await send({ ...more, method: 'card' })).toEqual(tooMuch);
    const over = await till.pay(billId, 60_000, { duePaise: 50_000, method: 'card', more: true });
    expect(over).toMatchObject({ duePaise: 0, overPaise: 10_000 });
    expect(await till.get('/bills?show=over')).toMatchObject({ total: 1, totalPaise: 10_000 });
    // Nothing is left to pay, so nobody pays it twice.
    expect(await send({ duePaise: 50_000 })).toEqual({ reason: 'due_changed', duePaise: 0 });
  });

  test('two tills at one moment: one of them is told that it is paid', async () => {
    const shop = await world.restaurant();
    const tills = [await shop.till(), await shop.till()];
    const { billId } = shop.bill();
    const answers = await Promise.all(
      tills.map((t) => t.call('POST', '/payments', payment(billId, 50_000))),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect((await tills[0]?.read(billId))?.paidPaise).toBe(50_000);
  });

  test('never a whole card number, and nothing that does not belong together', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    for (const wrong of [
      { method: 'card', reference: '4111111111111111' },
      { method: 'cash', reference: '1234' },
      { method: 'cash', tenderedPaise: 100 },
      { method: 'card', tenderedPaise: 60_000 },
      { amountPaise: 0 },
      { amountPaise: -500 },
      { method: 'cheque' },
    ]) {
      const res = await till.call('POST', '/payments', payment(billId, 50_000, wrong));
      expect(res.status, JSON.stringify(wrong)).toBe(400);
    }
  });

  test('a void or unknown bill takes no money', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill({ isVoid: true, payablePaise: 0 });
    expect(await till.refused('/payments', payment(billId, 100))).toEqual({ reason: 'bill_void' });
    expect(await till.refused('/payments', payment(randomUUID(), 100))).toEqual({
      reason: 'bill_missing',
    });
    expect((await till.call('GET', `/bills/${randomUUID()}`)).status).toBe(404);
  });
});

describe('taking a payment back, and giving money back', () => {
  test('a wrong payment is taken back with a manager’s PIN and stays in the list', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    const paid = await till.pay(billId, 50_000);
    const paymentId = paid.payments[0]?.id ?? '';
    const path = `/payments/${paymentId}/reverse`;
    const needed = { reason: 'needs_approval', action: 'payments.reverse', amountPaise: 50_000 };
    expect(await till.refused(path, { reason: 'Typed twice', approvalId: null })).toEqual(needed);
    const other = await shop.approve(till, randomUUID(), 50_000);
    expect(await till.refused(path, { reason: 'Typed twice', approvalId: other })).toEqual(needed);

    const recordId = randomUUID();
    const yes = await shop.approve(till, paymentId, 50_000);
    const undone = await till.reverse(paymentId, yes, recordId);
    expect(undone).toMatchObject({ duePaise: 50_000, paidPaise: 0 });
    expect(undone.payments[0]?.reversed).toMatchObject({ reason: 'Wrong amount' });
    // The same try again changes nothing, and another finds it gone.
    expect(await till.reverse(paymentId, yes, recordId)).toMatchObject({ paidPaise: 0 });
    expect(await till.refused(path, { reason: 'x', approvalId: null })).toEqual({
      reason: 'reversed_already',
    });
    // Paid again, it is news again.
    await till.pay(billId, 50_000);
    expect(await shop.events()).toEqual([billId, billId]);
  });

  test('after a refund the guest gets back what is too much, and no more', async () => {
    const shop = await world.restaurant();
    const [till, waiter] = [await shop.till(), await shop.till('waiter')];
    const { billId } = shop.bill();
    const paid = await till.pay(billId, 50_000);
    const back = { method: 'cash', amountPaise: 12_000 };
    const path = `/bills/${billId}/returns`;
    expect(await till.refused(path, back)).toEqual({ reason: 'more_than_over', overPaise: 0 });
    shop.bill({ billId, refundedPaise: 12_000 });
    await shop.billEvent('changed', billId);
    expect(await till.get('/bills?show=over')).toMatchObject({ total: 1, totalPaise: 12_000 });
    expect((await waiter.call('POST', path, back)).status).toBe(403);
    const id = randomUUID();
    expect(await till.ok(path, back, id)).toMatchObject({ overPaise: 0, paidPaise: 38_000 });
    expect(await till.ok(path, back, id)).toMatchObject({ paidPaise: 38_000 });
    expect(await till.refused(path, back)).toMatchObject({ reason: 'more_than_over' });
    expect((await till.get('/bills?show=over')).total).toBe(0);
    // Part of it went back, so it did come in.
    const manager = await shop.till('manager');
    expect(
      await manager.refused(`/payments/${paid.payments[0]?.id}/reverse`, {
        ...{ reason: 'x', approvalId: null },
      }),
    ).toEqual({ reason: 'given_back' });
  });

  test('an owner on their own computer reads and takes back, but takes no money', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    const paid = await till.pay(billId, 50_000);
    expect((await shop.money.call('POST', '/payments', payment(billId, 100))).status).toBe(401);
    expect(await shop.money.reverse(paid.payments[0]?.id ?? '')).toMatchObject({ paidPaise: 0 });
  });
});

describe('beside bills and orders', () => {
  test('what was paid on a bill counts for the one that corrects it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const old = shop.bill();
    await till.pay(old.billId, 50_000);
    const now = shop.bill({ totalPaise: 60_000, replaces: [old.billId] });
    shop.bill({ billId: old.billId, isVoid: true, payablePaise: 0, replacedBy: now.billId });
    await shop.billEvent('changed', old.billId);
    await shop.billEvent('issued', now.billId);
    for (const id of [old.billId, now.billId]) {
      expect(await till.read(id)).toMatchObject({ billId: now.billId, duePaise: 10_000 });
    }
    expect((await till.get('/bills?show=open')).bills).toMatchObject([
      { billId: now.billId, owedPaise: 60_000, paidPaise: 50_000 },
    ]);
    // From a screen that still shows the old bill.
    expect(await till.pay(old.billId, 10_000)).toMatchObject({ duePaise: 0 });
    expect(await shop.events()).toEqual([old.billId, now.billId]);
  });

  test('a paid bill marks its orders as paid, each once and for its own part', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const orderId = randomUUID();
    await world.orders.calls.takeOrder({
      ...{ changeId: randomUUID(), orderId, channel: 'dine_in', place: null, note: null },
      lines: [orderLine(40_000), orderLine(10_000)],
    });
    const isMarked = async () => {
      const answer = await world.orders.calls.readOrder({ orderId });
      return answer.ok && answer.value.markedPaid;
    };
    const about = (linesPaise: number) => ({
      ...{ orderIds: [orderId], orders: [{ orderId, linesPaise }], totalPaise: linesPaise },
    });
    const [big, small] = [shop.bill(about(40_000)), shop.bill(about(10_000))];
    const paid = await till.pay(big.billId, 40_000);
    expect(await isMarked()).toBe(false);
    // Taken back and paid again, the first part is not marked a second time.
    await (await shop.till('manager')).reverse(paid.payments[0]?.id ?? '');
    await till.pay(big.billId, 40_000);
    expect(await isMarked()).toBe(false);
    const rest = await till.pay(small.billId, 10_000, { method: 'upi' });
    expect(await isMarked()).toBe(true);
    // Each bill undoes only its own part, and the order is paid again once the bill is.
    await (await shop.till('manager')).reverse(rest.payments[0]?.id ?? '');
    expect(await isMarked()).toBe(false);
    await till.pay(small.billId, 10_000);
    expect(await isMarked()).toBe(true);
  });

  test('what staff marked as paid themselves stays when a payment is taken back', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const orderId = randomUUID();
    await world.orders.calls.takeOrder({
      ...{ changeId: randomUUID(), orderId, channel: 'parcel', place: null, note: null },
      lines: [orderLine(50_000)],
    });
    world.orders.markPaid(orderId);
    const orders = [{ orderId, linesPaise: 50_000 }];
    const paid = await till.pay(shop.bill({ orderIds: [orderId], orders }).billId, 50_000);
    await (await shop.till('manager')).reverse(paid.payments[0]?.id ?? '');
    const answer = await world.orders.calls.readOrder({ orderId });
    expect(answer.ok && answer.value.markedPaid).toBe(true);
  });

  test('a bill of nothing is paid at once, and an unpaid one is on the list', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const free = shop.bill({ totalPaise: 0 });
    const open = shop.bill();
    await shop.billEvent('issued', free.billId);
    await shop.billEvent('issued', open.billId);
    expect(await shop.events()).toEqual([free.billId]);
    expect(await till.get('/bills?show=open')).toMatchObject({
      ...{ total: 1, totalPaise: 50_000, next: null },
      bills: [{ billId: open.billId }],
    });
  });

  test('without Orders the bill is paid all the same', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await shop.turn('orders', false);
    const orderId = randomUUID();
    const orders = [{ orderId, linesPaise: 50_000 }];
    const { billId } = shop.bill({ orderIds: [orderId], orders });
    expect(await till.pay(billId, 50_000)).toMatchObject({ duePaise: 0 });
  });

  test('others ask how far a bill is paid and what moved in a time', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    await till.pay(billId, 20_000, { duePaise: 50_000 });
    const paid = await till.pay(billId, 30_000, { method: 'upi' });
    expect(await shop.ask.readPaid({ billId })).toMatchObject({
      value: { isPaid: true, paidPaise: 50_000, methods: ['cash', 'upi'] },
    });
    expect(await shop.ask.isTakingPayments({})).toEqual({ ok: true, value: { taking: true } });
    expect(await shop.ask.readPaid({ billId: randomUUID() })).toMatchObject({
      refusal: { reason: 'not_found' },
    });
    world.clock.now = new Date(NOON.getTime() + 3_600_000);
    await (await shop.till('manager')).reverse(paid.payments[1]?.id ?? '');
    world.clock.now = NOON;
    const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000).toISOString();
    const moves = async (from: number, to: number, deviceIds: string[] | null) => {
      const window = { from: at(from), to: at(to), deviceIds, staffIds: null };
      const answer = await shop.ask.sumMoves(window);
      return answer.ok ? answer.value.rows : [];
    };
    expect(await moves(0, 1, [till.deviceId])).toHaveLength(2);
    expect(await moves(1, 120, [till.deviceId])).toEqual([]);
    expect(await moves(1, 120, null)).toMatchObject([
      { method: 'upi', takenPaise: 0, reversedPaise: 30_000, reversedCount: 1 },
    ]);
    expect(await moves(-1, 0, null)).toEqual([]);
    expect(await shop.ask.sumDays({ fromDay: DAY, toDay: DAY })).toMatchObject({
      value: {
        rows: [
          { day: DAY, method: 'cash', takenPaise: 20_000, reversedPaise: 0 },
          { day: DAY, method: 'upi', takenPaise: 30_000, reversedPaise: 30_000 },
        ],
      },
    });
  });
});

describe('what Shifts asks', () => {
  test('cash once for each time it moved, in the order in which it was saved', async () => {
    const shop = await world.restaurant();
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    const first = await till.pay(shop.bill().billId, 50_000);
    await till.pay(shop.bill().billId, 50_000, { method: 'upi' });
    const { billId } = shop.bill({ totalPaise: 20_000 });
    await till.pay(billId, 20_000);
    shop.bill({ billId, payablePaise: 15_000 });
    await till.ok(`/bills/${billId}/returns`, { method: 'cash', amountPaise: 5_000 });
    const paymentId = first.payments[0]?.id ?? '';
    await manager.reverse(paymentId);
    // For something that is no bill: only the drawer hears of it.
    const who = { staffId: shop.people.manager, deviceId: till.deviceId, role: 'manager' as const };
    const other = (amountPaise: number, way: 'in' | 'out') =>
      shop.askAs(who).recordCash({ changeId: randomUUID(), amountPaise, way });
    expect((await other(9_000, 'in')).ok).toBe(true);
    expect((await other(4_000, 'out')).ok).toBe(true);
    // Typed wrongly, and undone at another device. What was never recorded is not undone either.
    const [wrongId, undoId] = [randomUUID(), randomUUID()];
    const office = { ...who, deviceId: manager.deviceId };
    const undo = (undoes: string, changeId: string = randomUUID()) =>
      shop.askAs(office).recordCash({ changeId, amountPaise: 700, way: 'out', undoes });
    await shop.askAs(who).recordCash({ changeId: wrongId, amountPaise: 700, way: 'in' });
    expect((await undo(wrongId, undoId)).ok).toBe(true);
    expect((await undo(randomUUID())).ok).toBe(true);
    const seen = [];
    let after: { savedAt: string; moveId: string | null } = {
      ...{ savedAt: new Date(Date.now() - 600_000).toISOString(), moveId: null },
    };
    for (;;) {
      const answer = await shop.ask.listCash({ after, limit: 1 });
      const [move] = answer.ok ? answer.value.moves : [];
      if (move === undefined) break;
      seen.push(move);
      after = { savedAt: move.savedAt, moveId: move.moveId };
    }
    const at = NOON.toISOString();
    expect(seen.splice(4)).toMatchObject([
      { kind: 'taken', amountPaise: 9_000, paymentId: null, staffId: shop.people.manager },
      { kind: 'returned', amountPaise: 4_000, paymentId: null },
      { kind: 'taken', amountPaise: 700, moveId: wrongId, paymentId: null },
      { kind: 'reversed', amountPaise: 700, moveId: undoId, paymentId: wrongId },
    ]);
    const sums = await shop.ask.sumDays({ fromDay: DAY, toDay: DAY });
    expect(JSON.stringify(sums)).not.toContain('9000');
    expect(seen).toMatchObject([
      { kind: 'taken', moveId: paymentId, amountPaise: 50_000, deviceId: till.deviceId, at },
      { kind: 'taken', amountPaise: 20_000, paymentId: null },
      { kind: 'returned', amountPaise: 5_000 },
      { kind: 'reversed', amountPaise: 50_000, paymentId, deviceId: manager.deviceId },
    ]);
  });

  test('cash that is no bill is undone in the drawer of the outlet that counted it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const there = await shop.openOutlet();
    const role = 'manager' as const;
    const here = shop.askAs({
      ...{ staffId: shop.people.manager, deviceId: till.deviceId, role, outletId: shop.outletId },
    });
    const second = shop.askAs({
      ...{ staffId: there.manager.staffId, deviceId: there.manager.id, role },
      outletId: there.outletId,
    });
    const both = { amountPaise: 700 };
    const ids = { here: randomUUID(), there: randomUUID() };
    await here.recordCash({ ...both, changeId: ids.here, way: 'in' });
    await second.recordCash({ ...both, changeId: ids.there, way: 'in' });
    await second.recordCash({ ...both, changeId: randomUUID(), way: 'out', undoes: ids.here });
    await here.recordCash({ ...both, changeId: randomUUID(), way: 'out', undoes: ids.there });
    const after = { savedAt: new Date(Date.now() - 600_000).toISOString(), moveId: null };
    for (const [ask, id] of [[here, ids.here] as const, [second, ids.there] as const]) {
      const answer = await ask.listCash({ after, limit: 10 });
      expect(answer.ok && answer.value.moves).toMatchObject([
        { kind: 'taken', moveId: id },
        { kind: 'reversed', paymentId: id },
      ]);
    }
  });

  test('the bills that are not paid, and whether payments are recorded at all', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const [one, two] = [shop.bill({ label: 'T4' }), shop.bill()];
    await till.pay(one.billId, 10_000, { duePaise: 50_000 });
    await shop.billEvent('issued', two.billId);
    expect(await shop.ask.listUnpaid({ limit: 1 })).toMatchObject({
      value: { total: 2, totalPaise: 90_000, bills: [{ duePaise: expect.any(Number) }] },
    });
    expect((await shop.ask.isTakingPayments({})).ok).toBe(true);
  });
});

describe('without internet', () => {
  test('money that was taken is always kept, and staff hear what is odd', async () => {
    const shop = await world.restaurant();
    const waiter = await shop.till('waiter');
    const take = await shop.offline(waiter);
    const { billId } = shop.bill();
    expect(await take(billId, 50_000)).toBe('saved');
    expect(await take(billId, 50_000)).toMatch(/: paid_more$/);
    expect(await waiter.read(billId)).toMatchObject({ overPaise: 50_000 });
    const gone = shop.bill({ isVoid: true, payablePaise: 0 });
    expect(await take(gone.billId, 100)).toMatch(/: bill_void$/);
  });

  test('a payment that arrives before its bill finds it, also when that was billed twice', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const take = await shop.offline(till);
    const late = randomUUID();
    expect(await take(late, 50_000)).toMatch(/: bill_missing$/);
    shop.bill({ billId: late });
    await shop.billEvent('issued', late);
    expect(await till.read(late)).toMatchObject({ duePaise: 0, paidPaise: 50_000 });

    const [twice, counts] = [randomUUID(), shop.bill()];
    await take(twice, 50_000);
    shop.bill({ billId: twice, isVoid: true, payablePaise: 0, replacedBy: counts.billId });
    await shop.billEvent('changed', twice);
    expect(await till.read(counts.billId)).toMatchObject({ duePaise: 0, paidPaise: 50_000 });
    expect(await shop.events()).toEqual([late, counts.billId]);
  });
});

describe('who may do what', () => {
  test('a waiter takes money for one bill and sees no day; a cook sees nothing', async () => {
    const shop = await world.restaurant();
    const [waiter, cook, cashier] = [
      await shop.till('waiter'),
      await shop.till('kitchen'),
      await shop.till(),
    ];
    const { billId } = shop.bill();
    await waiter.pay(billId, 50_000);
    for (const path of ['/day?day=2026-12-28', '/payments', '/bills?show=open']) {
      expect((await waiter.call('GET', path)).status, path).toBe(403);
      expect((await cashier.call('GET', path)).status, path).toBe(200);
    }
    for (const path of [`/bills/${billId}`, '/settings']) {
      expect((await cook.call('GET', path)).status, path).toBe(403);
    }
    expect((await cook.call('POST', '/payments', payment(billId, 100))).status).toBe(403);
  });

  test('the day by method and person, and the list of payments page by page', async () => {
    const shop = await world.restaurant();
    const [waiter, till] = [await shop.till('waiter'), await shop.till()];
    for (const paise of [100, 200, 300])
      await waiter.pay(shop.bill({ totalPaise: paise }).billId, paise);
    await till.pay(shop.bill().billId, 50_000, { method: 'upi' });
    const { rows, people } = await till.get(`/day?day=${DAY}`);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(
      expect.objectContaining({ method: 'cash', takenPaise: 600, takenCount: 3 }),
    );
    expect(Object.keys(people)).toHaveLength(2);
    const seen = [];
    let after = '';
    for (;;) {
      const page = await till.get(`/payments?day=${DAY}&limit=3${after}`);
      expect(page.total).toBe(4);
      seen.push(...page.payments.map((p: { id: string }) => p.id));
      if (page.next === null) break;
      after = `&after=${page.next}`;
    }
    expect(new Set(seen).size).toBe(4);
    expect((await till.get('/day?day=2026-12-27')).rows).toEqual([]);
  });

  test('only the owner says where UPI money goes, and each change is kept', async () => {
    const shop = await world.restaurant();
    const manager = await shop.till('manager');
    const waiter = await shop.till('waiter');
    expect(await waiter.get('/settings')).toEqual({ upiId: null });
    const set = { upiId: 'cafe.test@okbank' };
    expect((await manager.call('POST', '/settings', set)).status).toBe(403);
    expect((await shop.money.call('POST', '/settings', set)).body).toEqual(set);
    expect((await shop.money.call('POST', '/settings', { upiId: 'not an id' })).status).toBe(400);
    expect(await waiter.get('/settings')).toEqual(set);
    await shop.money.call('POST', '/settings', { upiId: null });
    expect(await waiter.get('/settings')).toEqual({ upiId: null });
    const kept = await world.superuser(`SELECT 1 FROM dk_payments_settings WHERE tenant_id = $1`, [
      shop.tenantId,
    ]);
    expect(kept).toHaveLength(2);
  });

  test('another restaurant sees and changes nothing', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    const till = await mine.till();
    const paid = await till.pay(mine.bill().billId, 50_000);
    const other = await theirs.till('manager');
    expect((await other.get('/payments')).total).toBe(0);
    expect((await other.get(`/day?day=${DAY}`)).rows).toEqual([]);
    const path = `/payments/${paid.payments[0]?.id}/reverse`;
    expect(await other.refused(path, { reason: 'x', approvalId: null })).toEqual({
      reason: 'not_found',
    });
  });
});

describe('the dock itself', () => {
  test('a payment is never changed or deleted, also not by the app itself', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const paid = await till.pay(shop.bill().billId, 50_000);
    const id = paid.payments[0]?.id;
    const { dataDb } = world.get();
    const { sql } = await import('drizzle-orm');
    for (const change of [
      sql`UPDATE dk_payments_payments SET amount_paise = 1 WHERE id = ${id}`,
      sql`DELETE FROM dk_payments_payments WHERE id = ${id}`,
    ]) {
      await expect(
        dataDb.withTenant({ tenantId: shop.tenantId }, (tx) => tx.execute(change)),
      ).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    await expect(
      world.superuser('UPDATE dk_payments_payments SET amount_paise = 1 WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  test('off, stopped with Billing or not approved: old payments are read, no money is taken', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId } = shop.bill();
    await till.pay(billId, 20_000, { duePaise: 50_000 });
    const state = async () => {
      const read = await till.call('GET', '/payments');
      const write = await till.call('POST', '/payments', payment(billId, 30_000));
      return [read.headers.get('x-dock-state'), read.status, write.status];
    };
    for (const [dockId, name] of [
      ['billing', 'missing_dependency'],
      ['payments', 'off'],
    ] as const) {
      await shop.turn(dockId, false);
      expect(await state()).toEqual([name, 200, 403]);
      await shop.turn(dockId, true);
    }
    await world.setSwitch(shop.tenantId, 'payments', { approved: false, enabled: true });
    expect(await state()).toEqual(['unapproved', 403, 403]);
    await shop.turn('payments', true);
    expect(await state()).toEqual(['on', 200, 200]);
  });

  test('turning it off names the bills that are not paid', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { billId, number } = shop.bill();
    await till.pay(billId, 20_000, { duePaise: 50_000 });
    const res = await shop.money.send('POST', '/api/docks/payments/disable', {});
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain(`Bill ${number} is not paid`);
  });

  test('its records match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});

test('what a customer pays later settles a bill without being money, and goes first when the bill is less', async () => {
  const shop = await world.restaurant();
  const till = await shop.till('cashier');
  const { billId } = shop.bill();
  const ask = shop.askAs({
    staffId: shop.people.manager,
    deviceId: till.deviceId,
    role: 'manager',
  });
  const put = (amountPaise: number, duePaise: number, changeId = randomUUID()) =>
    ask.putOnAccount({ changeId, billId, amountPaise, duePaise });
  const no = (reason: string, more = {}) => ({ ok: false, refusal: { reason, ...more } });

  await till.pay(billId, 20_000, { duePaise: 50_000 });
  expect(await put(30_000, 50_000)).toEqual(no('due_changed', { duePaise: 30_000 }));
  expect(await put(30_001, 30_000)).toEqual(no('more_than_due'));
  expect(await shop.events()).toEqual([]);
  const id = randomUUID();
  const done = { ok: true, value: { billId, duePaise: 0 } };
  expect(await put(30_000, 30_000, id)).toEqual(done);
  // Sent again, it counts once.
  expect(await put(30_000, 30_000, id)).toEqual(done);
  expect(await shop.events()).toEqual([billId]);
  expect(await till.read(billId)).toMatchObject({
    ...{ duePaise: 0, paidPaise: 50_000, accountPaise: 30_000, overPaise: 0 },
  });
  const day = await shop.ask.sumDays({ fromDay: DAY, toDay: DAY });
  expect(day).toMatchObject({ value: { rows: [{ method: 'cash', takenPaise: 20_000 }] } });

  // 35 of the 50 rupees are refunded: 30 were never paid, so only 5 go back.
  shop.bill({ billId, refundedPaise: 35_000 });
  expect(await shop.ask.readAccount({ billId })).toMatchObject({
    value: { onAccountPaise: 30_000, overPaise: 35_000, duePaise: 0 },
  });
  const back = { method: 'cash', amountPaise: 6_000 };
  expect(await till.refused(`/bills/${billId}/returns`, back)).toEqual({
    ...{ reason: 'more_than_over', overPaise: 5_000 },
  });
  const off = (amountPaise: number) =>
    shop.ask.takeOffAccount({ changeId: randomUUID(), billId, amountPaise });
  expect(await off(30_001)).toEqual(no('more_than_on_account'));
  expect(await off(30_000)).toEqual(done);
  expect(await till.ok(`/bills/${billId}/returns`, { ...back, amountPaise: 5_000 })).toMatchObject({
    ...{ paidPaise: 15_000, accountPaise: 0, overPaise: 0 },
  });

  shop.bill({ billId, isVoid: true, payablePaise: 0 });
  expect(await put(1_000, 0)).toEqual(no('bill_void'));
  const other = await world.restaurant();
  expect(await other.ask.readAccount({ billId: randomUUID() })).toEqual(no('not_found'));
});
