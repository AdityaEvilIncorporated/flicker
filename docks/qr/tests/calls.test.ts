import { randomUUID } from 'node:crypto';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { describe, expect, test, vi } from 'vitest';
import { createQrDock } from '../api/index';
import { qrWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });

const START = Date.parse('2027-01-05T06:00:00Z');
let clock = START;
const world = qrWorld({ now: () => new Date(clock) });
const { t1, t2 } = sampleTables;
const later = (seconds: number) => (clock += seconds * 1000);

type Shop = Awaited<ReturnType<typeof world.restaurant>>;
type Phone = Awaited<ReturnType<ReturnType<Shop['phone']>['openVisit']>>;

/** As the server does every few seconds. A new dock each time, as after a restart. */
async function tick(shop: Shop) {
  const session = { tenantId: shop.tenantId };
  const { onTick } = createQrDock();
  if (onTick === undefined) throw new Error('QR ordering has no tick');
  await world.db().withTenant(session, (tx) => onTick({ tx, session, now: new Date(clock) }));
}

async function floor(on: Parameters<typeof world.restaurant>[0] = ['menu', 'tables']) {
  clock = START;
  const shop = await world.restaurant(on);
  const waiter = await shop.till('waiter');
  const other = await shop.till('waiter2');
  const manager = await shop.till('manager');
  // Rooms have their own codes. Without Tables there are no tables to make codes for.
  const { codes } = on?.includes('tables')
    ? await shop.owner.ok('POST', '/places/codes', { placeIds: [t1, t2] })
    : { codes: [] };
  const codeOf = (tableId: string): string =>
    codes.find((c: { placeId: string }) => c.placeId === tableId).code;
  const scan = (tableId: string) => shop.phone().openVisit(codeOf(tableId));
  const seat = async (tableId: string, handlerStaffId: string | null = null) => {
    const sittingId = randomUUID();
    await world.tables.calls.openSitting({ changeId: randomUUID(), sittingId, tableId });
    if (handlerStaffId !== null) {
      // The pretend Tables never names who looked after a party.
      const calls = world.tables.calls as {
        -readonly [K in keyof typeof world.tables.calls]: (typeof world.tables.calls)[K];
      };
      const read = calls.readSitting;
      calls.readSitting = async (input) => {
        const answer = await read(input);
        if (answer.ok && answer.value.sitting !== null) {
          answer.value.sitting.handlerStaffId = handlerStaffId;
        }
        return answer;
      };
    }
    return sittingId;
  };
  const listed = async (person = waiter) => (await person.ok('GET', '/calls')).calls;
  const stored = (callId: string) =>
    world
      .superuser<{ alert_level: number; closed_as: string | null; sitting_id: string | null }>(
        `SELECT alert_level, closed_as, sitting_id FROM dk_qr_calls WHERE id = $1`,
        [callId],
      )
      .then((rows) => rows[0]);
  return { shop, waiter, other, manager, scan, seat, listed, stored };
}

async function ring(phone: Phone, reason = 'water', id: string = randomUUID()) {
  return phone.call('POST', '/calls', { id, reason }, id);
}

describe('one open call per reason', () => {
  test('phones of one party share it, and another reason is another call', async () => {
    const { shop, scan, seat, listed } = await floor();
    await seat(t1);
    const first = await scan(t1);
    const second = await scan(t1);
    const id = randomUUID();
    const made = await ring(first, 'water', id);
    expect([made.status, made.body.call.callId]).toEqual([201, id]);
    expect((await ring(first, 'water', id)).status).toBe(200);
    const again = await ring(second);
    expect([again.status, again.body.call.callId]).toEqual([200, id]);
    later(1);
    expect((await ring(second, 'bill')).status).toBe(201);
    expect((await listed()).map((c: { reason: string }) => c.reason)).toEqual(['water', 'bill']);
    expect((await second.ok('GET', '/calls')).calls).toHaveLength(2);
    expect(await shop.events('qr.call.opened')).toHaveLength(2);
    expect((await ring(second, 'snacks')).status).toBe(400);
  });

  test('a table nobody seated may call, and only so far as its own phones go', async () => {
    const { scan, listed } = await floor();
    const phone = await scan(t1);
    expect((await ring(phone)).status).toBe(201);
    expect(await listed()).toMatchObject([{ placeId: t1, placeName: 'T1', sittingId: null }]);
    expect((await (await scan(t2)).ok('GET', '/calls')).calls).toEqual([]);
  });

  test('one taken a while ago and never marked done does not block the next', async () => {
    const { waiter, scan, stored } = await floor();
    const phone = await scan(t1);
    const first = (await ring(phone)).body.call.callId;
    await waiter.ok('POST', `/calls/${first}/take`, {});
    later(60);
    expect((await ring(phone)).body.call).toMatchObject({ callId: first, taken: true });
    later(61);
    const next = await ring(phone);
    expect(next.status).toBe(201);
    expect(await stored(first)).toMatchObject({ closed_as: 'done' });
  });
});

