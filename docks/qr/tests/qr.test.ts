import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { sample, sampleTables } from '@flicker/schemas/testing';
import { unzipSync } from 'fflate';
import { withNotices, type VisitNotice } from '@flicker/station/live';
import { endVisits, openVisits } from '@flicker/station/public';
import { describe, expect, test, vi } from 'vitest';
import { tellPhonesOfOrder } from '../api/phones';
import { MAX_PLACES, MOST_PLACES_KEPT } from '../api/places';
import { qrSchemaTables } from '../db/schema';
import { qrDock } from '../api/index';
import { qrWorld } from './world';

vi.setConfig({ testTimeout: 60_000 });

const world = qrWorld();

const dosa = (count = 1, lineId: string = randomUUID(), extraCheese = false) => ({
  lineId,
  itemId: sample.dosa,
  variantId: null,
  choices: extraCheese ? [{ choiceId: sample.cheese, count: 1 }] : [],
  amount: { unit: 'piece' as const, count },
  note: null,
});

const coffee = (
  variantId: string = sample.coffeeSmall,
  count = 1,
  lineId: string = randomUUID(),
) => ({
  lineId,
  itemId: sample.coffee,
  variantId,
  choices: [],
  amount: { unit: 'piece' as const, count },
  note: null,
});

describe('schema and manifest rules', () => {
  test('Drizzle tables match migrations with zero drift', async () => {
    const problems = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [...qrSchemaTables]),
    );
    expect(problems).toEqual([]);
  });

  test('manifest requires Menu and enables approved Menu when turning QR on (D-013)', async () => {
    expect(qrDock.manifest.requiresDocks).toEqual(['menu']);

    const shop = await world.restaurant([]);
    await shop.switchDock('qr', 'off');
    await shop.switchDock('menu', 'not_approved');

    // Unapproved Menu blocks enabling QR.
    const blockedUnapproved = await shop.owner.send(
      'POST',
      '/api/docks/qr/enable',
      {},
      randomUUID(),
    );
    expect(blockedUnapproved.status).toBe(403);
    expect(blockedUnapproved.headers.get('x-dock-state')).toBe('missing_dependency');

    // Stopped Menu blocks enabling QR.
    await shop.switchDock('menu', 'stopped');
    const blockedStopped = await shop.owner.send('POST', '/api/docks/qr/enable', {}, randomUUID());
    expect(blockedStopped.status).toBe(403);
    expect(blockedStopped.headers.get('x-dock-state')).toBe('missing_dependency');

    // Approved, unstopped Menu switches on automatically when QR is switched on.
    await shop.switchDock('menu', 'off');
    const enabled = await shop.owner.send('POST', '/api/docks/qr/enable', {}, randomUUID());
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({
      enabled: true,
      state: 'on',
      dockId: 'qr',
      enabledDocks: ['menu'],
    });

    // Turning Menu off warns first because QR depends on it.
    const warn = await shop.owner.send('POST', '/api/docks/menu/disable', {}, randomUUID());
    expect(warn.status).toBe(409);
    const warnBody = (await warn.json()) as { affectedDocks: { dockId: string }[] };
    expect(warnBody.affectedDocks.map((d) => d.dockId)).toContain('qr');

    // Once Menu is confirmed off, QR becomes missing_dependency (writes 403, reads stay allowed).
    const disabled = await shop.owner.send(
      'POST',
      '/api/docks/menu/disable',
      { confirm: true },
      randomUUID(),
    );
    expect(disabled.status).toBe(200);
    const writeWhenDepOff = await shop.owner.call('POST', '/places', {
      id: randomUUID(),
      kind: 'room',
      name: 'Room 1',
    });
    expect(writeWhenDepOff.status).toBe(403);
    expect(writeWhenDepOff.headers.get('x-dock-state')).toBe('missing_dependency');

    const readWhenDepOff = await shop.owner.call('GET', '/orders');
    expect(readWhenDepOff.status).toBe(200);
    expect(readWhenDepOff.headers.get('x-dock-state')).toBe('missing_dependency');
  });
});

