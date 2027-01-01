import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { sampleTables } from '@flicker/schemas/testing';
import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { NOON, orderLine, shiftsWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = shiftsWorld();
const { payments, bar } = world.fakes;
const DAY = '2026-12-28';
const after = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);

beforeEach(() => {
  world.clock.now = NOON;
  payments.setSwitch('on');
  // Most restaurants have no bar.
  bar.setSwitch('not_approved');
});

const paid = (amountPaise: number, approvalId: string | null = null) => ({
  ...{ kind: 'paid', amountPaise, reason: 'Milk', approvalId },
});

describe('a drawer', () => {
  test('is opened with a count, and closed against what should be in it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const id = randomUUID();
    const shift = await till.open(500_000, id);
    expect(shift).toMatchObject({ id, openingPaise: 500_000, closedAt: null, sums: null });

    world.clock.now = after(10);
    till.takes(1_050_000);
    const wrong = till.takes(20_000);
    const { staffId, deviceId } = till;
    const at = after(11).toISOString();
    const about = { staffId, deviceId, at };
    payments.move({ moveId: randomUUID(), kind: 'returned', amountPaise: 50_000, ...about });
    payments.move({
      ...{ moveId: randomUUID(), kind: 'reversed', paymentId: wrong, amountPaise: 20_000 },
      ...{ staffId, deviceId: randomUUID(), at },
    });
    await till.ok(`/shifts/${id}/moves`, paid(4_000));
    await till.ok(`/shifts/${id}/moves`, { ...paid(10_000), kind: 'added', reason: 'Change' });

    world.clock.now = after(600);
    const closed = await till.close(id, 1_496_000);
    expect(closed).toMatchObject({
      sums: {
        cashPaise: 1_000_000,
        paidPaise: 4_000,
        addedPaise: 10_000,
        expectedPaise: 1_506_000,
      },
      ...{ countedPaise: 1_496_000, differencePaise: -10_000, reason: null, latePaise: 0 },
    });
    const why = { reason: 'Gave too much change' };
    expect(await till.ok(`/shifts/${id}/reason`, why)).toMatchObject(why);
    expect(await till.refused(`/shifts/${id}/reason`, { reason: 'Another' })).toEqual({
      reason: 'reason_given',
    });
  });

  test('only who sees reports learns what should be in it while it is open', async () => {
    const shop = await world.restaurant();
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    const { id } = await till.open();
    till.takes(77_700);
    for (const path of ['/now', `/shifts/${id}`]) {
      const seen = await till.get(path);
      expect(seen.shift.sums, path).toBeNull();
      expect(JSON.stringify(seen), path).not.toMatch(/77700|577700/);
    }
    expect((await manager.read(id)).sums).toMatchObject({ expectedPaise: 577_700 });
    // The checks before closing do not give it away either.
    expect(JSON.stringify(await till.get(`/shifts/${id}/checks`))).not.toMatch(/77700/);
  });

  test('one for each counter, also when two people open it at one moment', async () => {
    const shop = await world.restaurant();
    const [till, second] = [await shop.till(), await shop.till()];
    const answers = await Promise.all(
      [1, 2].map((n) => till.call('POST', '/shifts', { openingPaise: n * 100 })),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    await second.open();
    expect((await till.get('/now')).others).toHaveLength(1);
    // The owner's own browser is no counter.
    expect((await shop.money.call('POST', '/shifts', { openingPaise: 1 })).status).toBe(401);
  });

  test('the same change sent again counts once', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const [id, moveId, closeId] = [randomUUID(), randomUUID(), randomUUID()];
    const send = async (path: string, body: object, recordId: string) => {
      const replay = [];
      for (let i = 0; i < 2; i += 1) {
        const res = await till.call('POST', path, body, recordId);
        expect(res.status).toBe(200);
        replay.push(res.headers.get('x-idempotent-replay'));
      }
      expect(replay).toEqual([null, 'true']);
    };
    await send('/shifts', { openingPaise: 1_000 }, id);
    expect(await till.refused('/shifts', { openingPaise: 2_000 }, id)).toEqual({
      reason: 'id_used',
    });
    await send(`/shifts/${id}/moves`, paid(500), moveId);
    await send(`/shifts/${id}/close`, { countedPaise: 500, salesPaise: null }, closeId);
    expect(await till.read(id)).toMatchObject({ differencePaise: 0 });
  });

  test('once closed nothing changes, and a late payment is shown beside it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(0);
    const taken = till.takes(10_000, after(5));
    world.clock.now = after(60);
    await till.close(id, 10_000);
    for (const [path, body] of [
      [`/shifts/${id}/moves`, paid(100)],
      [`/shifts/${id}/close`, { countedPaise: 1, salesPaise: null }],
    ] as const) {
      expect(await till.refused(path, body)).toEqual({ reason: 'shift_closed' });
    }
    expect(await till.refused(`/shifts/${id}/reason`, { reason: 'None' })).toEqual({
      reason: 'no_difference',
    });
    // Taken before the closing, and heard of after it.
    till.takes(3_000, after(30));
    expect(await till.read(id)).toMatchObject({ latePaise: 3_000, differencePaise: 0 });
    // Taken back later: that cash was never in the drawer.
    const about = { paymentId: taken, amountPaise: 10_000, at: after(70).toISOString() };
    payments.move({ moveId: randomUUID(), kind: 'reversed', ...about });
    expect(await till.read(id)).toMatchObject({
      ...{ latePaise: -7_000, countedPaise: 10_000 },
      sums: { cashPaise: 10_000, expectedPaise: 10_000 },
    });
    const { dataDb } = world.get();
    for (const change of [
      sql`UPDATE dk_shifts_shifts SET counted_paise = 1 WHERE id = ${id}`,
      sql`UPDATE dk_shifts_shifts SET opening_paise = 1 WHERE id = ${id}`,
      sql`DELETE FROM dk_shifts_shifts WHERE id = ${id}`,
      sql`UPDATE dk_shifts_cash SET amount_paise = 1 WHERE id = ${taken}`,
    ]) {
      await expect(
        dataDb.withTenant({ tenantId: shop.tenantId }, (tx) => tx.execute(change)),
      ).rejects.toMatchObject({ cause: { code: '42501' } });
    }
    await expect(
      world.superuser('UPDATE dk_shifts_shifts SET counted_paise = 1 WHERE id = $1', [id]),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('petty cash', () => {
  test('above the limit, or into the safe, needs a manager', async () => {
    const shop = await world.restaurant();
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    const { id } = await till.open();
    const path = `/shifts/${id}/moves`;
    await till.ok(path, paid(50_000));
    const needs = (amountPaise: number) => ({
      ...{ reason: 'needs_approval', action: 'cash.adjust', amountPaise },
    });
    expect(await till.refused(path, paid(50_001))).toEqual(needs(50_001));
    const safe = { kind: 'safe', amountPaise: 200_000, reason: 'Night safe' };
    expect(await till.refused(path, { ...safe, approvalId: null })).toEqual(needs(200_000));

    const moveId = randomUUID();
    const approvalId = await shop.approve(till, moveId, 200_000);
    // For another amount that yes is worth nothing.
    const more = { ...safe, amountPaise: 300_000, approvalId };
    expect(await till.refused(path, more, moveId)).toEqual(needs(300_000));
    const shift = await till.ok(path, { ...safe, approvalId }, moveId);
    expect(shift.moves[1]).toMatchObject({ kind: 'safe', approvedBy: manager.staffId });

    // A manager does it alone, at any counter. Another cashier's counter is not one's own.
    await manager.ok(path, paid(90_000));
    expect(await (await shop.till()).refused(path, paid(100))).toEqual({ reason: 'other_counter' });
  });

  test('a wrong one is taken back, stays in the list, and counts for nothing', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(10_000);
    const moveId = randomUUID();
    await till.ok(`/shifts/${id}/moves`, paid(4_000), moveId);
    const undo = `/moves/${moveId}/undo`;
    expect((await till.refused(undo, { approvalId: null })).reason).toBe('needs_approval');
    const approvalId = await shop.approve(till, moveId, 4_000);
    const shift = await till.ok(undo, { approvalId });
    expect(shift.moves).toMatchObject([{ id: moveId, isUndone: true }]);
    expect(await till.close(id, 10_000)).toMatchObject({ differencePaise: 0 });
    expect(await shop.ask.listPettyCash({ fromDay: DAY, toDay: DAY })).toMatchObject({
      value: { moves: [] },
    });
  });
});

describe('cash that somebody has on them', () => {
  test('moves into the drawer where it is counted, and each rupee is in one place', async () => {
    const shop = await world.restaurant();
    const [till, waiter] = [await shop.till(), await shop.till('waiter')];
    const { id } = await till.open(0);
    world.clock.now = after(5);
    const first = waiter.takes(100_000);
    waiter.takes(20_000);
    till.takes(5_000);
    expect((await till.get('/now')).holders).toEqual([
      { staffId: waiter.staffId, heldPaise: 120_000 },
    ]);
    expect(await waiter.get('/mine')).toMatchObject({ heldPaise: 120_000 });

    const path = `/shifts/${id}/handovers`;
    const give = { staffId: waiter.staffId, heldPaise: 120_000, countedPaise: 119_000 };
    expect(await till.refused(path, { ...give, heldPaise: 100_000, reason: 'x' })).toEqual({
      ...{ reason: 'held_changed', heldPaise: 120_000 },
    });
    expect(await till.refused(path, { ...give, reason: null })).toEqual({
      reason: 'reason_needed',
    });
    const handoverId = randomUUID();
    await till.ok(path, { ...give, reason: 'Coins missing' }, handoverId);
    expect(await waiter.get('/mine')).toMatchObject({
      ...{ heldPaise: 0, handovers: [{ countedPaise: 119_000, expectedPaise: 120_000 }] },
    });

    // Counted wrongly: it goes back to the waiter, and comes again.
    const approvalId = await shop.approve(till, handoverId, 119_000);
    await till.ok(`/handovers/${handoverId}/undo`, { approvalId });
    expect(await waiter.get('/mine')).toMatchObject({ heldPaise: 120_000, handovers: [] });
    await till.ok(path, { ...give, countedPaise: 120_000, reason: null });

    // A payment of theirs that is taken back now follows the cash, and is not held against them.
    payments.move({
      ...{ moveId: randomUUID(), kind: 'reversed', paymentId: first, amountPaise: 100_000 },
      at: after(6).toISOString(),
    });
    // One that arrives now was not handed over yet.
    waiter.takes(700, after(1));
    expect(await waiter.get('/mine')).toMatchObject({ heldPaise: 700 });
    world.clock.now = after(60);
    expect(await till.close(id, 125_000)).toMatchObject({
      differencePaise: 0,
      sums: { cashPaise: 5_000, handedPaise: 120_000 },
    });
  });

  test('cash from before the first shift, or from a long break, is nobody’s to hand over', async () => {
    const shop = await world.restaurant();
    const [till, waiter] = [await shop.till(), await shop.till('waiter')];
    waiter.takes(9_900, after(-60));
    const { id } = await till.open(0);
    expect((await till.get('/now')).holders).toEqual([]);
    await till.close(id, 0);
    waiter.takes(1_000, after(1));
    world.clock.now = after(60);
    expect((await till.get('/now')).holders).toHaveLength(1);
    world.clock.now = after(10 * 24 * 60);
    await till.open(0);
    expect((await till.get('/now')).holders).toEqual([]);
  });
});

describe('before closing', () => {
  test('shows unpaid bills and tables once, who holds cash and who is silent', async () => {
    const shop = await world.restaurant();
    const { tables, orders, billing } = world.fakes;
    const [till, waiter] = [await shop.till(), await shop.till('waiter')];
    const { id } = await till.open(0);
    waiter.takes(1_200);
    const ordered = [];
    for (const tableId of [sampleTables.t1, sampleTables.t2]) {
      const sittingId = randomUUID();
      await tables.calls.openSitting({ changeId: randomUUID(), sittingId, tableId });
      const place = { kind: 'table', placeId: tableId, name: `At ${tableId.at(-1)}`, sittingId };
      const orderId = randomUUID();
      const line = orderLine(1_234);
      await orders.calls.takeOrder({
        ...{ changeId: randomUUID(), orderId, channel: 'dine_in', note: null, lines: [line] },
        place: place as never,
      });
      ordered.push({ orderId, tableId, duePaise: line.linePaise });
    }
    // The first table has its bill already, so it is not named twice.
    const bill = billing.setBill({ billId: randomUUID(), orderIds: [ordered[0]?.orderId ?? ''] });
    payments.open.push({
      ...{ billId: bill.billId, number: bill.number, label: 'T1' },
      ...{ issuedAt: bill.issuedAt, duePaise: 84_000 },
    });
    await world.superuser(
      `UPDATE staff_sessions SET last_seen_at = $2 WHERE tenant_id = $1 AND device_id = $3`,
      [shop.tenantId, after(20), waiter.deviceId],
    );
    world.clock.now = after(60);
    const checks = await till.get(`/shifts/${id}/checks`);
    expect(checks).toMatchObject({
      unpaid: [
        { kind: 'bill', id: bill.billId, name: 'T1', duePaise: 84_000 },
        { kind: 'table', id: ordered[1]?.tableId, duePaise: ordered[1]?.duePaise },
      ],
      unpaidTotal: 2,
      holders: [{ staffId: waiter.staffId, heldPaise: 1_200 }],
      quiet: [{ id: waiter.deviceId, lastSeenAt: after(20).toISOString() }],
    });
    payments.open.length = 0;
    // It warns, and never stops anybody.
    await till.close(id, 0);
  });
});

describe('without Payments', () => {
  test('the cash sales are typed, and without them nothing is compared', async () => {
    const shop = await world.restaurant();
    await shop.turn('payments', false);
    payments.setSwitch('off');
    const till = await shop.till();
    const first = await till.open(1_000);
    expect((await till.get('/now')).knowsSales).toBe(false);
    expect(await till.close(first.id, 5_000)).toMatchObject({
      ...{ differencePaise: null, sums: { expectedPaise: null } },
    });
    const second = await till.open(5_000);
    expect(await till.close(second.id, 9_000, 4_500)).toMatchObject({
      ...{ salesPaise: 4_500, differencePaise: -500, sums: { expectedPaise: 9_500 } },
    });
  });

  test('what Payments knows wins over what is typed', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(0);
    till.takes(700);
    world.clock.now = after(1);
    expect(await till.close(id, 700, 99_999)).toMatchObject({
      ...{ salesPaise: null, differencePaise: 0 },
    });
  });
});

describe('with a bar', () => {
  beforeEach(() => bar.setSwitch('on'));

  test('cash for drinks and for food is in one drawer, each read up to its own mark', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(100_000);
    world.clock.now = after(5);
    till.takes(10_000);
    till.bar(50_000);
    // Reads both, and sets both marks.
    expect((await shop.money.read(id)).sums).toMatchObject({ cashPaise: 60_000 });
    // Saved by Payments long after this, so behind the mark that a shared one would have.
    till.takes(1_000);
    must(payments.moves.at(-1)).savedAt = new Date(Date.now() + 3_600_000).toISOString();
    expect((await shop.money.read(id)).sums).toMatchObject({ cashPaise: 61_000 });
    till.bar(2_000, { savedAt: new Date(Date.now() + 60_000) });
    expect(await till.close(id, 163_000)).toMatchObject({ differencePaise: 0, salesPaise: null });
    // Nothing of it is counted twice when it is read again.
    expect(await till.read(id)).toMatchObject({ latePaise: 0 });
  });

  test('a void bill that was paid in cash leaves the drawer of whoever gives it back', async () => {
    const shop = await world.restaurant();
    const [till, other] = [await shop.till(), await shop.till('manager')];
    const [first, second] = [await till.open(0), await other.open(80_000)];
    world.clock.now = after(5);
    till.bar(50_000);
    other.bar(50_000, { kind: 'returned' });
    world.clock.now = after(6);
    expect(await till.close(first.id, 50_000)).toMatchObject({ differencePaise: 0 });
    expect(await other.close(second.id, 30_000)).toMatchObject({ differencePaise: 0 });
  });

  test('a waiter brings cash for drinks as any other', async () => {
    const shop = await world.restaurant();
    const [till, phone] = [await shop.till(), await shop.till('waiter')];
    await till.open(0);
    phone.bar(7_000);
    phone.takes(3_000);
    expect((await phone.get('/mine')).heldPaise).toBe(10_000);
    expect((await till.get('/now')).holders).toEqual([
      { staffId: phone.staffId, heldPaise: 10_000 },
    ]);
  });

  test('works without Payments, and without the bar', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await shop.turn('payments', false);
    payments.setSwitch('off');
    expect((await till.get('/now')).knowsSales).toBe(true);
    const { id } = await till.open(0);
    world.clock.now = after(1);
    till.bar(9_000);
    expect(await till.close(id, 9_000, 99)).toMatchObject({ salesPaise: null, differencePaise: 0 });

    // Off in the middle of a shift: what came in stays in the drawer, and Payments goes on.
    await shop.turn('payments', true);
    payments.setSwitch('on');
    const next = await till.open(0);
    world.clock.now = after(2);
    till.bar(4_000);
    expect((await shop.money.read(next.id)).sums).toMatchObject({ cashPaise: 4_000 });
    await shop.turn('bar', false);
    bar.setSwitch('not_approved');
    till.takes(500);
    expect(await till.close(next.id, 4_500)).toMatchObject({ differencePaise: 0 });
  });

  test('a shift that was opened without internet finds the cash its bar took meanwhile', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await till.close((await till.open(0)).id, 0);
    const save = await shop.offline(till);
    const start = new Date(Date.now() - 60_000);
    till.bar(2_000, { at: new Date(start.getTime() + 10_000) });
    expect((await till.get('/now')).holders).toHaveLength(1);
    const shiftId = randomUUID();
    expect(await save('shifts.shift.open', { openingPaise: 10_000 }, shiftId, start)).toBe('saved');
    expect((await shop.money.read(shiftId)).sums).toMatchObject({ cashPaise: 2_000 });
    expect((await till.get('/now')).holders).toEqual([]);
  });

  test('a first shift heard of late reads the bar again from its start', async () => {
    const shop = await world.restaurant();
    const [a, b] = [await shop.till(), await shop.till()];
    const start = new Date(Date.now() - 7_200_000);
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    const save = await shop.offline(b).finally(() => vi.useRealTimers());
    const at = new Date(start.getTime() + 600_000);
    b.bar(20_000, { at, savedAt: at });
    world.clock.now = new Date();
    await a.open(0);
    expect((await a.get('/now')).holders).toEqual([]);
    const shiftId = randomUUID();
    expect(await save('shifts.shift.open', { openingPaise: 0 }, shiftId, start)).toBe('saved');
    expect((await shop.money.read(shiftId)).sums).toMatchObject({ cashPaise: 20_000 });
  });

  test('a restaurant that had shifts before its bar reads it from the start of counting', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(0);
    await world.superuser(
      'UPDATE dk_shifts_accounts SET bar_read_until = NULL WHERE tenant_id = $1',
      [shop.tenantId],
    );
    world.clock.now = after(1);
    till.bar(3_000);
    expect((await shop.money.read(id)).sums).toMatchObject({ cashPaise: 3_000 });
  });
});