describe('who hears it', () => {
  test('the last handler, after 30 seconds all waiters, after 2 minutes the manager', async () => {
    const { shop, waiter, other, manager, scan, seat, listed, stored } = await floor();
    await seat(t1, waiter.staffId);
    const callId = (await ring(await scan(t1))).body.call.callId;
    const rings = async () =>
      Promise.all(
        [waiter, other, manager].map(async (p) => (await listed(p))[0].ringsForMe as boolean),
      );

    expect(await rings()).toEqual([true, false, false]);
    later(29);
    await tick(shop);
    expect(await stored(callId)).toMatchObject({ alert_level: 0 });
    later(1);
    await tick(shop);
    expect(await stored(callId)).toMatchObject({ alert_level: 1 });
    expect(await rings()).toEqual([true, true, false]);
    later(90);
    await tick(shop);
    expect(await stored(callId)).toMatchObject({ alert_level: 2 });
    expect(await rings()).toEqual([true, true, true]);
  });

  test('with no last handler all waiters hear at once', async () => {
    const { other, scan, listed } = await floor();
    await ring(await scan(t1));
    expect(await listed(other)).toMatchObject([{ alert: 'waiters', ringsForMe: true }]);
  });

  test('“I’ve got it” stops the alerts, and of two who tap together one gets it', async () => {
    const { shop, waiter, other, scan, listed, stored } = await floor();
    const phone = await scan(t1);
    const callId = (await ring(phone)).body.call.callId;
    const taps = await Promise.all(
      [waiter, other].map((p) => p.call('POST', `/calls/${callId}/take`, {})),
    );
    expect(taps.map((t) => t.status).sort()).toEqual([200, 409]);
    const winner = taps[0]?.status === 200 ? waiter : other;
    expect(taps.find((t) => t.status === 409)?.body).toMatchObject({
      reason: 'already_taken',
      takenByStaffId: winner.staffId,
    });
    expect((await winner.call('POST', `/calls/${callId}/take`, {})).status).toBe(200);
    expect(await shop.events('qr.call.taken')).toEqual([callId]);

    later(600);
    await tick(shop);
    expect(await stored(callId)).toMatchObject({ alert_level: 1 });
    expect(await listed(other)).toMatchObject([
      { takenByStaffId: winner.staffId, ringsForMe: false },
    ]);
    expect((await phone.ok('GET', '/calls')).calls).toMatchObject([{ taken: true }]);
    expect(JSON.stringify(await phone.ok('GET', '/calls'))).not.toContain(winner.staffId);
  });

  test('done ends it, and the cashier, the kitchen and an email sign-in cannot take it', async () => {
    const { shop, waiter, scan, listed } = await floor();
    const callId = (await ring(await scan(t1))).body.call.callId;
    const take = `/calls/${callId}/take`;
    expect((await (await shop.till('cashier')).call('POST', take, {})).status).toBe(403);
    expect((await (await shop.till('kitchen')).call('POST', take, {})).status).toBe(403);
    expect((await shop.owner.call('POST', take, {})).body.reason).toBe('pin_needed');
    await waiter.ok('POST', `/calls/${callId}/done`, {});
    expect(await listed()).toEqual([]);
    expect((await waiter.call('POST', take, {})).body.reason).toBe('call_closed');
    expect(await shop.events('qr.call.closed')).toEqual([callId]);
  });

  test('a call sent again after it ended is answered as over', async () => {
    const { waiter, scan } = await floor();
    const phone = await scan(t1);
    const id = randomUUID();
    await ring(phone, 'water', id);
    await waiter.ok('POST', `/calls/${id}/done`, {});
    const again = await ring(phone, 'water', id);
    expect([again.status, again.body.reason]).toEqual([409, 'call_closed']);
  });

  test('a diner may take back a call nobody answered', async () => {
    const { waiter, scan, listed } = await floor();
    const phone = await scan(t1);
    const first = (await ring(phone)).body.call.callId;
    expect((await (await scan(t2)).call('POST', `/calls/${first}/cancel`, {})).status).toBe(404);
    await phone.ok('POST', `/calls/${first}/cancel`, {});
    expect(await listed()).toEqual([]);
    const second = (await ring(phone)).body.call.callId;
    await waiter.ok('POST', `/calls/${second}/take`, {});
    const refused = await phone.call('POST', `/calls/${second}/cancel`, {});
    expect(refused.body.reason).toBe('already_taken');
  });
});

