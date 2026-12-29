import { randomUUID } from 'node:crypto';
import { expect, test, vi, describe } from 'vitest';
import { tablesWorld } from './world';

/** Tables beside Orders and QR ordering, which are stand-ins here. */
vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();
const { orders, qr, order } = world;

async function seated() {
  const place = await world.restaurant(['orders', 'qr']);
  const [table = '', other = ''] = await place.add('T1', 'T2');
  const waiter = await place.till('waiter');
  const sitting = await waiter.seat([table]);
  return { ...place, table, other, waiter, sitting };
}

const kept = (sittingId: string, placeId: string) => ({
  orderId: randomUUID(),
  sittingId,
  placeId,
  acceptedAt: new Date().toISOString(),
  stage: 'accepted' as 'accepted' | 'served' | 'cancelled',
  markedPaid: false,
  totalPaise: 4_000,
});

test('states follow the orders', async () => {
  const { waiter, table, sitting, deliver } = await seated();
  const id = await order(sitting, table, { stage: 'waiting' });
  const steps = [
    ['waiting', 'new_order'],
    ['accepted', 'seated'],
    ['preparing', 'seated'],
    ['ready', 'ready'],
    ['served', 'bill_due'],
  ] as const;
  for (const [stage, state] of steps) {
    orders.setStage(id, stage);
    expect(await waiter.state(table), stage).toBe(state);
  }
  expect((await waiter.floor()).sittings[0].owedPaise).toBe(10_000);
  orders.markPaid(id);
  await deliver('orders.order.marked_paid', id);
  expect(await waiter.state(table)).toBe('paid');
  // Another order after that is a new one to pay.
  const more = await order(sitting, table, { stage: 'served' });
  expect(await waiter.state(table)).toBe('bill_due');
  orders.markPaid(more);
  expect((await waiter.free(sitting)).status).toBe(200);
});