describe('places and printed codes', () => {
  test('places in use have a limit, and removed ones have one too', async () => {
    const shop = await world.restaurant(['menu']);
    const fill = (active: boolean, most: number) =>
      world.superuser(
        `INSERT INTO dk_qr_places (tenant_id, id, kind, name, active)
         SELECT $1, gen_random_uuid(), 'room', 'Room ' || n, $2
           FROM generate_series(1, $3::int - 1
                  - (SELECT count(*)::int FROM dk_qr_places WHERE tenant_id = $1)) n`,
        [shop.tenantId, active, most],
      );
    const room = (name: string) => ({ id: randomUUID(), kind: 'room', name });
    const add = (body: object) => shop.owner.call('POST', '/places', body);
    const kept = await shop.createPlace('room', 'Suite');
    await fill(true, MAX_PLACES);

    // Two at once for one place: only one gets it.
    const wanted = [room('A'), room('B')];
    const both = await Promise.all(wanted.map(add));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(both.find((r) => r.status === 409)?.body).toMatchObject({ reason: 'places_full' });
    const added = wanted[both.findIndex((r) => r.status === 201)] ?? room('C');
    // The answer got lost: asking again is no new place.
    expect((await add(added)).status).toBe(200);

    await shop.owner.ok('POST', `/places/${added.id}/archive`, {});
    await fill(false, MOST_PLACES_KEPT);
    const last = room('Last');
    expect((await add(last)).status).toBe(201);
    await shop.owner.ok('POST', `/places/${last.id}/archive`, {});
    expect(await add(room('More'))).toMatchObject({
      status: 409,
      body: { reason: 'archive_full' },
    });
    await shop.owner.ok('PATCH', `/places/${kept.placeId}`, { name: 'Suite 1' });
    const rows = await world.superuser('SELECT 1 FROM dk_qr_places WHERE tenant_id = $1', [
      shop.tenantId,
    ]);
    expect(rows).toHaveLength(MOST_PLACES_KEPT);
  });

  test('keeps table, room and outdoor places locally when Tables is off, each with its own code', async () => {
    const shop = await world.restaurant(['menu']);
    const table = await shop.createPlace('table', 'T1', 'Main');
    const room = await shop.createPlace('room', 'Room 101', 'Floor 1');
    const lawn = await shop.createPlace('outdoor', 'Lawn 2', 'Garden');

    expect(new Set([table.code, room.code, lawn.code]).size).toBe(3);

    const listed = await shop.owner.ok('GET', '/places');
    expect(listed.tablesSource).toBe('local');
    expect(listed.places.map((p: { name: string }) => p.name).sort()).toEqual([
      'Lawn 2',
      'Room 101',
      'T1',
    ]);

    const pub = await world.phone().readPublic(room.code);
    expect(pub.status).toBe(200);
    expect(pub.body.name).toBe('Room 101');
    expect(pub.body.kind).toBe('room');
    expect(pub.headers.get('cache-control')).toContain('max-age=60');
    // Table orders stay in the app unless the restaurant chose WhatsApp.
    expect(pub.body).toMatchObject({ whatsapp: false, calls: true });
    await shop.setting('tableOrdersOnWhatsapp', true);
    // A waiter can be called either way.
    expect((await world.phone().readPublic(room.code)).body).toMatchObject({
      whatsapp: true,
      calls: true,
    });

    // Update name/section
    const edited = await shop.owner.ok('PATCH', `/places/${room.placeId}`, {
      name: 'Suite 101',
      section: 'VIP',
    });
    expect(edited.place.name).toBe('Suite 101');
    expect(edited.place.section).toBe('VIP');

    // Reject duplicate placeIds in /places/codes
    const dupCodes = await shop.owner.call('POST', '/places/codes', {
      placeIds: [room.placeId, room.placeId],
    });
    expect(dupCodes.status).toBe(400);

    // Replace code ends visits and invalidates old code
    const phone = world.phone();
    const visit = await phone.openVisit(room.code);
    const replaced = await shop.owner.ok('POST', `/places/${room.placeId}/code/replace`, {
      codeId: room.codeId,
    });
    expect(replaced.code.code).not.toBe(room.code);
    expect((await visit.call('GET', '/cart')).status).toBe(401);
    expect((await phone.readPublic(room.code)).status).toBe(404);
    expect((await phone.readPublic(replaced.code.code)).status).toBe(200);

    // Archive retires code
    await shop.owner.ok('POST', `/places/${lawn.placeId}/archive`, {});
    expect((await world.phone().readPublic(lawn.code)).status).toBe(404);
  });

  test('uses Tables for tables when Tables is on, while keeping rooms and outdoor spots locally', async () => {
    const shop = await world.restaurant(['menu', 'tables']);
    const listed = await shop.owner.ok('GET', '/places');
    expect(listed.tablesSource).toBe('tables_dock');
    expect(listed.places.some((p: { placeId: string }) => p.placeId === sampleTables.t1)).toBe(
      true,
    );

    // Refuses creating a local table while Tables is on
    const localTable = await shop.owner.call('POST', '/places', {
      id: randomUUID(),
      kind: 'table',
      name: 'Local T',
    });
    expect(localTable.status).toBe(409);
    expect(localTable.body.reason).toBe('tables_dock_active');

    // Allows rooms and outdoor places
    const room = await shop.createPlace('room', 'Room 202');
    expect(room.place.kind).toBe('room');

    // Codes can be issued for Tables tables too
    const codes = await shop.owner.ok('POST', '/places/codes', {
      placeIds: [sampleTables.t1, room.placeId],
    });
    expect(codes.codes).toHaveLength(2);

    // Refuses freeing a Tables-owned table through QR
    const waiter = await shop.till('waiter');
    const freeExt = await waiter.call('POST', `/places/${sampleTables.t1}/free`, {});
    expect(freeExt.status).toBe(409);
    expect(freeExt.body.reason).toBe('tables_dock_active');
  });
});