describe('calls follow the party', () => {
  test('seated, moved and freed', async () => {
    const { shop, scan, seat, listed, stored } = await floor();
    const phone = await scan(t1);
    const callId = (await ring(phone)).body.call.callId;
    const party = await seat(t1);
    await shop.deliver('tables.sitting.started', party);
    expect(await stored(callId)).toMatchObject({ sitting_id: party });

    world.tables.move(party, t2, [phone.visitId]);
    await shop.deliver('tables.sitting.moved', party);
    expect(await listed()).toMatchObject([{ placeId: t2, placeName: 'T2', sittingId: party }]);
    expect((await phone.ok('GET', '/calls')).calls).toHaveLength(1);

    world.tables.free(party);
    await shop.deliver('tables.sitting.ended', party);
    expect(await listed()).toEqual([]);
    expect(await stored(callId)).toMatchObject({ closed_as: 'left' });
  });

  test('when two parties join, the older of two same calls stays', async () => {
    const { shop, scan, seat, listed, stored } = await floor();
    const first = await seat(t1);
    const second = await seat(t2);
    const older = (await ring(await scan(t1))).body.call.callId;
    later(10);
    const newer = (await ring(await scan(t2))).body.call.callId;
    world.tables.merge(first, second);
    await shop.deliver('tables.sitting.merged', first);
    expect(await listed()).toMatchObject([{ callId: older, sittingId: second }]);
    expect(await stored(newer)).toMatchObject({ closed_as: 'merged' });
  });

  test('an old taken call does not swallow a new unanswered one when parties join', async () => {
    const { shop, waiter, scan, seat, listed, stored } = await floor();
    const first = await seat(t1);
    const second = await seat(t2);
    const old = (await ring(await scan(t2))).body.call.callId;
    await waiter.ok('POST', `/calls/${old}/take`, {});
    later(1200);
    const fresh = (await ring(await scan(t1))).body.call.callId;
    world.tables.merge(first, second);
    await shop.deliver('tables.sitting.merged', first);
    expect(await listed()).toMatchObject([{ callId: fresh, takenByStaffId: null }]);
    expect(await stored(old)).toMatchObject({ closed_as: 'done' });
  });

  test('when parties join, the call somebody is coming for stays', async () => {
    const { shop, waiter, scan, seat, listed, stored } = await floor();
    const first = await seat(t1);
    const second = await seat(t2);
    const unanswered = (await ring(await scan(t2))).body.call.callId;
    later(10);
    const coming = (await ring(await scan(t1))).body.call.callId;
    await waiter.ok('POST', `/calls/${coming}/take`, {});
    world.tables.merge(first, second);
    await shop.deliver('tables.sitting.merged', first);
    expect(await listed()).toMatchObject([{ callId: coming }]);
    expect(await stored(unanswered)).toMatchObject({ closed_as: 'merged' });
  });

  test('a room keeps one call per reason when its first order is accepted', async () => {
    const { shop, waiter } = await floor(['menu']);
    const room = await shop.createPlace('room', 'Room 1');
    const phone = await shop.phone().openVisit(room.code);
    const callId = (await ring(phone)).body.call.callId;
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/items', {
      item: {
        lineId: randomUUID(),
        itemId: sample.dosa,
        variantId: null,
        choices: [],
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    });
    await phone.ok('POST', '/cart/send', { orderId });
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    const again = await ring(phone);
    expect([again.status, again.body.call.callId]).toEqual([200, callId]);
  });

  test('freeing a room ends its calls', async () => {
    const { shop, waiter, listed } = await floor(['menu']);
    const room = await shop.createPlace('room', 'Room 1');
    await ring(await shop.phone().openVisit(room.code));
    await waiter.ok('POST', `/places/${room.placeId}/free`, {});
    expect(await listed()).toEqual([]);
  });
});