const must = <T>(value: T | undefined): T => {
  if (value === undefined) throw new Error('missing');
  return value;
};

describe('without internet', () => {
  const HOURS_2 = 7_200_000;
  /** The device began to work without internet at that time. */
  async function passFrom<T>(then: Date, work: () => Promise<T>): Promise<T> {
    vi.useFakeTimers({ toFake: ['Date'], now: then });
    try {
      return await work();
    } finally {
      vi.useRealTimers();
    }
  }
  const savedThen = (
    move: { deviceId: string; staffId: string; at: string },
    amountPaise: number,
  ) =>
    payments.move({
      ...{ ...move, moveId: randomUUID(), amountPaise },
      savedAt: move.at.replace('Z', '000Z'),
    });

  test('a whole shift arrives once, with what its counter took before the server knew of it', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    // A first shift, so that cash is counted from here on.
    const first = await till.open(0);
    await till.close(first.id, 0);
    const save = await shop.offline(till);
    const start = new Date(Date.now() - 60_000);
    till.takes(2_000, new Date(start.getTime() + 10_000));
    expect((await till.get('/now')).holders).toHaveLength(1);
    const [shiftId, moveId, closeId] = [randomUUID(), randomUUID(), randomUUID()];
    const at = (seconds: number) => new Date(start.getTime() + seconds * 1000);
    for (let i = 0; i < 2; i += 1) {
      expect(await save('shifts.shift.open', { openingPaise: 10_000 }, shiftId, start)).toBe(
        'saved',
      );
      const move = { shiftId, kind: 'paid', amountPaise: 1_500, reason: 'Ice' };
      expect(await save('shifts.cash.move', move, moveId, at(20))).toBe('saved');
      const close = { shiftId, countedPaise: 10_500, salesPaise: null };
      expect(await save('shifts.shift.close', close, closeId, at(30))).toBe('saved');
    }
    expect(await till.read(shiftId)).toMatchObject({
      ...{ closedAt: at(30).toISOString(), differencePaise: 0 },
      sums: { cashPaise: 2_000, paidPaise: 1_500 },
    });
    expect((await till.get('/now')).holders).toEqual([]);
  });

  test('a first shift heard of late finds the cash that others took since', async () => {
    const shop = await world.restaurant();
    const [till, phone] = [await shop.till(), await shop.till('waiter')];
    const start = new Date(Date.now() - HOURS_2);
    const save = await passFrom(start, () => shop.offline(till));
    // Saved by the server as it was taken, long before it hears of the shift.
    const at = new Date(start.getTime() + 600_000);
    const taken = { deviceId: phone.deviceId, staffId: phone.staffId, at: at.toISOString() };
    savedThen(taken, 30_000);
    const shiftId = randomUUID();
    expect(await save('shifts.shift.open', { openingPaise: 10_000 }, shiftId, start)).toBe('saved');
    expect((await phone.get('/mine')).heldPaise).toBe(30_000);
  });

  test('a counter that opened first and is heard of second keeps its first cash', async () => {
    const shop = await world.restaurant();
    const [a, b, phone] = [await shop.till(), await shop.till(), await shop.till('waiter')];
    const start = new Date(Date.now() - HOURS_2);
    const at = new Date(start.getTime() + 600_000).toISOString();
    const save = await passFrom(start, () => shop.offline(b));
    savedThen({ deviceId: b.deviceId, staffId: b.staffId, at }, 20_000);
    savedThen({ deviceId: phone.deviceId, staffId: phone.staffId, at }, 7_000);
    world.clock.now = new Date();
    const { id: other } = await a.open(0);
    expect((await a.get('/now')).holders).toEqual([]);
    const shiftId = randomUUID();
    expect(await save('shifts.shift.open', { openingPaise: 10_000 }, shiftId, start)).toBe('saved');
    // This one was waiting on the counter too, and comes after its shift.
    b.takes(50_000, new Date(at));
    expect((await shop.money.read(shiftId)).sums).toMatchObject({ cashPaise: 70_000 });
    expect((await shop.money.read(other)).sums).toMatchObject({ cashPaise: 0 });
    expect((await a.get('/now')).holders).toEqual([{ staffId: phone.staffId, heldPaise: 7_000 }]);
  });

  test('a counter’s shift from before a long break still finds its own cash', async () => {
    const shop = await world.restaurant();
    const [a, b] = [await shop.till(), await shop.till()];
    const start = new Date(Date.now() - 9 * 86_400_000);
    const save = await passFrom(start, () => shop.offline(b));
    const at = new Date(start.getTime() + 600_000).toISOString();
    savedThen({ deviceId: b.deviceId, staffId: b.staffId, at }, 20_000);
    savedThen({ deviceId: a.deviceId, staffId: a.staffId, at }, 7_000);
    world.clock.now = new Date();
    await a.open(0);
    const shiftId = randomUUID();
    expect(await save('shifts.shift.open', { openingPaise: 0 }, shiftId, start)).toBe('saved');
    expect((await shop.money.read(shiftId)).sums).toMatchObject({ cashPaise: 20_000 });
    expect((await a.get('/now')).holders).toEqual([]);
  });

  test('what does not fit waits for a manager, and a difference is shown to staff', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const save = await shop.offline(till);
    world.clock.now = new Date(Date.now() - 60_000);
    const { id: shiftId } = await till.open(0);
    expect(await save('shifts.shift.open', { openingPaise: 5 })).toBe('held: shift_open');
    const safe = { shiftId, kind: 'safe', amountPaise: 100, reason: 'Safe' };
    expect(await save('shifts.cash.move', safe)).toBe('held: approval_missing');
    const close = { shiftId, countedPaise: 300, salesPaise: null };
    expect(await save('shifts.shift.close', close)).toBe('review: cash_differs');
    // The cash was paid out, whatever happened to the shift since.
    const late = { shiftId, kind: 'paid', amountPaise: 100, reason: 'Ice' };
    expect(await save('shifts.cash.move', late)).toBe('review: shift_closed');
    expect(await till.read(shiftId)).toMatchObject({ latePaise: -100, countedPaise: 300 });
  });
});