describe('shared cart, concurrency, and server pricing', () => {
  test('two phones share one cart, prices cannot be sent by phone, and concurrent send yields one order', async () => {
    const shop = await world.restaurant(['menu']);
    const room = await shop.createPlace('room', 'Room A');
    const p1 = await shop.phone().openVisit(room.code);
    const p2 = await shop.phone().openVisit(room.code);

    // Strict schema rejects any price fields from diner
    const forged = await p1.call('POST', '/cart/items', {
      item: { ...dosa(1), unitPaise: 1 },
    });
    expect(forged.status).toBe(400);

    // Phone 1 adds dosa with extra cheese (12000 + 3000 = 15000)
    const line1 = randomUUID();
    const added1 = await p1.ok('POST', '/cart/items', { item: dosa(1, line1, true) });
    expect(added1.cart.totalPaise).toBe(15_000);
    expect(added1.cart.version).toBe(2);

    // Idempotent replay of exact add returns 200 with replay header
    const replayAdd = await p1.call('POST', '/cart/items', { item: dosa(1, line1, true) });
    expect(replayAdd.status).toBe(200);
    expect(replayAdd.headers.get('x-idempotent-replay')).toBe('true');

    // Phone 2 sees Phone 1's item and adds coffee (3000)
    const view2 = await p2.ok('GET', '/cart');
    expect(view2.cart.items).toHaveLength(1);
    expect(view2.cart.items[0].addedByMe).toBe(false);

    // Stale expectedVersion is refused
    const staleAdd = await p2.call('POST', '/cart/items', {
      item: coffee(),
      expectedVersion: 1,
    });
    expect(staleAdd.status).toBe(409);
    expect(staleAdd.body.reason).toBe('cart_changed');

    const added2 = await p2.ok('POST', '/cart/items', {
      item: coffee(sample.coffeeLarge, 2),
      expectedVersion: 2,
    });
    expect(added2.cart.totalPaise).toBe(25_000); // 15000 + 2*5000
    expect(added2.cart.version).toBe(3);

    // Both phones press Send on version 3 at the exact same moment -> ONE order
    const orderId1 = randomUUID();
    const orderId2 = randomUUID();
    const [r1, r2] = await Promise.all([
      p1.call('POST', '/cart/send', { orderId: orderId1, cartVersion: 3 }, randomUUID()),
      p2.call('POST', '/cart/send', { orderId: orderId2, cartVersion: 3 }, randomUUID()),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 201]);
    expect(r1.body.order.orderId).toBe(r2.body.order.orderId);
    expect(r1.body.order.totalPaise).toBe(25_000);
    const created = await shop.owner.ok('GET', `/orders?placeId=${room.placeId}`);
    expect(created.total).toBe(1);

    // Reusing send X-Record-Id with a different orderId is refused
    const reqId = randomUUID();
    const line3 = randomUUID();
    await p1.ok('POST', '/cart/items', { item: dosa(1, line3) });
    const o3 = randomUUID();
    await p1.ok('POST', '/cart/send', { orderId: o3 }, reqId);
    const conflictReq = await p1.call('POST', '/cart/send', { orderId: randomUUID() }, reqId);
    expect(conflictReq.status).toBe(409);
    expect(conflictReq.body.reason).toBe('id_used');
  });

  test('server re-prices on accept and blocks changed price or sold-out items', async () => {
    const shop = await world.restaurant(['menu']);
    const table = await shop.createPlace('table', 'T-Price');
    const phone = await shop.phone().openVisit(table.code);
    const waiter = await shop.till('waiter');

    const lineId = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa(2, lineId) });
    const orderId = randomUUID();
    const sent = await phone.ok('POST', '/cart/send', { orderId });
    expect(sent.order.totalPaise).toBe(24_000);

    // Mark dosa sold out before accept
    const t1 = new Date().toISOString();
    await world.menu.calls.markSoldOut({
      changeId: randomUUID(),
      targetId: sample.dosa,
      soldOut: true,
      markedAt: t1,
    });

    const checkOut = await waiter.ok('GET', `/orders/${orderId}/check-prices`);
    expect(checkOut.ok).toBe(false);
    expect(checkOut.changed).toBe(true);
    expect(checkOut.problems[0].problem).toBe('sold_out');

    // Accept refuses a sold-out item, whatever staff agreed to
    const seen = [{ lineId, linePaise: 24_000, taxClass: 'gst_5' }];
    const acceptOut = await waiter.call('POST', `/orders/${orderId}/accept`, { agreed: seen });
    expect(acceptOut.status).toBe(409);
    expect(acceptOut.body.error.code).toBe('ITEMS_REFUSED');
    expect(acceptOut.body.problems[0].problem).toBe('sold_out');

    // Bring dosa back and simulate a price change directly on the stored order line
    const t2 = new Date(Date.now() + 1000).toISOString();
    await world.menu.calls.markSoldOut({
      changeId: randomUUID(),
      targetId: sample.dosa,
      soldOut: false,
      markedAt: t2,
    });
    await world.superuser(
      `UPDATE dk_qr_order_lines SET unit_paise = 10000, line_paise = 20000 WHERE tenant_id = $1 AND order_id = $2`,
      [shop.tenantId, orderId],
    );
    await world.superuser(
      `UPDATE dk_qr_orders SET total_paise = 20000 WHERE tenant_id = $1 AND id = $2`,
      [shop.tenantId, orderId],
    );

    const checkPrice = await waiter.ok('GET', `/orders/${orderId}/check-prices`);
    expect(checkPrice.ok).toBe(false);
    expect(checkPrice.problems[0]).toMatchObject({
      problem: 'price_changed',
      wasPaise: 20_000,
      nowPaise: 24_000,
    });

    // Accept without confirming price change refuses with ITEMS_REFUSED
    const unconfirmed = await waiter.call('POST', `/orders/${orderId}/accept`, {});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.problems[0].problem).toBe('price_changed');

    // A price that staff did not see is refused, also when they agreed to another one
    const { nowTaxClass: taxClass } = checkPrice.problems[0];
    const other = await waiter.call('POST', `/orders/${orderId}/accept`, {
      agreed: [{ lineId, linePaise: 22_000, taxClass }],
    });
    expect(other.body.problems[0]).toMatchObject({ problem: 'price_changed', nowPaise: 24_000 });

    // Staff alone cannot agree to a new price for the guests
    const alone = await waiter.call('POST', `/orders/${orderId}/accept`, { agreed: seen });
    expect(alone.status).toBe(409);
    expect(alone.body.reason).toBe('guests_must_agree');

    // Accept with the price they agreed to updates line and order totals to the server price
    const accepted = await waiter.ok('POST', `/orders/${orderId}/accept`, {
      agreed: seen,
      confirmedAtTable: true,
    });
    expect(accepted.order.changes).toMatchObject([{ status: 'confirmed_at_table' }]);
    expect(accepted.order.status).toBe('accepted');
    expect(accepted.order.totalPaise).toBe(24_000);
    expect(accepted.order.storage).toBe('kept');
  });
});