describe('waiting orders, pausing and the other docks', () => {
  async function order(phone: Phone) {
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/items', {
      item: {
        lineId: randomUUID(),
        itemId: sample.dosa,
        variantId: null,
        choices: [],
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    });
    const sent = await phone.call('POST', '/cart/send', { orderId });
    return { orderId, sent };
  }

  test('a waiting order comes up again every 2 minutes, to the manager too', async () => {
    const { shop, waiter, manager, scan } = await floor();
    clock = Date.now();
    const { orderId } = await order(await scan(t1));
    const reminders = async () =>
      (
        await world.superuser<{ reminders: number }>(
          `SELECT reminders FROM dk_qr_orders WHERE id = $1`,
          [orderId],
        )
      )[0]?.reminders;
    const overdue = async (person: typeof waiter) =>
      (await person.ok('GET', '/calls')).overdueOrders;

    expect(await overdue(manager)).toEqual([]);
    later(125);
    await tick(shop);
    await tick(shop);
    expect(await reminders()).toBe(1);
    expect(await overdue(manager)).toMatchObject([{ orderId, ringsForMe: true }]);
    expect(await overdue(waiter)).toMatchObject([{ orderId, ringsForMe: true }]);
    later(120);
    await tick(shop);
    expect(await reminders()).toBe(2);
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});
    later(120);
    await tick(shop);
    expect(await reminders()).toBe(2);
    expect(await overdue(manager)).toEqual([]);
  });

  test('paused: no new orders, calls still work, and phones see the waiting time', async () => {
    const { shop, waiter, scan } = await floor();
    const phone = await scan(t1);
    expect((await waiter.call('PUT', '/service', { paused: true })).status).toBe(403);
    const cashier = await shop.till('cashier');
    await cashier.ok('PUT', '/service', { paused: true, waitMinutes: 25 });
    expect(await phone.ok('GET', '/service')).toEqual({ paused: true, waitMinutes: 25 });
    const { sent } = await order(phone);
    expect([sent.status, sent.body.reason]).toEqual([409, 'orders_paused']);
    expect((await ring(phone)).status).toBe(201);
    await cashier.ok('PUT', '/service', { paused: false });
    expect(await phone.ok('GET', '/service')).toEqual({ paused: false, waitMinutes: 25 });
    expect((await phone.call('POST', '/cart/send', { orderId: randomUUID() })).status).toBe(201);
  });

  test('a pause and a waiting time set at the same moment both hold', async () => {
    const { shop, manager } = await floor();
    const cashier = await shop.till('cashier');
    for (let i = 1; i <= 10; i++) {
      await cashier.ok('PUT', '/service', { paused: false });
      await Promise.all([
        cashier.ok('PUT', '/service', { paused: true }),
        manager.ok('PUT', '/service', { waitMinutes: i }),
      ]);
      expect(await cashier.ok('GET', '/service')).toEqual({ paused: true, waitMinutes: i });
    }
  });

  test('open calls are listed to other docks, and counted when QR is switched off', async () => {
    const { shop, scan } = await floor();
    const callId = (await ring(await scan(t1))).body.call.callId;
    const answer = await shop.calls().listOpen({ sittingIds: [], placeIds: [t1] });
    expect(answer.ok && answer.value.calls).toMatchObject([
      { callId, placeId: t1, reason: 'water', takenByStaffId: null },
    ]);
    const off = await shop.owner.send('POST', '/api/docks/qr/disable', {}, randomUUID());
    expect(off.status).toBe(409);
  });

  test('a locked till hears how many orders and calls wait, and nothing else', async () => {
    const { waiter, other, scan } = await floor();
    const theirs = await floor();
    clock = Date.now();
    const look = async (at: typeof waiter, path = 'waiting') => {
      const res = await at.send('GET', `/api/locked/device/qr/${path}`);
      return { status: res.status, body: (await res.json()) as object };
    };
    expect(await look(waiter)).toEqual({ status: 200, body: { orders: 0, calls: 0 } });
    const phone = await scan(t1);
    const { orderId } = await order(phone);
    const { callId } = (await ring(phone)).body.call;
    expect((await waiter.send('POST', '/api/staff-session/lock', {})).status).toBe(200);
    expect((await waiter.call('GET', '/orders')).status).toBe(401);
    expect(await look(waiter)).toEqual({ status: 200, body: { orders: 1, calls: 1 } });
    expect(await look(theirs.waiter)).toEqual({ status: 200, body: { orders: 0, calls: 0 } });
    for (const path of ['orders', 'calls', 'places']) {
      expect((await look(waiter, path)).status).toBe(404);
    }

    await other.ok('POST', `/calls/${callId}/take`, {});
    await other.ok('POST', `/orders/${orderId}/accept`, {});
    expect(await look(waiter)).toEqual({ status: 200, body: { orders: 0, calls: 0 } });

    // One left from another day is quiet.
    await ring(phone, 'bill');
    expect(await look(waiter)).toMatchObject({ body: { calls: 1 } });
    later(25 * 3_600);
    expect(await look(waiter)).toMatchObject({ body: { calls: 0 } });
  });

  test('another restaurant sees and takes nothing', async () => {
    const mine = await floor();
    const callId = (await ring(await mine.scan(t1))).body.call.callId;
    const theirs = await floor();
    expect(await theirs.listed()).toEqual([]);
    expect((await theirs.waiter.call('POST', `/calls/${callId}/take`, {})).status).toBe(404);
    expect((await theirs.waiter.call('POST', `/calls/${callId}/done`, {})).status).toBe(404);
    expect(await mine.stored(callId)).toMatchObject({ closed_as: null });
  });
});