describe('event totals', () => {
  test('add up what was paid in a span of time, by way of paying', async () => {
    const shop = await world.restaurant();
    const manager = await shop.till('manager');
    const id = randomUUID();
    const body = {
      name: 'New Year dinner',
      from: NOON.toISOString(),
      to: after(300).toISOString(),
    };
    await manager.call('POST', '/events', body, id);
    const none = { staffId: null, deviceId: null, reversedCount: 0 };
    payments.sums.push(
      {
        ...none,
        method: 'cash',
        takenPaise: 900,
        takenCount: 2,
        reversedPaise: 100,
        returnedPaise: 50,
      },
      {
        ...none,
        method: 'cash',
        takenPaise: 100,
        takenCount: 1,
        reversedPaise: 0,
        returnedPaise: 0,
      },
      {
        ...none,
        method: 'upi',
        takenPaise: 300,
        takenCount: 1,
        reversedPaise: 0,
        returnedPaise: 0,
      },
    );
    const { event } = await manager.get(`/events/${id}`);
    expect(event).toMatchObject({
      ...body,
      totals: [
        { method: 'cash', paise: 850, count: 3 },
        { method: 'upi', paise: 300, count: 1 },
      ],
    });
    payments.sums.length = 0;
    expect((await manager.get('/events')).total).toBe(1);
    await manager.call('POST', `/events/${id}/remove`, {});
    expect((await manager.get('/events')).total).toBe(0);
    const backwards = { ...body, from: body.to, to: body.from };
    expect((await manager.call('POST', '/events', backwards)).status).toBe(400);
  });
});