describe('freeing', () => {
  test('drafts and waiting orders do not hold a table', async () => {
    const { waiter, table, sitting } = await seated();
    await order(sitting, table, { stage: 'draft' });
    await order(sitting, table, { stage: 'waiting' });
    await order(sitting, table, { stage: 'cancelled' });
    expect((await waiter.free(sitting)).status).toBe(200);
  });

  test('unpaid accepted food needs a manager PIN, a reason and the amount the manager saw', async () => {
    const { waiter, table, sitting, approve, people, tenantId } = await seated();
    const orderId = await order(sitting, table, { paise: 12_600 });
    expect((await waiter.free(sitting)).body.refusal).toEqual({
      reason: 'unpaid',
      owedPaise: 12_600,
    });
    // A mark by hand does not make it paid.
    expect(await waiter.refused('PUT', `/sittings/${sitting}/bill`, { bill: 'paid' })).toEqual({
      reason: 'orders_unpaid',
      owedPaise: 12_600,
    });
    const unpaid = {
      owedPaise: 12_600,
      reason: 'left_without_paying',
      note: 'Ran for the bus',
      approvalId: null as string | null,
    };
    const close = (changes: Partial<typeof unpaid> = {}) =>
      waiter.free(sitting, { unpaid: { ...unpaid, ...changes } });
    expect((await close()).body.error.code).toBe('APPROVAL_REQUIRED');
    expect((await close({ approvalId: randomUUID() })).body.error.code).toBe('APPROVAL_REQUIRED');
    // "Settled offline" is not a reason: that is a payment.
    expect((await close({ reason: 'settled_offline' })).status).toBe(400);
    expect((await close({ reason: 'other', note: null as never })).status).toBe(400);

    const early = await approve(waiter, sitting, 12_600);
    await order(sitting, table, { paise: 400 });
    expect((await close({ approvalId: early })).body.refusal).toEqual({
      reason: 'owed_changed',
      owedPaise: 13_000,
    });
    // An approval for the old amount does not cover the new one.
    expect((await close({ approvalId: early, owedPaise: 13_000 })).status).toBe(403);
    const approvalId = await approve(waiter, sitting, 13_000);
    expect((await close({ approvalId, owedPaise: 13_000 })).status).toBe(200);
    expect(await waiter.state(table)).toBe('free');

    const [saved] = await world.superuser(
      `SELECT unpaid_reason, unpaid_note, unpaid_paise::int, approved_by, ended_by
         FROM dk_tables_sittings WHERE tenant_id = $1 AND id = $2`,
      [tenantId, sitting],
    );
    expect(saved).toEqual({
      unpaid_reason: 'left_without_paying',
      unpaid_note: 'Ran for the bus',
      unpaid_paise: 13_000,
      approved_by: people.manager,
      ended_by: people.waiter,
    });
    const log = JSON.stringify(
      await world.superuser(`SELECT * FROM activity_log WHERE tenant_id = $1`, [tenantId]),
    );
    expect(log).toContain('tables.closed_unpaid');
    expect(log).toContain(orderId);
    expect(log).not.toContain('bus');
  });

  test('a manager signed in on a device enters a PIN too, an owner by email has none', async () => {
    const { owner, table, other, sitting, till } = await seated();
    await order(sitting, table);
    const unpaid = { owedPaise: 10_000, reason: 'complimentary', note: null, approvalId: null };
    const manager = await till('manager');
    expect((await manager.free(sitting, { unpaid })).body.error.code).toBe('APPROVAL_REQUIRED');
    expect((await owner.free(sitting, { unpaid })).status).toBe(200);
    // With nothing owed, a reason is not kept.
    const next = await owner.seat([other]);
    const refusal = { unpaid: { ...unpaid, owedPaise: null } };
    expect((await owner.free(next, refusal)).status).toBe(200);
  });

  test('a mark by hand without an amount can be closed by a manager too', async () => {
    const { waiter, sitting, approve } = await seated();
    await waiter.ok('PUT', `/sittings/${sitting}/bill`, { bill: 'due' });
    const approvalId = await approve(waiter, sitting);
    const unpaid = { owedPaise: null, reason: 'mistake', note: null, approvalId };
    expect((await waiter.free(sitting, { unpaid })).status).toBe(200);
  });

  test('paid food that was not served is asked about once', async () => {
    const { waiter, table, sitting } = await seated();
    orders.markPaid(await order(sitting, table, { stage: 'preparing' }));
    expect((await waiter.free(sitting)).body.refusal).toEqual({ reason: 'not_served', orders: 1 });
    expect((await waiter.free(sitting, { unservedOk: true })).status).toBe(200);
  });

  test('an unpaid order counts while Orders is off, and also one that QR ordering keeps', async () => {
    const { waiter, table, sitting, tenantId, deliver } = await seated();
    const id = await order(sitting, table);
    await world.setSwitch(tenantId, 'orders', 'off');
    expect((await waiter.free(sitting)).body.refusal.reason).toBe('unpaid');
    orders.markPaid(id);
    orders.setStage(id, 'served');

    const mine = kept(sitting, table);
    qr.open.keptOrders.push(mine);
    await deliver('qr.order.accepted', mine.orderId);
    expect((await waiter.free(sitting)).body.refusal).toEqual({
      reason: 'unpaid',
      owedPaise: 4_000,
    });
    mine.stage = 'served';
    expect(await waiter.state(table)).toBe('bill_due');
    mine.markedPaid = true;
    await deliver('qr.order.marked_paid', mine.orderId);
    expect(await waiter.state(table)).toBe('paid');
    expect((await waiter.free(sitting)).status).toBe(200);
    qr.open.keptOrders.length = 0;
  });

  test('is refused, not guessed, if Orders will not tell this person', async () => {
    const { waiter, table, sitting } = await seated();
    orders.answerNext('listOpenOrders', { ok: false, refusal: { reason: 'not_allowed' } });
    expect((await waiter.free(sitting)).status).toBe(403);
    orders.answerNext('listOpenOrders', { ok: false, refusal: { reason: 'not_allowed' } });
    const floor = await waiter.floor();
    expect(floor.unknown).toEqual(['orders']);
    expect((await waiter.table(table)).state).toBe('seated');
  });
});

test('orders and calls go along when a party moves and joins another', async () => {
  const { waiter, table, other, sitting, add } = await seated();
  const [third = ''] = await add('T3');
  await order(sitting, table, { stage: 'ready' });
  qr.open.calls.push({
    callId: randomUUID(),
    placeId: table,
    sittingId: sitting,
    reason: 'water',
    note: null,
    openedAt: new Date().toISOString(),
    takenByStaffId: null,
  });
  await waiter.ok('POST', `/sittings/${sitting}/move`, { from: [table], to: [other] });
  expect(await waiter.state(other)).toBe('ready');
  expect(await waiter.state(table)).toBe('free');

  const into = await waiter.seat([third]);
  await order(into, third, { stage: 'served', paise: 500 });
  await waiter.ok('POST', `/sittings/${sitting}/merge`, { into });
  const { sittings } = await waiter.floor();
  expect(sittings).toHaveLength(1);
  expect(sittings[0]).toMatchObject({ sittingId: into, owedPaise: 10_500, state: 'ready' });
  expect(sittings[0].calls).toHaveLength(1);
  expect((await waiter.free(into)).body.refusal).toMatchObject({ owedPaise: 10_500 });
  qr.open.calls.length = 0;
});

