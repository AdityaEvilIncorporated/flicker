import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { MOST_STATIONS_KEPT } from '../api/input';
import { kitchenManifest } from '../manifest';
import { kitchenWorld, NOON, typed } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = kitchenWorld();
beforeEach(() => {
  world.clock.now = NOON;
});
const refusal = (reason: string, details: object = {}) => ({
  status: 409,
  body: { refusal: { reason, ...details } },
});

describe('the dock', () => {
  test('the Drizzle tables match the database, and nothing can be deleted', async () => {
    const tables = Object.values(schema);
    expect(
      await withClient(world.cluster.url('postgres', 'data'), (c) => schemaDrift(c, tables)),
    ).toEqual([]);
    const rows = await world.superuser<{ name: string; deletable: boolean }>(
      `SELECT relname AS name, has_table_privilege('flicker_app', oid, 'DELETE') AS deletable
         FROM pg_class WHERE relkind = 'r' AND relname LIKE 'dk_kitchen_%' ORDER BY 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([...kitchenManifest.tables].sort());
    expect(rows.filter((r) => r.deletable)).toEqual([]);
    expect(Object.keys(schema)).toHaveLength(kitchenManifest.tables.length);
  });

  test('works alone, beside others, unapproved, stopped and switched off', async () => {
    const place = await world.restaurant();
    const { databases, staff } = world.get();
    const control = (text: string, values: unknown[]) =>
      withClient(world.cluster.url('postgres', 'control'), async (c) => {
        await c.query(text, values);
      });
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: databases.control,
      dataDb: databases.data,
      tenantId: place.tenantId,
      resolveSession: async (c) => {
        c.req.raw.headers.set('x-email-session', place.ownerKey);
        return staff.resolveTenantSession(c);
      },
      setDockControl: (id, stopped) =>
        control(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [id, stopped],
        ),
      setTenantDock: async (tenantId, dockId, { enabled, approved }) => {
        await world.setSwitch(tenantId, dockId, enabled, approved);
      },
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/kitchen/tickets', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': id },
          body: JSON.stringify({ id, to: { label: 'T1' }, note: null, lines: [typed()] }),
        }),
      probeRead: (app) => app.request('/api/docks/kitchen/board'),
      readContains: async (res, id) => (await res.text()).includes(id),
    });
    expect(problems).toEqual([]);
  });

  test('two restaurants never meet, by reading, changing or pointing at each other', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const theirs = await b.kitchen.type('Their table', ['Their Dish']);
    const [ticket] = await b.kitchen.board();
    if (ticket === undefined) throw new Error('No ticket');
    const stationId = await b.kitchen.station('Their station', { spoken: true, slip: true });
    const { itemId } = await b.kitchen.item('Their Dish');

    for (const path of ['/board', '/done', '/to-tell', '/slips', '/stations', '/routing']) {
      expect(JSON.stringify(await a.kitchen.ok('GET', path)), path).not.toContain('Their');
    }
    const lines = [typed()];
    const moves = { to: 'ready', items: [{ itemId, from: 'new' }] };
    for (const [method, path, body] of [
      ['GET', `/orders/${theirs.orderId}`, undefined],
      ['GET', `/board?station=${stationId}`, undefined],
      ['GET', `/board?after=${ticket.ticketId}`, undefined],
      ['PATCH', `/stations/${stationId}`, { name: 'Taken' }],
      ['POST', `/stations/${stationId}/archive`, undefined],
      [
        'POST',
        '/tickets',
        { id: randomUUID(), to: { orderId: theirs.orderId }, note: null, lines },
      ],
      ['POST', `/orders/${theirs.orderId}/cancel`, { lineIds: theirs.lineIds, reason: 'No' }],
      ['POST', `/orders/${theirs.orderId}/release`, { course: 1 }],
      ['POST', '/items/move', moves],
      ['POST', '/items/more-time', { itemIds: [itemId], minutes: 5 }],
      ['POST', '/items/problem', { itemIds: [itemId], problem: null }],
      ['POST', '/tickets/told', { ticketIds: [ticket.ticketId] }],
      ['POST', '/tickets/seen', { ticketIds: [ticket.ticketId] }],
      ['POST', `/tickets/${ticket.ticketId}/copy`, undefined],
    ] as const) {
      expect((await a.kitchen.call(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    const route = { kind: 'item', targetId: randomUUID(), stationId };
    expect(await a.kitchen.call('PUT', '/routing', { routes: [route] })).toMatchObject(
      refusal('station_gone'),
    );
    // The same line id in another restaurant is another line, and both have a ticket 1.
    await a.kitchen.type('Ours', [{ lineId: theirs.lineIds[0], name: 'Our Dish' }]);
    expect(await a.kitchen.board()).toMatchObject([{ number: 1, label: 'Ours' }]);
    // The matching success, on their own.
    expect((await b.kitchen.call('POST', '/items/move', moves)).status).toBe(200);
    expect(await b.kitchen.board()).toHaveLength(1);
  });

  test("is in the owner's download", async () => {
    const { kitchen, owner } = await world.restaurant();
    await kitchen.type('T4', ['Ghee Roast']);
    const res = await owner.send('POST', '/api/export');
    expect(res.status).toBe(200);
    const zip = Buffer.from(await res.arrayBuffer());
    // File names stand in a zip as they are. What is in the files is tested in the base.
    for (const table of kitchenManifest.tables) {
      expect(zip.includes(`${table}.csv`), table).toBe(true);
    }
  });

  test('says what is open before it is switched off', async () => {
    const { kitchen, owner } = await world.restaurant();
    await kitchen.type('T4', ['Idli']);
    const res = await owner.send('POST', '/api/docks/kitchen/disable', {});
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      openItemsTotal: 1,
      openItems: [{ kind: 'ticket', label: 'T4, ticket 1' }],
    });
  });
});

describe('who may do what', () => {
  test('each role has its own part', async () => {
    const place = await world.restaurant();
    const { orderId, lineIds } = await place.kitchen.type('T4', ['Idli']);
    const waiter = place.as(await place.till('waiter'));
    const cook = await place.cook();
    const idli = await cook.item('Idli');

    expect((await waiter.move('ready', [idli])).status).toBe(403);
    expect((await waiter.call('POST', '/stations', {})).status).toBe(403);
    expect((await cook.call('POST', '/stations', {})).status).toBe(403);
    expect((await cook.call('PUT', '/routing', {})).status).toBe(403);
    const more = { itemIds: [idli.itemId], minutes: 5 };
    expect((await waiter.call('POST', '/items/more-time', more)).status).toBe(403);
    expect((await waiter.call('POST', '/tickets/seen', { ticketIds: [randomUUID()] })).status).toBe(
      403,
    );

    expect((await cook.move('ready', [idli])).status).toBe(200);
    expect((await waiter.move('served', [{ ...idli, state: 'ready' }])).status).toBe(200);
    await waiter.type('T5', ['Vada']);
    await cook.type('T6', ['Pongal']);
    const cancel = { lineIds, reason: 'Wrong table' };
    expect((await waiter.call('POST', `/orders/${orderId}/cancel`, cancel)).status).toBe(200);
  });
});

describe('stations', () => {
  test('the main station is there from the start and cannot be removed', async () => {
    const { kitchen, tenantId } = await world.restaurant();
    const { stations } = await kitchen.ok('GET', '/stations');
    expect(stations).toEqual([
      expect.objectContaining({ id: tenantId, name: 'Kitchen', main: true, screen: true }),
    ]);
    expect(await kitchen.call('POST', `/stations/${tenantId}/archive`)).toMatchObject(
      refusal('main_station'),
    );
    await kitchen.ok('PATCH', `/stations/${tenantId}`, { name: 'Hot kitchen' });
    await kitchen.type('T1', ['Idli']);
    expect(await kitchen.board()).toMatchObject([{ stationName: 'Hot kitchen' }]);
  });

  test('screen, slip and spoken in any mix, and never none', async () => {
    const { kitchen } = await world.restaurant();
    const id = await kitchen.station('Dosa');
    const change = (body: object) => kitchen.call('PATCH', `/stations/${id}`, body);
    expect(await change({ screen: false })).toMatchObject(refusal('needs_an_output'));
    expect((await change({ screen: false, slip: true })).status).toBe(200);
    expect(await change({ slip: false })).toMatchObject(refusal('needs_an_output'));
    expect((await change({ slip: false, spoken: true })).status).toBe(200);
    const none = { id: randomUUID(), name: 'X', targetMinutes: 5 };
    const off = { screen: false, slip: false, spoken: false };
    expect(await kitchen.call('POST', '/stations', { ...none, ...off })).toMatchObject(
      refusal('needs_an_output'),
    );
    expect(
      await kitchen.call('POST', '/stations', { ...none, ...off, screen: true, name: 'dosa' }),
    ).toMatchObject(refusal('name_taken'));
  });

  test('removed stations count towards a limit, and what is there still works', async () => {
    const { kitchen, tenantId } = await world.restaurant();
    const dosa = await kitchen.station('Dosa');
    await world.superuser(
      `INSERT INTO dk_kitchen_stations (tenant_id, id, name, target_minutes, screen, slip, spoken,
                                        archived_at)
       SELECT $1, gen_random_uuid(), 'Old ' || n, 10, true, false, false, now()
         FROM generate_series(1, $2::int - 1
                - (SELECT count(*)::int FROM dk_kitchen_stations WHERE tenant_id = $1)) n`,
      [tenantId, MOST_STATIONS_KEPT],
    );
    const drinks = await kitchen.station('Drinks');
    await kitchen.ok('POST', `/stations/${drinks}/archive`);
    const more = { id: randomUUID(), name: 'Tandoor', targetMinutes: 5 };
    const outputs = { screen: true, slip: false, spoken: false };
    expect(await kitchen.call('POST', '/stations', { ...more, ...outputs })).toMatchObject(
      refusal('archive_full', { most: MOST_STATIONS_KEPT }),
    );
    await kitchen.ok('PATCH', `/stations/${dosa}`, { name: 'Tandoor' });
    const kept = await world.superuser('SELECT 1 FROM dk_kitchen_stations WHERE tenant_id = $1', [
      tenantId,
    ]);
    expect(kept).toHaveLength(MOST_STATIONS_KEPT);
  });

  test('a station with open tickets is not removed, and later its items go to the main one', async () => {
    const { kitchen } = await world.restaurant();
    const stationId = await kitchen.station('Dosa');
    await kitchen.type('T1', [{ name: 'Idli', stationId }]);
    expect(await kitchen.call('POST', `/stations/${stationId}/archive`)).toMatchObject(
      refusal('station_busy', { openTickets: 1 }),
    );
    await kitchen.move('served', [await kitchen.item('Idli')]);
    await kitchen.ok('POST', `/stations/${stationId}/archive`);
    const lines = [typed({ stationId })];
    const ticket = { id: randomUUID(), to: { label: 'T2' }, note: null, lines };
    expect(await kitchen.call('POST', '/tickets', ticket)).toMatchObject(refusal('station_gone'));
    // Its old ticket still says where it was made.
    const { tickets } = await kitchen.ok('GET', '/done');
    expect(tickets).toMatchObject([{ stationName: 'Dosa' }]);
    expect(await kitchen.move('preparing', tickets[0].items)).toMatchObject(
      refusal('station_gone'),
    );
  });
});

describe('a typed ticket', () => {
  test('is split by station, with one number for all of it', async () => {
    const { kitchen, tenantId } = await world.restaurant();
    const drinks = await kitchen.station('Drinks');
    await kitchen.type('T4', [
      'Masala Dosa',
      { name: 'Filter Coffee', stationId: drinks, amount: { unit: 'piece', count: 4 } },
      { name: 'Kaju Katli', amount: { unit: 'gram', grams: 250 } },
    ]);
    const tickets = await kitchen.board();
    expect(tickets).toHaveLength(2);
    expect(new Set(tickets.map((k) => k.batchId)).size).toBe(1);
    expect(tickets.map((k) => k.number)).toEqual([1, 1]);
    expect(await kitchen.board(`?station=${drinks}`)).toMatchObject([
      { mark: 'new', label: 'T4', items: [{ name: 'Filter Coffee', quantity: 4, unit: 'piece' }] },
    ]);
    expect(await kitchen.board(`?station=${tenantId}`)).toMatchObject([
      { items: [{ name: 'Masala Dosa' }, { name: 'Kaju Katli', quantity: 250, unit: 'gram' }] },
    ]);
  });

  test('sent again is one ticket, and its id cannot be used for another', async () => {
    const { kitchen } = await world.restaurant();
    const ticket = { id: randomUUID(), to: { label: 'T4' }, note: null, lines: [typed()] };
    const answers = await Promise.all(
      [1, 2, 3].map(() => kitchen.call('POST', '/tickets', ticket)),
    );
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(answers.filter((a) => a.headers.get('x-idempotent-replay') === 'true')).toHaveLength(2);
    expect(await kitchen.board()).toHaveLength(1);
    expect(
      await kitchen.call('POST', '/tickets', { ...ticket, to: { label: 'T5' } }),
    ).toMatchObject(refusal('id_used'));
  });

  test('more for the same order is its own ticket, marked ADDED', async () => {
    const { kitchen } = await world.restaurant();
    const { orderId } = await kitchen.type('T4', ['Idli']);
    world.wait(3);
    await kitchen.type('', ['Vada'], { to: { orderId } });
    expect(await kitchen.board()).toMatchObject([
      { mark: 'new', number: 1, label: 'T4', items: [{ name: 'Idli' }] },
      { mark: 'added', number: 2, label: 'T4', items: [{ name: 'Vada' }] },
    ]);
  });

  test('a cancelled line is its own ticket, marked CANCELLED, until the cook has seen it', async () => {
    const { kitchen } = await world.restaurant();
    const { orderId, lineIds } = await kitchen.type('T4', ['Idli', 'Vada']);
    await kitchen.move('preparing', [await kitchen.item('Idli')]);
    const cancel = { lineIds: lineIds.slice(0, 1), reason: 'Changed their mind' };
    await kitchen.ok('POST', `/orders/${orderId}/cancel`, cancel);
    await kitchen.ok('POST', `/orders/${orderId}/cancel`, cancel);
    const tickets = await kitchen.board();
    expect(tickets.map((k) => k.mark).sort()).toEqual(['cancelled', 'new']);
    const cancelled = tickets.find((k) => k.mark === 'cancelled');
    expect(cancelled).toMatchObject({
      reason: 'Changed their mind',
      items: [{ name: 'Idli', state: 'cancelled', cancelledFrom: 'preparing', number: 1 }],
    });
    // The first ticket keeps the item and shows what happened to it.
    expect(tickets.find((k) => k.mark === 'new')?.items).toMatchObject([
      { name: 'Idli', state: 'cancelled' },
      { name: 'Vada', state: 'new' },
    ]);
    await kitchen.ok('POST', '/tickets/seen', { ticketIds: [cancelled?.ticketId] });
    expect(await kitchen.board()).toMatchObject([{ mark: 'new' }]);
    const [item] = cancelled?.items ?? [];
    if (item === undefined) throw new Error('No item');
    expect(await kitchen.move('ready', [{ ...item, state: 'new' }])).toMatchObject(
      refusal('moved_by_someone', { items: [{ itemId: item.itemId, state: 'cancelled' }] }),
    );
  });

  test('a practice ticket is marked, has no number, and is left out of the figures', async () => {
    const { kitchen } = await world.restaurant();
    await kitchen.type('T1', ['Idli']);
    const { orderId } = await kitchen.type('', ['Tea'], { to: { practice: true } });
    await kitchen.type('', ['Bun'], { to: { orderId } });
    await kitchen.type('T2', ['Idli']);
    expect((await kitchen.board()).map((k) => [k.label, k.number, k.practice])).toEqual(
      expect.arrayContaining([
        ['T1', 1, false],
        ['Practice', 0, true],
        ['T2', 2, false],
      ]),
    );
    await kitchen.move('preparing', [await kitchen.item('Tea')]);
    world.wait(5);
    await kitchen.move('ready', [await kitchen.item('Tea')]);
    await kitchen.move('served', [await kitchen.item('Tea')]);
    expect(await kitchen.ok('GET', '/done')).toMatchObject({
      tickets: [{ practice: true }],
      today: { done: 0, averageSeconds: null },
    });
  });

  test('numbers start again each day in India', async () => {
    const { kitchen } = await world.restaurant();
    world.clock.now = new Date('2026-12-28T18:29:00Z'); // 23:59
    await kitchen.type('T1', ['Idli']);
    await kitchen.type('T2', ['Idli']);
    world.wait(2);
    await kitchen.type('T3', ['Idli']);
    expect((await kitchen.board()).map((k) => [k.label, k.number])).toEqual(
      expect.arrayContaining([
        ['T1', 1],
        ['T2', 2],
        ['T3', 1],
      ]),
    );
  });
});

describe('cooking', () => {
  test('New, Preparing, Ready, Served, back again, and off the board when all is served', async () => {
    const { kitchen, sent } = await world.restaurant();
    const { orderId } = await kitchen.type('T4', ['Idli', 'Vada']);
    const idli = () => kitchen.item('Idli');
    await kitchen.move('preparing', [await idli()]);
    world.wait(4);
    await kitchen.move('ready', [await idli()]);
    expect(await sent(orderId)).not.toContain('ready');
    await kitchen.move('ready', [await kitchen.item('Vada')]);
    expect((await sent(orderId)).filter((e) => e === 'ready')).toHaveLength(1);
    expect(await kitchen.board()).toHaveLength(1);

    const both = (await kitchen.board())[0]?.items ?? [];
    await kitchen.move('served', both);
    expect(await kitchen.board()).toEqual([]);
    const done = await kitchen.ok('GET', '/done');
    expect(done).toMatchObject({ total: 1, today: { done: 1, averageSeconds: 240 } });

    // Recall to the board.
    await kitchen.move('preparing', [done.tickets[0].items[0]]);
    expect(await kitchen.board()).toMatchObject([
      { doneAt: null, items: [{ state: 'preparing', readyAt: null }, { state: 'served' }] },
    ]);
    expect((await kitchen.ok('GET', '/done')).total).toBe(0);
  });

  test('two cooks: the same tap agrees, a late one is refused, and nothing is half done', async () => {
    const { kitchen } = await world.restaurant();
    await kitchen.type('T4', ['Idli', 'Vada']);
    const shown = (await kitchen.board())[0]?.items ?? [];
    const taps = await Promise.all([1, 2].map(() => kitchen.move('ready', shown)));
    expect(taps.map((r) => r.status)).toEqual([200, 200]);
    const [idli] = shown;
    if (idli === undefined) throw new Error('No item');
    await kitchen.move('served', [{ ...idli, state: 'ready' }]);
    expect(await kitchen.move('preparing', shown)).toMatchObject(refusal('moved_by_someone'));
    expect((await kitchen.board())[0]?.items.map((i) => i.state)).toEqual(['served', 'ready']);
  });

  test('a tap that arrives again later does not undo what came after it', async () => {
    const { kitchen } = await world.restaurant();
    await kitchen.type('T4', ['Idli']);
    const idli = await kitchen.item('Idli');
    const tap = randomUUID();
    await kitchen.move('ready', [idli], tap);
    await kitchen.move('new', [{ ...idli, state: 'ready' }]);
    expect((await kitchen.move('ready', [idli], tap)).status).toBe(200);
    expect((await kitchen.item('Idli')).state).toBe('new');
  });

  test('is late after the target of its station, and more time moves that', async () => {
    const { kitchen } = await world.restaurant();
    const stationId = await kitchen.station('Dosa', { targetMinutes: 12 });
    await kitchen.type('T4', [{ name: 'Dosa', stationId }]);
    world.wait(12);
    expect((await kitchen.item('Dosa')).late).toBe(false);
    world.wait(1);
    const dosa = await kitchen.item('Dosa');
    expect(dosa).toMatchObject({ late: true, dueAt: '2026-12-28T06:42:00.000Z' });
    await kitchen.ok('POST', '/items/more-time', { itemIds: [dosa.itemId], minutes: 5 });
    expect(await kitchen.item('Dosa')).toMatchObject({
      late: false,
      dueAt: '2026-12-28T06:47:00.000Z',
    });
    world.wait(60);
    await kitchen.move('ready', [dosa]);
    expect((await kitchen.item('Dosa')).late).toBe(false);
  });

  test('a problem is shown until it is solved or the food is ready', async () => {
    const { kitchen, sent } = await world.restaurant();
    const { orderId } = await kitchen.type('T4', ['Dosa']);
    const dosa = await kitchen.item('Dosa');
    const flag = (problem: object | null) =>
      kitchen.call('POST', '/items/problem', { itemIds: [dosa.itemId], problem });
    await flag({ note: 'No butter left' });
    expect((await kitchen.item('Dosa')).problem).toMatchObject({ note: 'No butter left' });
    expect((await sent(orderId)).length).toBe(2);
    await flag(null);
    expect((await kitchen.item('Dosa')).problem).toBeNull();
    await flag({ note: null });
    expect((await kitchen.item('Dosa')).problem).toMatchObject({ note: null });
    await kitchen.move('served', [dosa]);
    expect(await flag({ note: null })).toMatchObject(refusal('finished'));
  });
});

describe('courses', () => {
  test('a held course waits, does not run late, and starts when it is released', async () => {
    const { kitchen } = await world.restaurant();
    const { orderId, lineIds } = await kitchen.type('T5', [
      { name: 'Vada', course: 1 },
      { name: 'Meals', course: 2, hold: true },
    ]);
    world.wait(60);
    const meals = await kitchen.item('Meals');
    expect(meals).toMatchObject({ held: true, late: false, dueAt: null });
    expect(await kitchen.move('preparing', [meals])).toMatchObject(refusal('held'));
    const release = await kitchen.ok('POST', `/orders/${orderId}/release`, { course: 2 });
    expect(release).toEqual({ lineIds: [lineIds[1]] });
    expect(await kitchen.item('Meals')).toMatchObject({
      held: false,
      startAt: world.clock.now.toISOString(),
    });

    await kitchen.ok('POST', `/orders/${orderId}/hold`, { course: 2 });
    expect((await kitchen.item('Meals')).held).toBe(true);
    await kitchen.ok('POST', `/orders/${orderId}/release`, { course: 2 });
    await kitchen.move('preparing', [await kitchen.item('Meals')]);
    expect(await kitchen.call('POST', `/orders/${orderId}/hold`, { course: 2 })).toMatchObject(
      refusal('already_started', { lineIds: [lineIds[1]] }),
    );
    const none = await kitchen.call('POST', `/orders/${orderId}/hold`, { course: 3 });
    expect(none.status).toBe(404);
  });
});

describe('slips and telling the kitchen', () => {
  test('each change waits as its own slip until it is printed, and a second one is a copy', async () => {
    const { kitchen, tenantId } = await world.restaurant();
    await kitchen.ok('PATCH', `/stations/${tenantId}`, { screen: false, slip: true });
    const { orderId, lineIds } = await kitchen.type('T4', [
      'Idli',
      { name: 'Meals', course: 2, hold: true },
    ]);
    world.wait(1);
    await kitchen.type('', ['Vada'], { to: { orderId } });
    world.wait(1);
    await kitchen.ok('POST', `/orders/${orderId}/release`, { course: 2 });
    world.wait(1);
    await kitchen.ok('POST', `/orders/${orderId}/cancel`, { lineIds: [lineIds[0]], reason: 'No' });
    world.wait(1);
    const { slips } = await kitchen.ok('GET', '/slips');
    type Slip = { slipId: string; copy: boolean; ticket: { mark: string; ticketId: string } };
    const marks = (list: Slip[]) => list.map((s) => [s.ticket.mark, s.copy]);
    expect(marks(slips)).toEqual([
      ['new', false],
      ['added', false],
      ['released', false],
      ['cancelled', false],
    ]);
    const slipIds = slips.slice(0, 3).map((s: Slip) => s.slipId);
    await kitchen.ok('POST', '/slips/printed', { slipIds });
    await kitchen.ok('POST', `/tickets/${slips[0].ticket.ticketId}/copy`);
    expect(marks((await kitchen.ok('GET', '/slips')).slips)).toEqual([
      ['cancelled', false],
      ['new', true],
    ]);
    // Without a screen it is not on the board, which says that something is open there.
    const board = await kitchen.ok('GET', '/board');
    expect(board.tickets).toEqual([]);
    expect(board.stations).toMatchObject([{ screen: false, openTickets: 2 }]);
  });

  test('what has to be said aloud is listed until the waiter has said it', async () => {
    const place = await world.restaurant();
    const { kitchen, tenantId } = place;
    await kitchen.type('T1', ['Idli']);
    expect((await kitchen.ok('GET', '/to-tell')).total).toBe(0);
    await kitchen.ok('PATCH', `/stations/${tenantId}`, { spoken: true });
    await kitchen.type('T4', ['Dosa']);
    const waiter = place.as(await place.till('waiter'));
    const list = await waiter.ok('GET', '/to-tell');
    expect(list).toMatchObject({ total: 1, tickets: [{ label: 'T4', toTell: true }] });
    await waiter.ok('POST', '/tickets/told', { ticketIds: [list.tickets[0].ticketId] });
    expect((await waiter.ok('GET', '/to-tell')).total).toBe(0);
    expect((await kitchen.board()).find((k) => k.label === 'T4')).toMatchObject({
      toTell: false,
      toldAt: NOON.toISOString(),
    });
  });
});

test('the board pages without leaving a ticket out', async () => {
  const { kitchen } = await world.restaurant();
  for (let i = 1; i <= 5; i += 1) await kitchen.type(`T${i}`, ['Idli']);
  const seen: string[] = [];
  let after = '';
  for (;;) {
    const page = await kitchen.ok('GET', `/board?limit=2${after}`);
    expect(page.total).toBe(5);
    seen.push(...page.tickets.map((k: { label: string }) => k.label));
    if (page.next === null) break;
    after = `&after=${page.next}`;
  }
  expect(seen.sort()).toEqual(['T1', 'T2', 'T3', 'T4', 'T5']);
});