describe('who may do what', () => {
  test('a waiter sees their own cash and nothing else; a cook sees nothing', async () => {
    const shop = await world.restaurant();
    const [till, waiter, cook] = [
      await shop.till(),
      await shop.till('waiter'),
      await shop.till('kitchen'),
    ];
    const { id } = await till.open();
    for (const path of ['/now', '/shifts', `/shifts/${id}`, `/shifts/${id}/checks`, '/events']) {
      expect((await waiter.call('GET', path)).status, path).toBe(403);
      const forCashier = path === '/events' ? 403 : 200;
      expect((await till.call('GET', path)).status, path).toBe(forCashier);
    }
    expect((await waiter.call('POST', '/shifts', { openingPaise: 0 })).status).toBe(403);
    expect((await waiter.call('GET', '/mine')).status).toBe(200);
    expect((await cook.call('GET', '/mine')).status).toBe(403);
  });

  test('a cashier lists their own shifts, a manager all, page by page', async () => {
    const shop = await world.restaurant();
    const [till, manager] = [await shop.till(), await shop.till('manager')];
    for (let i = 0; i < 3; i += 1) {
      const by = i === 0 ? manager : till;
      const { id } = await by.open(0);
      await by.close(id, i);
      world.clock.now = after(i + 1);
    }
    expect(await till.get('/shifts')).toMatchObject({ total: 2 });
    const page = await manager.get('/shifts?limit=2');
    expect(page).toMatchObject({ total: 3, shifts: [{ countedPaise: 2 }, { countedPaise: 1 }] });
    const rest = await manager.get(`/shifts?limit=2&after=${page.next}`);
    expect(rest).toMatchObject({ shifts: [{ countedPaise: 0 }], next: null });
    expect(await manager.get('/shifts?show=unexplained')).toMatchObject({ total: 2 });
    const theirs = rest.shifts[0].id;
    expect((await till.call('GET', `/shifts/${theirs}`)).status).toBe(404);
  });

  test('another restaurant sees and changes nothing', async () => {
    const [mine, theirs] = [await world.restaurant(), await world.restaurant()];
    const till = await mine.till();
    const { id } = await till.open();
    const other = await theirs.till('manager');
    expect(await other.get('/now')).toMatchObject({ others: [], holders: [] });
    expect((await other.call('GET', `/shifts/${id}`)).status).toBe(404);
    const close = { countedPaise: 0, salesPaise: null };
    expect(await other.refused(`/shifts/${id}/close`, close)).toEqual({ reason: 'not_found' });
  });
});