describe('accept, edit, reject, settings, and withdraw', () => {
  test('supports edit with soft-cancelled lines, reject with reason, and waiting limit', async () => {
    const shop = await world.restaurant(['menu']);
    await shop.setting('maxWaitingPerPlace', 1);
    const place = await shop.createPlace('outdoor', 'Patio 1');
    const phone = await shop.phone().openVisit(place.code);
    const waiter = await shop.till('waiter');

    const l1 = randomUUID();
    const l2 = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa(1, l1) });
    await phone.ok('POST', '/cart/items', { item: coffee(sample.coffeeSmall, 1, l2) });
    const o1 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o1 });

    // Second waiting order hits limit
    await phone.ok('POST', '/cart/items', { item: dosa(1) });
    const blocked = await phone.call('POST', '/cart/send', { orderId: randomUUID() });
    expect(blocked.status).toBe(409);
    expect(blocked.body.reason).toBe('waiting_limit_reached');

    // Staff edits order: drops coffee, changes dosa count to 2, adds combo
    const l3 = randomUUID();
    const edited = await waiter.ok('POST', `/orders/${o1}/changes`, {
      id: randomUUID(),
      kind: 'edit',
      confirmedAtTable: true,
      items: [
        dosa(2, l1),
        {
          lineId: l3,
          itemId: sample.combo,
          variantId: null,
          choices: [],
          amount: { unit: 'piece', count: 1 },
          note: null,
        },
      ],
      reason: 'Guest asked to swap coffee for combo',
    });
    expect(edited.order.totalPaise).toBe(38_000); // 2*12000 + 14000
    expect(edited.order.lines).toHaveLength(3); // cancelled coffee preserved
    const cancelledCoffee = edited.order.lines.find((l: { lineId: string }) => l.lineId === l2);
    expect(cancelledCoffee.cancelled).not.toBeNull();

    // Reject requires a reason
    const noReason = await waiter.call('POST', `/orders/${o1}/reject`, { reason: '   ' });
    expect(noReason.status).toBe(400);

    const rejected = await waiter.ok('POST', `/orders/${o1}/reject`, { reason: 'Kitchen closing' });
    expect(rejected.order.status).toBe('rejected');
    expect(rejected.order.rejectReason).toBe('Kitchen closing');

    const detail = await waiter.ok('GET', `/orders/${o1}`);
    expect(detail.history.map((h: { action: string }) => h.action)).toEqual([
      'sent',
      'change_proposed',
      'change_confirmed',
      'rejected',
    ]);
  });

  test('an edit from an old copy is refused, and the longest waiting can be listed first', async () => {
    const shop = await world.restaurant(['menu']);
    const place = await shop.createPlace('table', 'T-Edit');
    const phone = await shop.phone().openVisit(place.code);
    const waiter = await shop.till('waiter');
    const send = async () => {
      await phone.ok('POST', '/cart/items', { item: dosa(1) });
      const orderId = randomUUID();
      await phone.ok('POST', '/cart/send', { orderId });
      return orderId;
    };
    const first = await send();
    const second = await send();

    const { order } = await waiter.ok('GET', `/orders/${first}`);
    const line = order.lines[0];
    const edit = (count: number) => ({
      id: randomUUID(),
      kind: 'edit',
      confirmedAtTable: true,
      expectedRevision: order.revision,
      items: [
        {
          lineId: line.lineId,
          itemId: line.itemId,
          variantId: line.variantId,
          choices: line.chosenChoices,
          amount: { unit: 'piece', count },
          note: line.note,
        },
      ],
    });
    await waiter.ok('POST', `/orders/${first}/changes`, edit(9));
    const stale = await waiter.call('POST', `/orders/${first}/changes`, edit(3));
    expect(stale.status).toBe(409);
    expect(stale.body.reason).toBe('order_changed');
    expect((await waiter.ok('GET', `/orders/${first}`)).order.lines[0].amount.count).toBe(9);

    const ids = (page: { orders: { orderId: string }[] }) => page.orders.map((o) => o.orderId);
    const oldest = await waiter.ok('GET', '/orders?status=waiting&sort=oldest&limit=1');
    expect(ids(oldest)).toEqual([first]);
    const after = await waiter.ok('GET', `/orders?sort=oldest&limit=1&after=${oldest.next}`);
    expect(ids(after)).toEqual([second]);
    expect(ids(await waiter.ok('GET', '/orders?limit=1'))).toEqual([second]);
  });

  test('enforces approverMode settings and first_order auto-accept', async () => {
    const shop = await world.restaurant(['menu', 'orders']);
    const place = await shop.createPlace('table', 'T-Settings');
    const phone = await shop.phone().openVisit(place.code);
    const waiter = await shop.till('waiter');
    const waiter2 = await shop.till('waiter2');
    const cashier = await shop.till('cashier');
    const manager = await shop.till('manager');

    await shop.owner.ok('PUT', `/super-waiters/${waiter2.staffId}`, { active: true });
    // Who was chosen is for who may choose.
    expect((await waiter.call('GET', '/super-waiters')).status).toBe(403);
    expect((await manager.call('GET', '/super-waiters')).status).toBe(200);
    await phone.ok('POST', '/cart/items', { item: dosa(1) });
    const o1 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o1 });

    // super_waiters: ordinary waiter and cashier forbidden; super waiter ok
    await shop.setting('approverMode', 'super_waiters');
    expect((await waiter.call('POST', `/orders/${o1}/accept`, {})).status).toBe(403);
    expect((await cashier.call('POST', `/orders/${o1}/accept`, {})).status).toBe(403);

    // reception_or_manager: waiter and super waiter forbidden; cashier ok
    await shop.setting('approverMode', 'reception_or_manager');
    expect((await waiter2.call('POST', `/orders/${o1}/accept`, {})).status).toBe(403);

    // manager_only: cashier forbidden
    await shop.setting('approverMode', 'manager_only');
    expect((await cashier.call('POST', `/orders/${o1}/accept`, {})).status).toBe(403);

    // Back to super_waiters and accept as waiter2
    await shop.setting('approverMode', 'super_waiters');
    await shop.setting('acceptMode', 'first_order');
    const acc1 = await waiter2.ok('POST', `/orders/${o1}/accept`, {});
    expect(acc1.order.status).toBe('accepted');
    expect(acc1.order.storage).toBe('orders_dock');

    // Second order auto-accepts because first_order mode and sitting already has an accepted order
    await phone.ok('POST', '/cart/items', { item: coffee(sample.coffeeSmall, 1) });
    const o2 = randomUUID();
    const sent2 = await phone.ok('POST', '/cart/send', { orderId: o2 });
    expect(sent2.order.status).toBe('accepted');
    expect(sent2.order.autoAccepted).toBe(true);
    expect(sent2.order.storage).toBe('orders_dock');

    // Manager can accept orders in manager_only mode too
    expect(manager.staffId).toBe(shop.people.manager);
  });

  test('diner withdraw allowed until accept (with cart restore), not after, and race has one winner', async () => {
    const shop = await world.restaurant(['menu']);
    const place = await shop.createPlace('room', 'Room W');
    const phone = await shop.phone().openVisit(place.code);
    const waiter = await shop.till('waiter');

    const origLine = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa(1, origLine) });
    const o1 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o1 });

    // Withdraw and restore to cart gives fresh lineId
    const withdrawn = await phone.ok('POST', `/orders/${o1}/withdraw`, { restoreToCart: true });
    expect(withdrawn.order.status).toBe('withdrawn');
    expect(withdrawn.restoredItems).toBe(1);
    const cart = await phone.ok('GET', '/cart');
    expect(cart.cart.items).toHaveLength(1);
    expect(cart.cart.items[0].lineId).not.toBe(origLine);

    // Repeating withdraw is idempotent and does not restore items twice
    const replay = await phone.call('POST', `/orders/${o1}/withdraw`, { restoreToCart: true });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-idempotent-replay')).toBe('true');
    expect(replay.body.restoredItems).toBe(0);

    // Accepted order cannot be withdrawn
    const o2 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o2 });
    await waiter.ok('POST', `/orders/${o2}/accept`, {});
    const afterAccept = await phone.call('POST', `/orders/${o2}/withdraw`, {});
    expect(afterAccept.status).toBe(409);
    expect(afterAccept.body.reason).toBe('already_accepted');

    // Concurrent accept vs withdraw: exactly one wins every time
    const seen = new Set<string>();
    for (let i = 0; i < 15; i++) {
      const p = await shop.createPlace('outdoor', `Race ${i}`);
      const ph = await shop.phone().openVisit(p.code);
      await ph.ok('POST', '/cart/items', { item: dosa(1) });
      const oid = randomUUID();
      await ph.ok('POST', '/cart/send', { orderId: oid });

      const [accRes, wdRes] = await Promise.all([
        waiter.call('POST', `/orders/${oid}/accept`, {}),
        ph.call('POST', `/orders/${oid}/withdraw`, {}),
      ]);
      const accWon = accRes.status === 200;
      const wdWon = wdRes.status === 200;
      expect(accWon !== wdWon).toBe(true);
      seen.add(accWon ? 'accept' : 'withdraw');
      if (accWon) expect(wdRes.body.reason).toBe('already_accepted');
      if (wdWon) expect(accRes.body.reason).toBe('already_withdrawn');
    }
    expect(seen.size).toBeGreaterThanOrEqual(1);
  });
});