describe('a bill marked due by hand, when the party joins another', () => {
  const due = { reason: 'unpaid', owedPaise: null };

  test.each(['paid before', 'paid, not served yet'])('still holds the table: %s', async (when) => {
    for (const dueJoins of [true, false]) {
      const { waiter, table, other, sitting, deliver } = await seated();
      const early = when === 'paid before';
      const id = await order(sitting, table, { stage: early ? 'served' : 'preparing' });
      orders.markPaid(id);
      if (early) await deliver('orders.order.marked_paid', id);
      const byHand = await waiter.seat([other]);
      await waiter.ok('PUT', `/sittings/${byHand}/bill`, { bill: 'due' });

      const [from, into] = dueJoins ? [byHand, sitting] : [sitting, byHand];
      await waiter.ok('POST', `/sittings/${from}/merge`, { into });
      expect((await waiter.free(into, { unservedOk: true })).body.refusal).toEqual(due);
      expect(await waiter.state(table)).toBe('bill_due');
      // A waiter settles it.
      await waiter.ok('PUT', `/sittings/${into}/bill`, { bill: 'paid' });
      expect((await waiter.free(into, { unservedOk: true })).status).toBe(200);
    }
  });

  test('is kept through a second merge, but not once their own order was paid', async () => {
    const { waiter, table, other, sitting, add, deliver } = await seated();
    const [third = ''] = await add('T3');
    const pay = async (at: string, tableId: string) => {
      const id = await order(at, tableId, { stage: 'served' });
      orders.markPaid(id);
      await deliver('orders.order.marked_paid', id);
    };
    // Marked due, then paid at the order: nothing is left of the mark.
    await waiter.ok('PUT', `/sittings/${sitting}/bill`, { bill: 'due' });
    await pay(sitting, table);
    const second = await waiter.seat([other]);
    await waiter.ok('POST', `/sittings/${sitting}/merge`, { into: second });
    expect(await waiter.state(table)).toBe('paid');

    const last = await waiter.seat([third]);
    await waiter.ok('PUT', `/sittings/${last}/bill`, { bill: 'due' });
    await waiter.ok('POST', `/sittings/${last}/merge`, { into: second });
    expect((await waiter.free(second)).body.refusal).toEqual(due);
    const [fourth = ''] = await add('T4');
    const goesOn = await waiter.seat([fourth]);
    await waiter.ok('POST', `/sittings/${second}/merge`, { into: goesOn });
    expect((await waiter.free(goesOn)).body.refusal).toEqual(due);
  });
});

test('a diner who asks before anyone is seated shows on the free table', async () => {
  const place = await world.restaurant(['qr']);
  const [table = ''] = await place.add('T1');
  const at = { placeId: table, sittingId: null };
  const waiting = { orderId: randomUUID(), ...at, lineCount: 1, totalPaise: 100 };
  qr.open.waitingOrders.push({ ...waiting, sentAt: new Date().toISOString() });
  expect(await place.owner.table(table)).toMatchObject({
    state: 'new_order',
    needsMe: true,
    sittingId: null,
    waitingOrders: 1,
  });
  // Seated meanwhile: it is theirs, and it does not hold the table.
  const sitting = await place.owner.seat([table]);
  expect(await place.owner.state(table)).toBe('new_order');
  expect((await place.owner.free(sitting)).status).toBe(200);
  qr.open.waitingOrders.length = 0;
});

test('the minutes until red are a setting', async () => {
  const { waiter, table, sitting, tenantId, calls, waiterCaller } = await seated();
  await calls(waiterCaller).reportIssue({
    changeId: randomUUID(),
    issueId: randomUUID(),
    sittingId: sitting,
    kind: 'late',
    orderId: null,
    lineId: null,
    note: null,
  });
  const after = async (minutes: number) => {
    world.clock.now = new Date(Date.now() + minutes * 60_000);
    const state = await waiter.state(table);
    world.clock.now = undefined;
    return state;
  };
  expect(await after(4)).toBe('seated');
  expect(await after(6)).toBe('overdue');
  await world.superuser(
    `INSERT INTO dock_settings (tenant_id, dock_id, chosen)
     VALUES ($1, 'tables', '{"issueOverdueMinutes": 20}')`,
    [tenantId],
  );
  expect(await after(6)).toBe('seated');
});