describe('the dock itself', () => {
  test('tells Reports and Accounts about shifts and petty cash', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    const { id } = await till.open(10_000);
    await till.ok(`/shifts/${id}/moves`, paid(4_000));
    const days = { fromDay: DAY, toDay: DAY };
    expect(await shop.ask.listPettyCash(days)).toMatchObject({
      value: { moves: [{ kind: 'paid', amountPaise: 4_000, reason: 'Milk', isFinal: false }] },
    });
    expect(await shop.ask.listClosedShifts(days)).toMatchObject({ value: { shifts: [] } });
    await till.close(id, 5_000);
    expect(await shop.ask.listClosedShifts(days)).toMatchObject({
      value: { shifts: [{ shiftId: id, expectedPaise: 6_000, differencePaise: -1_000, day: DAY }] },
    });
  });

  test('off or not approved: old shifts are read, nothing is changed', async () => {
    const shop = await world.restaurant();
    const till = await shop.till();
    await till.open();
    const state = async () => {
      const read = await till.call('GET', '/shifts');
      const write = await till.call('POST', '/shifts', { openingPaise: 1 });
      return [read.headers.get('x-dock-state'), read.status, write.status];
    };
    await shop.turn('shifts', false);
    expect(await state()).toEqual(['off', 200, 403]);
    await world.setSwitch(shop.tenantId, 'shifts', { approved: false, enabled: true });
    expect(await state()).toEqual(['unapproved', 403, 403]);
    await shop.turn('shifts', true);
    expect(await state()).toEqual(['on', 200, 409]);
    const res = await shop.money.send('POST', '/api/docks/shifts/disable', {});
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('has an open shift');
  });

  test('its records match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});
