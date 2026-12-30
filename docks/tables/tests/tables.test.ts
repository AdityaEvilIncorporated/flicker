import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { unzipSync, strFromU8 } from 'fflate';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { MOST_KEPT } from '../api/input';
import * as t from '../db/schema';
import { tablesWorld } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = tablesWorld();
afterEach(() => {
  world.clock.now = undefined;
});

describe('the records', () => {
  test('match the Drizzle tables, and nothing can be deleted but old repeats', async () => {
    expect(
      await withClient(world.cluster.url('postgres', 'data'), (c) =>
        schemaDrift(c, [
          t.sections,
          t.tables,
          t.sittings,
          t.places,
          t.movedVisits,
          t.orders,
          t.issues,
          t.guests,
          t.changes,
        ]),
      ),
    ).toEqual([]);
    const rows = await world.superuser<{ name: string }>(
      `SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relname LIKE 'dk\\_tables\\_%'
         AND has_table_privilege('flicker_app', oid, 'DELETE')`,
    );
    expect(rows).toEqual([{ name: 'dk_tables_changes' }]);
  });

  test('work alone, beside others, unapproved, stopped and switched off', async () => {
    const place = await world.restaurant();
    const { databases, staff } = world.get();
    const control = (text: string, values: unknown[]) =>
      withClient(world.cluster.url('postgres', 'control'), async (c) => {
        await c.query(text, values);
      });
    const spare = await place.add(...Array.from({ length: 12 }, (_, i) => `M${i}`));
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
      setTenantDock: (tenantId, dockId, flags) =>
        control(
          `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
          [tenantId, dockId, flags.approved, flags.enabled],
        ),
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/tables/sittings', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': id },
          body: JSON.stringify({ id, tableIds: [spare.pop()], guests: 2 }),
        }),
      probeRead: (app) => app.request('/api/docks/tables'),
      readContains: async (res, id) => (await res.text()).includes(id),
    });
    expect(problems).toEqual([]);
  });

  test('of two restaurants never meet, whatever ids are sent', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const [mine = ''] = await a.add('T1');
    // The same name is free in every restaurant.
    const [theirs = '', other = ''] = await b.add('T1', 'T2');
    const theirSitting = await b.owner.seat([theirs]);
    const mySitting = await a.owner.seat([mine]);

    expect(JSON.stringify(await a.owner.floor())).not.toContain(theirs);
    const move = { from: [mine], to: [other] };
    for (const [method, path, body] of [
      ['GET', `/sittings/${theirSitting}`],
      ['POST', `/sittings/${theirSitting}/free`, {}],
      ['POST', `/sittings/${theirSitting}/move`, { from: [theirs], to: [other] }],
      ['POST', `/sittings/${mySitting}/move`, move],
      ['POST', `/sittings/${mySitting}/merge`, { into: theirSitting }],
      ['PUT', `/sittings/${theirSitting}/bill`, { bill: 'paid' }],
      ['POST', '/codes', { tableIds: [theirs] }],
      ['POST', `/tables/${other}/archive`, { version: 1 }],
    ] as const) {
      const { status } = await a.owner.call(method, path, body);
      expect(status, `${method} ${path}`).toBe(404);
    }
    const id = randomUUID();
    expect(
      (await a.owner.call('POST', '/sittings', { id, tableIds: [other], guests: 1 })).status,
    ).toBe(404);
    expect(
      await a.calls().readSitting({ by: { kind: 'sitting', sittingId: theirSitting } }),
    ).toEqual({ ok: false, refusal: { reason: 'not_found' } });
    expect(await b.owner.state(theirs)).toBe('seated');
    expect(await b.owner.state(other)).toBe('free');
  });

  test("are in the owner's download", async () => {
    const place = await world.restaurant();
    const [table = ''] = await place.add('Window seat');
    await place.owner.seat([table], 3);
    const res = await place.owner.send('POST', '/api/export');
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    const names = Object.keys(files);
    for (const name of world.dock.manifest.tables) expect(names).toContain(`${name}.csv`);
    expect(strFromU8(files['dk_tables_tables.csv'] ?? new Uint8Array())).toContain('Window seat');
  });
});

describe('the floor plan', () => {
  test('sections, tables and places stay where they were put', async () => {
    const { owner, events } = await world.restaurant();
    const [hall, patio] = [randomUUID(), randomUUID()];
    const [t1, t2, p1] = [randomUUID(), randomUUID(), randomUUID()];
    await owner.ok('POST', '/tables', {
      id: randomUUID(),
      sections: [
        { id: hall, name: 'Main hall' },
        { id: patio, name: 'Patio' },
      ],
      tables: [
        { id: t2, name: 'T2', sectionId: hall, seats: 6, shape: 'long', plan: { x: 4, y: 1 } },
        { id: t1, name: 'T1', sectionId: hall, seats: 2 },
        { id: p1, name: 'P1', sectionId: patio, seats: 4, shape: 'round' },
      ],
    });
    const seen = async () => (await owner.floor()).tables.map((x: { name: string }) => x.name);
    expect(await seen()).toEqual(['T2', 'T1', 'P1']);
    expect(await owner.table(t2)).toMatchObject({ seats: 6, shape: 'long', plan: { x: 4, y: 1 } });

    // Seating and freeing never move a tile.
    const sitting = await owner.seat([t1]);
    expect(await seen()).toEqual(['T2', 'T1', 'P1']);
    await owner.free(sitting);

    const asSeen = async () => {
      const floor = await owner.floor();
      return {
        sectionIds: floor.sections.map((x: { id: string }) => x.id),
        tables: floor.tables.map(({ id, sectionId }: { id: string; sectionId: string | null }) => ({
          id,
          sectionId,
        })),
      };
    };
    const layout = {
      from: await asSeen(),
      sectionIds: [patio, hall],
      tables: [
        { id: t1, sectionId: patio, plan: { x: 0, y: 0 } },
        { id: p1, sectionId: patio, plan: null },
        { id: t2, sectionId: hall, plan: null },
      ],
    };
    await owner.ok('PUT', '/layout', layout);
    expect(await seen()).toEqual(['T1', 'P1', 'T2']);
    expect(await owner.table(t1)).toMatchObject({ sectionId: patio, plan: { x: 0, y: 0 } });
    expect(await events('tables.table.changed')).toHaveLength(4);

    // Someone added a table meanwhile: nothing moves.
    await owner.ok('POST', '/tables', {
      id: randomUUID(),
      tables: [{ id: randomUUID(), name: 'T3', sectionId: null, seats: 4 }],
    });
    expect(await owner.refused('PUT', '/layout', layout)).toEqual({ reason: 'changed_by_someone' });
    expect(await seen()).toEqual(['T1', 'P1', 'T2', 'T3']);
  });

  test('a new layout does not undo a move or an order made meanwhile', async () => {
    const { owner } = await world.restaurant();
    const [hall, patio, t1, t2] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await owner.ok('POST', '/tables', {
      id: randomUUID(),
      sections: [
        { id: hall, name: 'Hall' },
        { id: patio, name: 'Patio' },
      ],
      tables: [
        { id: t1, name: 'T1', sectionId: hall, seats: 4 },
        { id: t2, name: 'T2', sectionId: hall, seats: 4 },
      ],
    });
    const at = (id: string, sectionId: string) => ({ id, sectionId });
    const from = { sectionIds: [hall, patio], tables: [at(t1, hall), at(t2, hall)] };
    const send = (tables: ReturnType<typeof at>[], sectionIds = [hall, patio]) => ({
      from,
      sectionIds,
      tables: tables.map((x) => ({ ...x, plan: null })),
    });
    const swapped = send([at(t2, hall), at(t1, hall)]);

    // Someone moves T2 to the patio: the same tables exist, in another place.
    const edit = { name: 'T2', sectionId: patio, seats: 4, shape: 'square' };
    await owner.ok('PUT', `/tables/${t2}`, { ...edit, version: 1 });
    expect(await owner.refused('PUT', '/layout', swapped)).toEqual({
      reason: 'changed_by_someone',
    });
    expect(await owner.table(t2)).toMatchObject({ sectionId: patio });

    // Two people reorder from the same floor: the second is told.
    await owner.ok('PUT', `/tables/${t2}`, { ...edit, sectionId: hall, version: 2 });
    await owner.ok('PUT', '/layout', send([at(t1, hall), at(t2, hall)], [patio, hall]));
    expect(await owner.refused('PUT', '/layout', swapped)).toEqual({
      reason: 'changed_by_someone',
    });
  });

  test('names are unique while in use, edits need the version that was seen', async () => {
    const { owner, add } = await world.restaurant();
    const [one = '', two = ''] = await add('T1', 'T2');
    const edit = { name: 't1', sectionId: null, seats: 4, shape: 'square' };
    expect(await owner.refused('PUT', `/tables/${two}`, { ...edit, version: 1 })).toEqual({
      reason: 'name_taken',
      ids: [two],
    });
    // Its own name in other letters is fine.
    await owner.ok('PUT', `/tables/${one}`, { ...edit, version: 1 });
    expect(await owner.refused('PUT', `/tables/${one}`, { ...edit, version: 1 })).toEqual({
      reason: 'changed_by_someone',
      version: 2,
    });
    const twice = ['A1', 'a1'].map((name) => ({
      id: randomUUID(),
      name,
      sectionId: null,
      seats: 4,
    }));
    const both = await owner.refused('POST', '/tables', { id: randomUUID(), tables: twice });
    expect(both.reason).toBe('name_taken');
    await owner.ok('POST', `/tables/${one}/archive`, { version: 2 });
    await add('T1');
  });

  test('a table in use cannot be archived, and its code stops with it', async () => {
    const { owner, add, tenantId } = await world.restaurant(['qr']);
    const [table = '', asked = ''] = await add('T1', 'T2');
    const code = (await owner.ok('POST', '/codes', { tableIds: [table] })).codes[0];
    // Asking again gives the same code, and so does a new name.
    const edit = { version: 1, name: 'Corner', sectionId: null, seats: 2, shape: 'round' };
    await owner.ok('PUT', `/tables/${table}`, edit);
    expect((await owner.ok('POST', '/codes', { tableIds: [table] })).codes[0]).toEqual(code);

    const sitting = await owner.seat([table]);
    const archive = () => owner.refused('POST', `/tables/${table}/archive`, { version: 2 });
    expect((await archive()).reason).toBe('table_occupied');
    await owner.free(sitting);
    await owner.ok('POST', `/tables/${table}/archive`, { version: 2 });
    const [left] = await world.superuser<{ retired: boolean }>(
      `SELECT retired_at IS NOT NULL AS retired FROM public_codes WHERE tenant_id = $1 AND id = $2`,
      [tenantId, code.codeId],
    );
    expect(left?.retired).toBe(true);

    world.qr.open.calls.push({
      callId: randomUUID(),
      placeId: asked,
      sittingId: null,
      reason: 'water',
      note: null,
      openedAt: new Date().toISOString(),
      takenByStaffId: null,
    });
    const refusal = await owner.refused('POST', `/tables/${asked}/archive`, { version: 1 });
    expect(refusal.reason).toBe('table_in_use');
    world.qr.open.calls.length = 0;
  });

  test('a section with tables stays', async () => {
    const { owner } = await world.restaurant();
    const [section, table] = [randomUUID(), randomUUID()];
    await owner.ok('POST', '/tables', {
      id: randomUUID(),
      sections: [{ id: section, name: 'Hall' }],
      tables: [{ id: table, name: 'T1', sectionId: section, seats: 4 }],
    });
    const archive = { version: 1 };
    expect(await owner.refused('POST', `/sections/${section}/archive`, archive)).toEqual({
      reason: 'section_not_empty',
      tables: 1,
    });
    await owner.ok('POST', `/tables/${table}/archive`, { version: 1 });
    await owner.ok('POST', `/sections/${section}/archive`, archive);
    expect((await owner.floor()).sections).toEqual([]);
  });

  test('only owners and managers change it, and a waiter serves', async () => {
    const place = await world.restaurant();
    const [table = ''] = await place.add('T1');
    const waiter = await place.till('waiter');
    const manager = await place.till('manager');
    const one = (name: string) => ({
      id: randomUUID(),
      tables: [{ id: randomUUID(), name, sectionId: null, seats: 4 }],
    });
    expect((await waiter.call('POST', '/tables', one('T2'))).status).toBe(403);
    expect((await waiter.call('POST', '/codes', { tableIds: [table] })).status).toBe(403);
    await manager.ok('POST', '/tables', one('T2'));
    await waiter.free(await waiter.seat([table]));

    // Cashiers see the floor. The kitchen does not need it. Neither seats anyone.
    const as = async (role: string, pin: string) => {
      const staffId = randomUUID();
      await place.owner.send('POST', '/api/staff', { id: staffId, name: role, role, pin });
      const device = place.byEmail();
      const { outletId } = place;
      await device.send('POST', '/api/devices', { id: randomUUID(), name: role, outletId });
      await device.send('POST', '/api/staff-session', { staffId, pin });
      return world.as(device);
    };
    const seat = () => ({ id: randomUUID(), tableIds: [table], guests: 1 });
    const cashier = await as('cashier', '8246');
    expect((await cashier.call('GET', '')).status).toBe(200);
    expect((await cashier.call('POST', '/sittings', seat())).status).toBe(403);
    const kitchen = await as('kitchen', '9513');
    expect((await kitchen.call('GET', '')).status).toBe(403);
    expect((await kitchen.call('POST', '/sittings', seat())).status).toBe(403);
  });
});

describe('how much is kept', () => {
  test('archived tables and sections count, and what is there still works', async () => {
    const place = await world.restaurant();
    const { owner, tenantId } = place;
    const [first = ''] = await place.add('T1');
    const fill = (kind: keyof typeof MOST_KEPT, columns = '', values = '') =>
      world.superuser(
        `INSERT INTO dk_tables_${kind} (tenant_id, id, name, archived_at${columns})
         SELECT $1, gen_random_uuid(), 'Old ' || n, now()${values}
           FROM generate_series(1, $2::int - 1
                  - (SELECT count(*)::int FROM dk_tables_${kind} WHERE tenant_id = $1)) n`,
        [tenantId, MOST_KEPT[kind]],
      );
    const add = (what: object) =>
      owner.call('POST', '/tables', { id: randomUUID(), sections: [], tables: [], ...what });
    const table = (name: string) => ({ id: randomUUID(), name, sectionId: null, seats: 4 });
    const full = (most: number) => ({
      status: 409,
      body: { refusal: { reason: 'archive_full', most } },
    });

    await fill('tables', ', seats', ', 4');
    const last = table('T2');
    expect((await add({ tables: [last] })).status).toBe(200);
    await owner.ok('POST', `/tables/${last.id}/archive`, { version: 1 });
    expect(await add({ tables: [table('T3')] })).toMatchObject(full(MOST_KEPT.tables));
    const change = { version: 1, name: 'T3', sectionId: null, seats: 2, shape: 'round' };
    await owner.ok('PUT', `/tables/${first}`, change);

    await fill('sections');
    const roof = { id: randomUUID(), name: 'Roof' };
    expect((await add({ sections: [roof] })).status).toBe(200);
    await owner.ok('POST', `/sections/${roof.id}/archive`, { version: 1 });
    expect(await add({ sections: [{ id: randomUUID(), name: 'Garden' }] })).toMatchObject(
      full(MOST_KEPT.sections),
    );
    // Nothing was removed to make room.
    for (const [kind, most] of Object.entries(MOST_KEPT)) {
      const kept = await world.superuser(`SELECT 1 FROM dk_tables_${kind} WHERE tenant_id = $1`, [
        tenantId,
      ]);
      expect(kept).toHaveLength(most);
    }
  });
});

describe('a party', () => {
  test('alone: seated, bill due, paid and free, all by hand', async () => {
    const place = await world.restaurant();
    const [table = ''] = await place.add('T1');
    const waiter = await place.till('waiter');
    expect(await waiter.state(table)).toBe('free');
    const sitting = await waiter.seat([table], 3);
    const { sittings } = await waiter.floor();
    expect(sittings[0]).toMatchObject({
      sittingId: sitting,
      guests: 3,
      state: 'seated',
      handlerStaffId: place.people.waiter,
      handlerName: 'The waiter',
      owedPaise: null,
    });
    const bill = (now: string) => waiter.ok('PUT', `/sittings/${sitting}/bill`, { bill: now });
    await bill('due');
    expect(await waiter.state(table)).toBe('bill_due');
    const res = await waiter.free(sitting);
    expect([res.status, res.body.refusal]).toEqual([409, { reason: 'unpaid', owedPaise: null }]);
    await bill('paid');
    expect(await waiter.state(table)).toBe('paid');
    const freed = await waiter.free(sitting);
    expect(freed.body.sitting.endedAt).not.toBeNull();
    expect(await waiter.state(table)).toBe('free');
    expect(await place.events('tables.sitting.started')).toEqual([sitting]);
    expect(await place.events('tables.sitting.ended')).toEqual([sitting]);

    // Nothing more can happen to them, and what was is still readable.
    expect(
      (await waiter.refused('PUT', `/sittings/${sitting}/bill`, { bill: 'none' })).reason,
    ).toBe('table_closed');
    const { sitting: old } = await waiter.ok('GET', `/sittings/${sitting}`);
    expect(old.tables).toEqual([{ tableId: table, name: 'T1' }]);
    expect(old.state).toBe('free');
  });

  test('of two waiters seating two parties at one table, one is told', async () => {
    const { owner, add } = await world.restaurant();
    for (let round = 0; round < 10; round++) {
      const [a = '', b = ''] = await add(`A${round}`, `B${round}`);
      const seat = (tableIds: string[]) =>
        owner.call('POST', '/sittings', { id: randomUUID(), tableIds, guests: null });
      const results = await Promise.all([seat([a, b]), seat([b, a]), seat([b])]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      for (const r of results.filter((x) => x.status === 409)) {
        expect(r.body.refusal.reason).toBe('table_occupied');
      }
      const { sittings } = await owner.floor();
      expect(sittings).toHaveLength(round + 1);
    }
  });

  test('the same request sent twice, also at once, has one effect', async () => {
    const { owner, add, events } = await world.restaurant();
    const [a = '', b = ''] = await add('T1', 'T2');
    const id = randomUUID();
    const seat = (guests: number) => owner.call('POST', '/sittings', { id, tableIds: [a], guests });
    const both = await Promise.all([seat(2), seat(2)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both[0]?.body).toEqual(both[1]?.body);
    expect(await events('tables.sitting.started')).toHaveLength(1);
    expect((await seat(3)).body.refusal).toEqual({ reason: 'id_used' });

    // The repeat of a move does not undo a later one.
    const change = randomUUID();
    const there = { from: [a], to: [b] };
    await owner.ok('POST', `/sittings/${id}/move`, there, change);
    await owner.ok('POST', `/sittings/${id}/move`, { from: [b], to: [a] });
    const again = await owner.call('POST', `/sittings/${id}/move`, there, change);
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect(await owner.state(a)).toBe('seated');
    expect(await owner.state(b)).toBe('free');

    // A refusal is not remembered: the same request can succeed later.
    const other = await owner.seat([b]);
    const later = randomUUID();
    const move = () => owner.call('POST', `/sittings/${id}/move`, there, later);
    expect((await move()).body.refusal.reason).toBe('table_occupied');
    await owner.free(other);
    expect((await move()).status).toBe(200);
  });

  test('any waiter takes any table over', async () => {
    const place = await world.restaurant();
    const [table = ''] = await place.add('T1');
    const waiter = await place.till('waiter');
    const manager = await place.till('manager');
    const sitting = await manager.seat([table]);
    const handler = async () => (await waiter.floor()).sittings[0].handlerStaffId;
    expect(await handler()).toBe(place.people.manager);
    await waiter.ok('POST', `/sittings/${sitting}/handle`);
    expect(await handler()).toBe(place.people.waiter);
    // An owner by email is nobody on the floor.
    expect((await place.owner.call('POST', `/sittings/${sitting}/handle`)).status).toBe(401);
  });

  test('a move takes along the table, an extra table can be added and given back', async () => {
    const { owner, add } = await world.restaurant();
    const [a = '', b = '', c = ''] = await add('T1', 'T2', 'T3');
    const sitting = await owner.seat([a]);
    const move = (from: string[], to: string[]) =>
      owner.call('POST', `/sittings/${sitting}/move`, { from, to });
    const names = async () =>
      (await owner.floor()).sittings[0].tables.map((x: { name: string }) => x.name);

    expect((await move([a], [a, b])).status).toBe(200);
    expect(await names()).toEqual(['T1', 'T2']);
    // Another screen still shows them at one table.
    expect((await move([a], [c])).body.refusal.reason).toBe('changed_by_someone');
    expect((await move([a, b], [b, a])).status).toBe(200);
    expect(await names()).toEqual(['T2', 'T1']);
    expect((await move([a, b], [b, a])).body.refusal.reason).toBe('same_table');
    expect((await move([a, b], [c])).status).toBe(200);
    expect(await names()).toEqual(['T3']);
    expect([await owner.state(a), await owner.state(b)]).toEqual(['free', 'free']);
  });

  test('a move to a taken table changes nothing', async () => {
    const { owner, add, events } = await world.restaurant();
    const [a = '', b = '', c = ''] = await add('T1', 'T2', 'T3');
    const sitting = await owner.seat([a]);
    await owner.seat([b]);
    const refusal = await owner.refused('POST', `/sittings/${sitting}/move`, {
      from: [a],
      to: [c, b],
    });
    expect(refusal).toEqual({ reason: 'table_occupied', tableIds: [b] });
    expect(await owner.state(c)).toBe('free');
    expect((await owner.table(a)).sittingId).toBe(sitting);
    expect(await events('tables.sitting.moved')).toEqual([]);
  });

  test('a merge keeps both tables, both bills and one party', async () => {
    const { owner, add, events, calls } = await world.restaurant();
    const [a = '', b = '', c = ''] = await add('T1', 'T2', 'T3');
    const [one, two, three] = [
      await owner.seat([a], 2),
      await owner.seat([b], 3),
      await owner.seat([c], 1),
    ];
    await owner.ok('PUT', `/sittings/${one}/bill`, { bill: 'due' });
    await owner.ok('PUT', `/sittings/${two}/bill`, { bill: 'paid' });
    const merge = (from: string, into: string) =>
      owner.call('POST', `/sittings/${from}/merge`, { into });
    const { sitting } = (await merge(one, two)).body;
    expect(sitting).toMatchObject({
      sittingId: two,
      guests: 5,
      bill: 'due',
      mergedSittingIds: [one],
      tables: [{ name: 'T2' }, { name: 'T1' }],
    });
    // What was merged before comes along, and always names the one that goes on.
    await merge(two, three);
    const read = await calls().readSitting({ by: { kind: 'sitting', sittingId: one } });
    expect(read).toMatchObject({ ok: true, value: { sitting: { sittingId: three } } });
    if (!read.ok) throw new Error('Not found');
    expect([...(read.value.sitting?.mergedSittingIds ?? [])].sort()).toEqual([one, two].sort());
    expect(await events('tables.sitting.merged')).toEqual([one, two]);
    expect(await events('tables.sitting.ended')).toEqual([]);
    // A screen that still shows the old party is told where they are.
    expect((await owner.free(one)).body.refusal).toEqual({
      reason: 'joined_another',
      sittingId: three,
    });
    expect((await merge(three, three)).body.refusal.reason).toBe('same_table');
  });

  test('two parties merging into each other at once end up as one', async () => {
    const { owner, add } = await world.restaurant();
    for (let round = 0; round < 8; round++) {
      const [a = '', b = ''] = await add(`A${round}`, `B${round}`);
      const [one, two] = [await owner.seat([a]), await owner.seat([b])];
      const results = await Promise.all([
        owner.call('POST', `/sittings/${one}/merge`, { into: two }),
        owner.call('POST', `/sittings/${two}/merge`, { into: one }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const [first, second] = [await owner.table(a), await owner.table(b)];
      expect(first.sittingId).toBe(second.sittingId);
    }
  });
});

describe("diners' phones", () => {
  test('stay with their party when it moves, and end only with it', async () => {
    const { owner, add, scan, visitsOpen, calls, diner } = await world.restaurant();
    const [a = '', b = ''] = await add('T1', 'T2');
    const first = await owner.seat([a]);
    const moved = await scan(a);
    await owner.ok('POST', `/sittings/${first}/move`, { from: [a], to: [b] });
    const second = await owner.seat([a]);
    const [next, friend] = [await scan(a), await scan(b)];

    // The phone still asks about the table it scanned, and means its own party.
    const ask = async (visitId: string, tableId: string) => {
      const answer = await calls(diner(visitId, tableId)).readSitting({
        by: { kind: 'table', tableId },
      });
      return answer.ok ? answer.value.sitting?.sittingId : answer.refusal.reason;
    };
    expect(await ask(moved, a)).toBe(first);
    expect(await ask(next, a)).toBe(second);
    expect(await ask(friend, b)).toBe(first);

    // Staff and events may name a phone. A diner is told about their own, whatever they name.
    const askFor = async (visitId: string, caller?: Parameters<typeof calls>[0]) => {
      const by = { kind: 'table' as const, tableId: a, visitId };
      const answer = await calls(caller).readSitting({ by });
      return answer.ok ? answer.value.sitting?.sittingId : answer.refusal.reason;
    };
    expect(await askFor(moved)).toBe(first);
    expect(await askFor(next)).toBe(second);
    expect(await askFor(randomUUID())).toBe(second);
    expect(await askFor(moved, diner(next, a))).toBe(second);
    expect(await askFor(moved, diner(friend, b))).toBe(second);

    // The next guests leave. The first party's phone goes on.
    expect((await owner.free(second)).status).toBe(200);
    expect((await visitsOpen()).sort()).toEqual([moved, friend].sort());
    expect((await owner.free(first)).status).toBe(200);
    expect(await visitsOpen()).toEqual([]);
  });

  test('of a party that joined another end with that one', async () => {
    const { owner, add, scan, visitsOpen } = await world.restaurant();
    const [a = '', b = '', c = ''] = await add('T1', 'T2', 'T3');
    const [one, two] = [await owner.seat([a]), await owner.seat([b])];
    const phones = [await scan(a), await scan(b)];
    await owner.ok('POST', `/sittings/${one}/merge`, { into: two });
    await owner.ok('POST', `/sittings/${two}/move`, { from: [a, b], to: [c] });
    phones.push(await scan(c));
    expect((await visitsOpen()).sort()).toEqual([...phones].sort());
    await owner.free(two);
    expect(await visitsOpen()).toEqual([]);
  });
});