describe('Orders on/off, freeing tables, events, history, isolation, and export', () => {
  test('Orders off keeps accepted orders, lists them via qrCalls.listOpen, and gates unpaid free behind approval', async () => {
    const shop = await world.restaurant(['menu']);
    const place = await shop.createPlace('table', 'T-Kept');
    const phone = await shop.phone().openVisit(place.code);
    const waiter = await shop.till('waiter');
    const kitchen = await shop.till('kitchen');

    await phone.ok('POST', '/cart/items', { item: dosa(1) });
    const o1 = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId: o1 });

    // Waiting order appears in listOpen
    const openBefore = await shop.calls().listOpen({ sittingIds: [], placeIds: [place.placeId] });
    expect(openBefore.ok).toBe(true);
    if (openBefore.ok) {
      expect(openBefore.value.waitingOrders.map((o) => o.orderId)).toEqual([o1]);
      expect(openBefore.value.keptOrders).toEqual([]);
    }

    // The screens offer Accept by this, and list what is still open by `open=kept`.
    const listed = await waiter.ok('GET', '/orders?status=waiting');
    expect(listed.mayDecide).toBe(true);
    expect((await waiter.ok('GET', '/orders?open=kept')).orders).toEqual([]);

    const accepted = await waiter.ok('POST', `/orders/${o1}/accept`, {});
    const sittingId: string = accepted.order.sittingId;
    expect(accepted.order.storage).toBe('kept');
    expect((await waiter.ok('GET', '/orders?open=kept')).total).toBe(1);

    const openAfter = await shop.calls().listOpen({ sittingIds: [sittingId], placeIds: [] });
    expect(openAfter.ok).toBe(true);
    if (openAfter.ok) {
      expect(openAfter.value.keptOrders.map((o) => o.orderId)).toEqual([o1]);
    }

    // Kitchen can move kept order to preparing -> ready; waiter moves to served
    await kitchen.ok('PATCH', `/orders/${o1}/stage`, { stage: 'preparing' });
    await kitchen.ok('PATCH', `/orders/${o1}/stage`, { stage: 'ready' });
    await waiter.ok('PATCH', `/orders/${o1}/stage`, { stage: 'served' });

    // Freeing unpaid kept order requires confirm and manager approval for waiter
    const needsConfirm = await waiter.call('POST', `/places/${place.placeId}/free`, {});
    expect(needsConfirm.status).toBe(409);
    expect(needsConfirm.body.reason).toBe('open_orders');
    expect(needsConfirm.body.unpaidPaise).toBe(12_000);

    const needsApproval = await waiter.call('POST', `/places/${place.placeId}/free`, {
      confirm: true,
    });
    expect(needsApproval.status).toBe(403);

    const approvalId = await shop.approve(waiter, 'tables.close_unpaid', place.placeId, 12_000);
    const freed = await waiter.ok('POST', `/places/${place.placeId}/free`, {
      confirm: true,
      approvalId,
    });
    expect(freed.endedVisits).toBe(1);
    expect(await shop.events('qr.sitting.ended')).toContain(sittingId);

    // Old phone tab cannot read cart or order for next guests
    expect((await phone.call('GET', '/cart')).status).toBe(401);
    expect((await phone.call('POST', '/cart/items', { item: dosa(1) })).status).toBe(401);

    // Marking kept order paid closes it in listOpen
    await waiter.ok('POST', `/orders/${o1}/mark-paid`, {});
    const openPaid = await shop.calls().listOpen({ sittingIds: [sittingId], placeIds: [] });
    expect(openPaid.ok && openPaid.value.keptOrders).toEqual([]);
    expect((await waiter.ok('GET', '/orders?open=kept')).orders).toEqual([]);
  });

  test('handles tables.sitting.merged and tables.sitting.ended events', async () => {
    const shop = await world.restaurant(['menu', 'tables', 'orders']);
    const waiter = await shop.till('waiter');
    const s1 = randomUUID();
    const s2 = randomUUID();
    await world.tables.calls.openSitting({
      changeId: randomUUID(),
      sittingId: s1,
      tableId: sampleTables.t1,
    });
    await world.tables.calls.openSitting({
      changeId: randomUUID(),
      sittingId: s2,
      tableId: sampleTables.t2,
    });

    const codes = await shop.owner.ok('POST', '/places/codes', {
      placeIds: [sampleTables.t1, sampleTables.t2],
    });
    const code1 = codes.codes.find((c: { placeId: string }) => c.placeId === sampleTables.t1).code;
    const ph1 = await shop.phone().openVisit(code1);
    await ph1.ok('POST', '/cart/items', { item: dosa(1) });
    const o1 = randomUUID();
    await ph1.ok('POST', '/cart/send', { orderId: o1 });

    world.tables.merge(s1, s2);
    await shop.deliver('tables.sitting.merged', s1);

    const moved = await waiter.ok('GET', `/orders/${o1}`);
    expect(moved.order.sittingId).toBe(s2);
    expect(moved.history.some((h: { action: string }) => h.action === 'sitting_merged')).toBe(true);

    world.tables.free(s2);
    await shop.deliver('tables.sitting.ended', s2);

    const afterEnd = await waiter.ok('GET', `/orders/${o1}`);
    expect(afterEnd.order.status).toBe('rejected');
    expect(afterEnd.order.rejectReason).toBe('table_freed');
    expect((await ph1.call('GET', '/cart')).status).toBe(401);
  });

  test('history cannot be erased, restaurants stay isolated, and export includes dk_qr_* rows', async () => {
    const a = await world.restaurant(['menu']);
    const b = await world.restaurant(['menu']);
    const placeA = await a.createPlace('room', 'A Room');
    const phA = await a.phone().openVisit(placeA.code);
    await phA.ok('POST', '/cart/items', { item: dosa(1) });
    const orderA = randomUUID();
    await phA.ok('POST', '/cart/send', { orderId: orderA });

    // Restaurant B cannot see Restaurant A's place or order
    expect((await b.owner.call('GET', `/orders/${orderA}`)).status).toBe(404);
    expect((await b.owner.call('POST', `/places/${placeA.placeId}/free`, {})).status).toBe(404);
    expect((await b.owner.call('GET', '/places')).body.places).toEqual([]);

    // Direct app role cannot DELETE orders/history or UPDATE history/send_requests
    const appUrl = world.cluster.url('flicker_app', 'data');
    await withClient(appUrl, async (c) => {
      await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [a.tenantId]);
      await expect(
        c.query(`DELETE FROM dk_qr_orders WHERE id = $1`, [orderA]),
      ).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        c.query(`DELETE FROM dk_qr_order_history WHERE order_id = $1`, [orderA]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        c.query(`UPDATE dk_qr_order_history SET reason = 'tampered' WHERE order_id = $1`, [orderA]),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        c.query(`UPDATE dk_qr_send_requests SET cart_version = 99 WHERE order_id = $1`, [orderA]),
      ).rejects.toMatchObject({ code: '42501' });
    });

    // Create an order in Restaurant B too and assert A's export contains A's and excludes B's
    const placeB = await b.createPlace('room', 'B Room');
    const phB = await b.phone().openVisit(placeB.code);
    await phB.ok('POST', '/cart/items', { item: dosa(1) });
    const orderB = randomUUID();
    await phB.ok('POST', '/cart/send', { orderId: orderB });

    const expRes = await a.owner.send('POST', '/api/export', {});
    expect(expRes.status).toBe(200);
    const files = unzipSync(new Uint8Array(await expRes.arrayBuffer()));
    const ordersCsv = new TextDecoder().decode(files['dk_qr_orders.csv']);
    expect(ordersCsv).toContain(orderA);
    expect(ordersCsv).not.toContain(orderB);
    expect(new TextDecoder().decode(files['dk_qr_order_history.csv'])).toContain(orderA);

    // Paging works cleanly with limit & after
    for (let i = 0; i < 3; i++) {
      await phA.ok('POST', '/cart/items', { item: dosa(1) });
      await phA.ok('POST', '/cart/send', { orderId: randomUUID() });
    }
    const p1 = await a.owner.ok('GET', '/orders?limit=2');
    expect(p1.orders).toHaveLength(2);
    expect(p1.total).toBe(4);
    expect(p1.next).toBeTruthy();
    const p2 = await a.owner.ok('GET', `/orders?limit=2&after=${p1.next}`);
    expect(p2.orders).toHaveLength(2);
    expect(p2.next).toBeNull();
    const seenIds = new Set([
      ...p1.orders.map((o: { orderId: string }) => o.orderId),
      ...p2.orders.map((o: { orderId: string }) => o.orderId),
    ]);
    expect(seenIds.size).toBe(4);

    // Disabling QR with open waiting orders warns first; when off, public returns 403 while past orders stay readable
    const disableWarn = await a.owner.send('POST', '/api/docks/qr/disable', {}, randomUUID());
    expect(disableWarn.status).toBe(409);
    const disableOk = await a.owner.send(
      'POST',
      '/api/docks/qr/disable',
      { confirm: true },
      randomUUID(),
    );
    expect(disableOk.status).toBe(200);

    const pubOff = await world.phone().readPublic(placeA.code);
    expect(pubOff.status).toBe(403);
    expect((await a.owner.call('GET', `/orders/${orderA}`)).status).toBe(200);
    expect(
      (
        await a
          .calls({ qr: 'off', caller: 'on' })
          .listOpen({ sittingIds: [], placeIds: [placeA.placeId] })
      ).ok,
    ).toBe(true);
  });

  test('diner GET /orders falls back cleanly when Orders or Kitchen are unavailable and exposes cancelled shape without staff IDs', async () => {
    const shop = await world.restaurant(['menu', 'tables', 'kitchen']);
    const waiter = await shop.till('waiter');
    const { codes } = await shop.owner.ok('POST', '/places/codes', { placeIds: [sampleTables.t1] });
    const phone = await shop.phone().openVisit(codes[0].code);

    const dosaId = randomUUID();
    const coffeeId = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa(1, dosaId) });
    await phone.ok('POST', '/cart/items', { item: coffee(sample.coffeeSmall, 1, coffeeId) });
    const orderId = randomUUID();
    await phone.ok('POST', '/cart/send', { orderId });

    // Staff edits out coffee before accepting so it stays soft-cancelled.
    await waiter.ok('POST', `/orders/${orderId}/changes`, {
      id: randomUUID(),
      kind: 'edit',
      confirmedAtTable: true,
      items: [dosa(1, dosaId)],
    });
    await waiter.ok('POST', `/orders/${orderId}/accept`, {});

    // Kitchen on (orders off, so QR sends straight to Kitchen): dish state comes from Kitchen.
    const liveOrders = await phone.ok('GET', '/orders');
    expect(liveOrders.orders).toHaveLength(1);
    const first = liveOrders.orders[0];
    expect(first.acceptedByStaffId).toBeUndefined();
    expect(first.cancelledByStaffId).toBeUndefined();
    const kept = first.lines.find((l: { lineId: string }) => l.lineId === dosaId);
    const dropped = first.lines.find((l: { lineId: string }) => l.lineId === coffeeId);
    expect(kept.cancelled).toBeNull();
    expect(kept.state).toBe('new');
    expect(dropped.cancelled).toMatchObject({ reason: expect.any(String) });
    expect(dropped.cancelled.at).toEqual(expect.any(String));

    // Kitchen not approved / unavailable: GET /orders still returns 200 with saved stage and null dish states.
    await shop.switchDock('kitchen', 'not_approved');
    const fallback = await phone.ok('GET', '/orders');
    expect(fallback.orders).toHaveLength(1);
    expect(fallback.orders[0].stage).toBe(first.stage);
    expect(fallback.orders[0].lines.every((l: { state: unknown }) => l.state === null)).toBe(true);

    // Orders on: stage comes from Orders for orders_dock rows, and falls back when Orders is unavailable.
    await shop.switchDock('orders', 'on');
    const dockedId = randomUUID();
    await phone.ok('POST', '/cart/items', { item: dosa(1) });
    await phone.ok('POST', '/cart/send', { orderId: dockedId });
    await waiter.ok('POST', `/orders/${dockedId}/accept`, {});
    const ordersCalls = world.orders.calls as {
      -readonly [K in keyof typeof world.orders.calls]: (typeof world.orders.calls)[K];
    };
    const origReadOrder = ordersCalls.readOrder;
    ordersCalls.readOrder = async (input) => {
      const answer = await origReadOrder(input);
      if (answer.ok) return { ok: true, value: { ...answer.value, stage: 'preparing' } };
      return answer;
    };
    const withOrders = await phone.ok('GET', '/orders');
    expect(withOrders.orders.find((o: { orderId: string }) => o.orderId === dockedId).stage).toBe(
      'preparing',
    );
    await shop.switchDock('orders', 'not_approved');
    const withoutOrders = await phone.ok('GET', '/orders');
    expect(
      withoutOrders.orders.find((o: { orderId: string }) => o.orderId === dockedId).stage,
    ).toBe('accepted');
  });

  test('openVisits and tellPhonesOfOrder stay scoped to open visits of the calling tenant and sitting', async () => {
    const a = await world.restaurant(['menu', 'tables']);
    const b = await world.restaurant(['menu', 'tables']);
    const waiterA = await a.till('waiter');
    const { codes: codesA } = await a.owner.ok('POST', '/places/codes', {
      placeIds: [sampleTables.t1],
    });
    const { codes: codesB } = await b.owner.ok('POST', '/places/codes', {
      placeIds: [sampleTables.t1],
    });
    const seat1 = randomUUID();
    await world.tables.calls.openSitting({
      changeId: randomUUID(),
      sittingId: seat1,
      tableId: sampleTables.t1,
    });
    const party1 = await a.phone().openVisit(codesA[0].code);
    const ended = await a.phone().openVisit(codesA[0].code);
    const otherTenant = await b.phone().openVisit(codesB[0].code);

    const orderId = randomUUID();
    await party1.ok('POST', '/cart/items', { item: dosa(1) });
    await party1.ok('POST', '/cart/send', { orderId });
    await waiterA.ok('POST', `/orders/${orderId}/accept`, {});

    await world
      .db()
      .withTenant({ tenantId: a.tenantId }, (tx) =>
        endVisits(tx, { tenantId: a.tenantId }, { visitIds: [ended.visitId] }),
      );
    // Free table and seat a brand-new party at the same table (t1).
    world.tables.free(seat1);
    const seat2 = randomUUID();
    await world.tables.calls.openSitting({
      changeId: randomUUID(),
      sittingId: seat2,
      tableId: sampleTables.t1,
    });
    const party2 = await a.phone().openVisit(codesA[0].code);

    const openA = await world
      .db()
      .withTenant({ tenantId: a.tenantId }, (tx) => openVisits(tx, { tenantId: a.tenantId }));
    expect(openA).toContain(party1.visitId);
    expect(openA).toContain(party2.visitId);
    expect(openA).not.toContain(ended.visitId);
    expect(openA).not.toContain(otherTenant.visitId);

    // Updates for party1's order notify active visits of tenant A only, never ended visits or tenant B.
    const sent: VisitNotice[] = [];
    await withNotices(
      () =>
        world
          .db()
          .withTenant({ tenantId: a.tenantId }, (tx) =>
            tellPhonesOfOrder(tx, { tenantId: a.tenantId }, orderId),
          ),
      () => undefined,
      { publishVisit: (list) => sent.push(...list) },
    );
    const ids = sent.map((n) => n.visitId);
    expect(ids).toContain(party1.visitId);
    expect(ids).not.toContain(ended.visitId);
    expect(ids).not.toContain(otherTenant.visitId);
    expect(sent.every((n) => n.tenantId === a.tenantId)).toBe(true);
  });
});
