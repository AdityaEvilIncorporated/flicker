import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { menuCalls } from '@flicker/schemas';
import type { PgTable } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { PLAIN_LOOK } from '../client/look';
import { testJpeg } from './jpeg';
import { line, menuWorld, NOON, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();
afterEach(() => {
  world.clock.now = NOON;
});

const refusal = (reason: string, details: object = {}) => ({
  status: 409,
  body: { refusal: { reason, ...details } },
});
const events = async (tenantId: string, changeId?: string) =>
  (
    await world.superuser<{ type: string; record_id: string }>(
      `SELECT type, record_id FROM events
        WHERE tenant_id = $1 AND ($2::uuid IS NULL OR change_id = $2) ORDER BY sent_at, type`,
      [tenantId, changeId ?? null],
    )
  ).map((e) => [e.type, e.record_id]);

describe('the dock', () => {
  test('its tables match and nothing sold can be deleted', async () => {
    const tables = Object.values(schema) as PgTable[];
    expect(
      await withClient(world.cluster.url('postgres', 'data'), (c) => schemaDrift(c, tables)),
    ).toEqual([]);
    const { rows } = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      c.query<{ name: string }>(
        `SELECT relname AS name FROM pg_class
          WHERE relname LIKE 'dk_menu_%' AND relkind = 'r'
            AND has_table_privilege('flicker_app', oid, 'DELETE') ORDER BY 1`,
      ),
    );
    // Links and unused photos only.
    expect(rows.map((r) => r.name)).toEqual([
      'dk_menu_combo_parts',
      'dk_menu_photos',
      'dk_menu_timed_items',
    ]);
  });

  test('works alone, beside others, unapproved, stopped and switched off', async () => {
    const { get, dock } = world;
    const place = await world.restaurant();
    const { databases, staff } = get();
    const setDockControl = async (id: string, stopped: boolean) => {
      await withClient(world.cluster.url('postgres', 'control'), (c) =>
        c.query(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [id, stopped],
        ),
      );
    };
    const problems = await runDockMatrix({
      dock,
      controlDb: databases.control,
      dataDb: databases.data,
      tenantId: place.tenantId,
      hasOpenItems: false,
      // The owner by email, as this browser has no device.
      resolveSession: async (c) => {
        c.req.raw.headers.set('x-email-session', place.ownerKey);
        return staff.resolveTenantSession(c);
      },
      setDockControl,
      setTenantDock: async (tenantId, dockId, flags) => {
        await withClient(world.cluster.url('postgres', 'control'), (c) =>
          c.query(
            `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
             ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
            [tenantId, dockId, flags.approved, flags.enabled],
          ),
        );
      },
      probeWrite: (app, origin, id) =>
        app.request('/api/docks/menu/categories', {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json', 'x-record-id': id },
          body: JSON.stringify({ id, record: { name: `Category ${id}` } }),
        }),
      probeRead: (app) => app.request('/api/docks/menu'),
      readContains: async (res, id) => (await res.text()).includes(id),
    });
    expect(problems).toEqual([]);
  });

  test('two restaurants never meet: not by reading, editing, pricing or pointing at each other', async () => {
    const [a, b] = [await world.restaurant(), await world.restaurant()];
    const theirs = await b.addItem({ name: 'Their Dish' });
    const photo = await b.menu.call(
      'POST',
      '/photos',
      new Blob([testJpeg], { type: 'image/jpeg' }),
    );
    const photoId = photo.body.id as string;

    expect(JSON.stringify(await a.menu.menu())).not.toContain('Their Dish');
    expect(JSON.stringify(await b.menu.menu())).toContain('Their Dish');
    const record = a.input({ name: 'Taken over' });
    for (const [method, path, body] of [
      ['PUT', `/items/${theirs}`, { version: 1, record }],
      ['POST', `/items/${theirs}/archive`, { version: 1 }],
      ['PUT', `/categories/${b.categoryId}`, { version: 1, record: { name: 'Mine' } }],
      ['PUT', `/taxes/${b.taxId}`, { version: 1, record: { name: 'x', taxClass: 'gst_0' } }],
      ['GET', `/photos/${photoId}`, undefined],
    ] as const) {
      expect((await a.menu.call(method, path, body)).status, path).toBe(404);
    }
    expect((await a.menu.mark(theirs, true)).status).toBe(404);
    expect((await a.menu.price([line(theirs)])).refusal.problems).toMatchObject([
      { problem: 'not_on_menu' },
    ]);
    const add = (changes: object) =>
      a.menu.call('POST', '/items', { id: randomUUID(), record: a.input(changes) });
    expect(await add({ categoryId: b.categoryId })).toMatchObject(refusal('no_category'));
    expect(await add({ taxId: b.taxId })).toMatchObject(refusal('no_tax'));
    expect(await add({ photoId })).toMatchObject(refusal('no_photo'));
    expect(await add({ parts: [{ itemId: theirs, count: 1 }] })).toMatchObject(refusal('bad_part'));

    // The same ids in both restaurants are two records.
    const id = randomUUID();
    await a.menu.add('/items', a.input({ name: 'Mine' }), id);
    await b.menu.add('/items', b.input({ name: 'Theirs' }), id);
    expect((await a.menu.item(id)).name).toBe('Mine');
    expect((await b.menu.item(theirs)).name).toBe('Their Dish');
  });

  test('only menu.manage changes the menu, and stock.mark is enough to mark sold out', async () => {
    const place = await world.restaurant();
    const itemId = await place.addItem();
    const waiter = place.as(await place.till('waiter'));
    const record = place.input();
    const id = randomUUID();
    const version = 1;
    const changes: [string, string, unknown][] = [
      ['POST', '/categories', { id, record: { name: 'New' } }],
      ['PUT', `/categories/${place.categoryId}`, { version, record: { name: 'New' } }],
      ['POST', `/categories/${place.categoryId}/archive`, { version }],
      ['PUT', '/category-order', { categoryIds: [place.categoryId] }],
      ['POST', '/taxes', { id, record: { name: 'New', taxClass: 'gst_0' } }],
      ['PUT', `/taxes/${place.taxId}`, { version, record: { name: 'New', taxClass: 'gst_0' } }],
      ['POST', `/taxes/${place.taxId}/archive`, { version }],
      ['POST', '/items', { id, record }],
      ['PUT', `/items/${itemId}`, { version, record }],
      ['POST', `/items/${itemId}/archive`, { version }],
      ['POST', `/items/${itemId}/restore`, { version }],
      ['POST', '/photos', new Blob([testJpeg], { type: 'image/jpeg' })],
      ['POST', '/timed-menus', { id }],
      ['PUT', `/timed-menus/${id}`, { version }],
      ['POST', `/timed-menus/${id}/archive`, { version }],
      ['POST', '/import/preview', {}],
      ['POST', '/import/read', new Blob(['Item,Price'], { type: 'text/csv' })],
      ['POST', '/import', { id }],
      ['POST', '/public-code', {}],
      ['PUT', '/look', { ...PLAIN_LOOK, version }],
      ['POST', '/public-code/replace', { codeId: id }],
      ['GET', '/archive', undefined],
    ];
    // Every route that changes something is in this list, so a new one cannot be forgotten.
    const routes = world
      .get()
      .app.routes.filter((r) => r.path.startsWith('/api/docks/menu/') && r.method !== 'ALL')
      .filter((r) => r.method !== 'GET')
      .map((r) => `${r.method} ${r.path.replace('/api/docks/menu', '')}`);
    const covered = changes.map(
      ([method, path]) => `${method} ${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, ':id')}`,
    );
    expect([...new Set(routes)].filter((r) => !covered.includes(r)).sort()).toEqual([
      'POST /price',
      'POST /sold-out',
    ]);

    const before = await waiter.menu();
    for (const [method, path, body] of changes) {
      expect((await waiter.call(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
    expect(await waiter.menu()).toEqual(before);
    expect((await waiter.mark(itemId, true)).body).toEqual({ targetId: itemId, soldOut: true });
    const marked = await waiter.item(itemId);
    expect(marked).toMatchObject({ soldOut: true, soldOutBy: place.people.waiter });

    const manager = place.as(await place.till('manager'));
    await manager.ok('PUT', `/items/${itemId}`, { version, record });
  });

  test('the person’s own file is read into rows, and a file that is not one says why', async () => {
    const place = await world.restaurant();
    const csv = (text: string) =>
      place.menu.call('POST', '/import/read', new Blob([text], { type: 'text/csv' }));
    const read = await csv('Item,Price\nPlain Dosa,60\n');
    expect(read.body.rows).toMatchObject([
      { line: 1, cells: ['Item', 'Price'] },
      { line: 2, cells: ['Plain Dosa', '60'] },
    ]);
    const refused = await csv('Item,Price\nPlain Dosa,=1+1\n');
    expect(refused.status).toBe(409);
    expect(refused.body.refusal).toMatchObject({ reason: 'bad_file' });
  });

  test('everything is in the owner’s download, photos as files', async () => {
    const place = await world.restaurant();
    const photo = await place.menu.call(
      'POST',
      '/photos',
      new Blob([testJpeg], { type: 'image/jpeg' }),
    );
    await place.addItem({ name: 'Downloaded Dish', photoId: photo.body.id });
    const res = await place.owner.send('POST', '/api/export');
    const zip = Buffer.from(await res.arrayBuffer());
    // File names stand in a zip as they are. What is in the files is tested in the base.
    for (const name of ['dk_menu_items.csv', 'dk_menu_taxes.csv', `photos/${photo.body.id}.jpeg`]) {
      expect(zip.includes(name), name).toBe(true);
    }
  });
});

describe('changes', () => {
  test('a repeat has one effect, and its id cannot be used for something else', async () => {
    const { menu, input, categoryId, tenantId } = await world.restaurant();
    const id = randomUUID();
    const record = input({ name: 'Once' });
    const first = await menu.call('POST', '/items', { id, record });
    const again = await menu.call('POST', '/items', { id, record });
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(again.headers.get('x-idempotent-replay')).toBe('true');
    expect(await menu.call('POST', '/items', { id, record: input() })).toMatchObject(
      refusal('id_used'),
    );

    const changeId = randomUUID();
    const edit = { version: 1, record: input({ name: 'Edited' }) };
    // Two at the same moment, as after a lost answer.
    const both = await Promise.all([
      menu.call('PUT', `/items/${id}`, edit, changeId),
      menu.call('PUT', `/items/${id}`, edit, changeId),
    ]);
    expect(both.map((r) => [r.status, r.body.version])).toEqual([
      [200, 2],
      [200, 2],
    ]);
    expect((await menu.item(id)).version).toBe(2);
    expect(await events(tenantId, changeId)).toEqual([['menu.item.changed', id]]);
    // The same body and id for another item.
    const other = await menu.add('/items', input());
    expect(await menu.call('PUT', `/items/${other}`, edit, changeId)).toMatchObject(
      refusal('id_used'),
    );
    expect((await menu.menu()).categories[0]?.id).toBe(categoryId);
  });

  test('an edit made from an older version is refused, not merged', async () => {
    const { menu, input } = await world.restaurant();
    const id = await menu.add('/items', input({ name: 'Dal' }));
    const cheaper = { version: 1, record: input({ name: 'Dal', prices: rupees(8_000) }) };
    const dearer = { version: 1, record: input({ name: 'Dal', prices: rupees(12_000) }) };
    const both = await Promise.all([
      menu.call('PUT', `/items/${id}`, cheaper),
      menu.call('PUT', `/items/${id}`, dearer),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)).toMatchObject(
      refusal('changed_by_someone', { version: 2 }),
    );
  });

  test('a refused change leaves nothing behind', async () => {
    const { menu, input, tenantId } = await world.restaurant();
    const variantId = randomUUID();
    const sized = { prices: null, variants: [{ id: variantId, name: 'Half', ...rupees(5_000) }] };
    await menu.add('/items', input(sized));
    const [before, sent] = [await menu.menu(), await events(tenantId)];
    // The variant's id belongs to the first item. This is noticed after the item itself is saved.
    const id = randomUUID();
    expect(await menu.call('POST', '/items', { id, record: input(sized) })).toMatchObject(
      refusal('id_used'),
    );
    expect(await menu.menu()).toEqual(before);
    expect(await events(tenantId)).toEqual(sent);
    // A refusal is not remembered, so the same id works once the mistake is fixed.
    await menu.ok('POST', '/items', { id, record: input() });
  });

  test('categories and taxes keep their names apart and go only when nothing uses them', async () => {
    const { menu, categoryId, taxId, addItem } = await world.restaurant();
    const itemId = await addItem();
    const twin = await menu.call('POST', '/categories', {
      id: randomUUID(),
      record: { name: ' mains ' },
    });
    expect(twin).toMatchObject(refusal('name_taken'));
    expect(
      await menu.call('POST', `/categories/${categoryId}/archive`, { version: 1 }),
    ).toMatchObject(refusal('category_not_empty', { items: 1 }));
    expect(await menu.call('POST', `/taxes/${taxId}/archive`, { version: 1 })).toMatchObject(
      refusal('tax_in_use', { items: 1 }),
    );
    await menu.ok('POST', `/items/${itemId}/archive`, { version: 1 });
    await menu.ok('POST', `/taxes/${taxId}/archive`, { version: 1 });
    await menu.ok('POST', `/categories/${categoryId}/archive`, { version: 1 });
    expect(await menu.menu()).toMatchObject({ categories: [], taxes: [], items: [] });

    // Its own category and tax are gone, so the item comes back into others.
    expect(await menu.call('POST', `/items/${itemId}/restore`, { version: 2 })).toMatchObject(
      refusal('no_category'),
    );
    const other = {
      categoryId: await menu.add('/categories', { name: 'Snacks' }),
      taxId: await menu.add('/taxes', { name: 'GST 18%', taxClass: 'gst_18' }),
    };
    await menu.ok('POST', `/items/${itemId}/restore`, { version: 2, ...other });
    expect(await menu.item(itemId)).toMatchObject({ ...other, version: 3 });
  });

  test('categories are shown in the order they are dragged to', async () => {
    const { menu, categoryId } = await world.restaurant();
    const drinks = await menu.add('/categories', { name: 'Drinks' });
    const sweets = await menu.add('/categories', { name: 'Sweets' });
    const order = async () => (await menu.menu()).categories.map((c) => c.id);
    expect(await order()).toEqual([categoryId, drinks, sweets]);
    await menu.ok('PUT', '/category-order', { categoryIds: [sweets, categoryId, drinks] });
    expect(await order()).toEqual([sweets, categoryId, drinks]);
    expect(
      await menu.call('PUT', '/category-order', { categoryIds: [sweets, drinks] }),
    ).toMatchObject(refusal('changed_by_someone'));
  });

  test('nothing is deleted: archived items are listed, page by page, and come back', async () => {
    const { menu, addItem, input, tenantId } = await world.restaurant();
    const ids = [];
    for (let n = 0; n < 5; n++) {
      const id = await addItem({ name: `Dish ${n}` });
      await menu.ok('POST', `/items/${id}/archive`, { version: 1 });
      ids.push(id);
    }
    const seen: string[] = [];
    let after = '';
    do {
      const page = await menu.ok('GET', `/archive?limit=2${after && `&after=${after}`}`);
      expect(page.total).toBe(5);
      seen.push(...page.items.map((i: { id: string }) => i.id));
      after = page.next ?? '';
    } while (after !== '');
    expect(seen).toEqual([...ids].reverse());

    const id = ids[0] ?? '';
    expect((await menu.price([line(id)])).refusal.problems).toMatchObject([
      { problem: 'not_on_menu' },
    ]);
    expect((await menu.call('PUT', `/items/${id}`, { version: 2, record: input() })).status).toBe(
      404,
    );
    await addItem({ name: 'dish 0' });
    expect(await menu.call('POST', `/items/${id}/restore`, { version: 2 })).toMatchObject(
      refusal('name_taken'),
    );
    const one = ids[1] ?? '';
    await menu.ok('POST', `/items/${one}/restore`, { version: 2 });
    expect((await menu.price([line(one)])).ok).toBe(true);
    const kept = await world.superuser(`SELECT 1 FROM dk_menu_items WHERE tenant_id = $1`, [
      tenantId,
    ]);
    expect(kept).toHaveLength(6);
  });

  test('a new price is in the activity log with the old one', async () => {
    const { menu, input, tenantId } = await world.restaurant();
    const id = await menu.add('/items', input({ name: 'Tea', prices: rupees(1_500) }));
    await menu.ok('PUT', `/items/${id}`, {
      version: 1,
      record: input({ name: 'Tea', prices: rupees(2_000) }),
    });
    // A new name alone is not about money.
    await menu.ok('PUT', `/items/${id}`, {
      version: 2,
      record: input({ name: 'Masala Tea', prices: rupees(2_000) }),
    });
    const log = await world.superuser<{ action: string; details: Record<string, unknown> }>(
      `SELECT action, amount_paise::int AS paise, details FROM activity_log
        WHERE tenant_id = $1 AND record_id = $2 ORDER BY at`,
      [tenantId, id],
    );
    expect(log).toMatchObject([
      { action: 'menu.item_added', paise: 1_500 },
      { action: 'menu.price_changed', paise: 2_000 },
    ]);
    expect(log[1]?.details['was']).toContain(`dine_in:${id}:1500`);
    expect(log[1]?.details['now']).toContain(`dine_in:${id}:2000`);
    expect(JSON.stringify(log)).not.toContain('Tea');
  });
});

describe('prices', () => {
  const bread = {
    id: randomUUID(),
    name: 'Bread',
    min: 1,
    max: 2,
    choices: [
      { id: randomUUID(), name: 'Roti', pricePaise: 0 },
      { id: randomUUID(), name: 'Naan', pricePaise: 2_000 },
    ],
  };
  const roti = bread.choices[0]?.id ?? '';
  const naan = bread.choices[1]?.id ?? '';
  const pick = (...choices: [string, number][]) => ({
    choices: choices.map(([choiceId, count]) => ({ choiceId, count })),
  });

  test('variants, choices and three ways of selling, as the contract says', async () => {
    const { menu, addItem, categoryId } = await world.restaurant();
    const half = randomUUID();
    const full = randomUUID();
    const id = await addItem({
      name: 'Dal',
      prices: null,
      variants: [
        { id: half, name: 'Half', pricePaise: 12_000, parcelPaise: 13_000, deliveryPaise: 15_000 },
        { id: full, name: 'Full', ...rupees(20_000) },
      ],
      groups: [bread],
    });
    const order = [
      line(id, { variantId: half, amount: { unit: 'piece', count: 3 }, ...pick([naan, 2]) }),
      line(id, { variantId: full, ...pick([roti, 1]), note: 'Less salt' }),
    ];
    const answer = menuCalls.priceItems.answer.parse(await menu.price(order));
    expect(answer).toMatchObject({
      ok: true,
      value: {
        totalPaise: 3 * 16_000 + 20_000,
        lines: [
          {
            name: 'Dal',
            categoryId,
            variantName: 'Half',
            unitPaise: 16_000,
            linePaise: 48_000,
            taxClass: 'gst_5',
            choices: [{ name: 'Naan', count: 2, unitPaise: 2_000 }],
          },
          { variantName: 'Full', linePaise: 20_000, note: 'Less salt' },
        ],
      },
    });
    const total = async (channel: string) =>
      (await menu.price(order, { channel })).value.totalPaise;
    expect(await total('parcel')).toBe(3 * 17_000 + 20_000);
    expect(await total('delivery')).toBe(3 * 19_000 + 20_000);

    const shown = menuCalls.readMenu.answer.parse(await menu.ok('GET', '/now?channel=parcel'));
    expect(shown).toMatchObject({
      value: {
        categories: [
          {
            items: [{ unitPaise: null, variants: [{ unitPaise: 13_000 }, { unitPaise: 20_000 }] }],
          },
        ],
      },
    });
  });

  test('impossible choices are refused, each line with its own reason', async () => {
    const { menu, addItem } = await world.restaurant();
    const size = randomUUID();
    const plain = await addItem();
    const dal = await addItem({ groups: [bread] });
    const sized = await addItem({
      prices: null,
      variants: [{ id: size, name: 'One', ...rupees(100) }],
    });
    const sweet = await addItem({ soldBy: 'weight', prices: rupees(90_000) });
    const dineIn = await addItem({ channels: ['dine_in'] });
    const grams = { amount: { unit: 'gram', grams: 250 } } as const;
    const bad = [
      line(dal),
      line(dal, pick([roti, 3])),
      line(dal, pick([roti, 1], [naan, 2])),
      line(dal, pick([roti, 1], [randomUUID(), 1])),
      line(plain, pick([roti, 1])),
      line(plain, { variantId: size }),
      line(sized),
      line(plain, grams),
      line(sweet),
    ];
    const good = [line(dal, pick([roti, 1], [naan, 1])), line(sweet, grams), line(dineIn)];
    const refused = await menu.price([...bad, ...good]);
    expect(refused).toEqual({
      ok: false,
      refusal: {
        reason: 'items_refused',
        problems: bad.map(({ lineId }) => ({ lineId, problem: 'bad_choice' })),
      },
    });
    expect((await menu.price(good)).ok).toBe(true);
    // Not sold this way.
    expect(
      (await menu.price([line(dineIn)], { channel: 'delivery' })).refusal.problems,
    ).toMatchObject([{ problem: 'not_on_menu' }]);
    expect(JSON.stringify(await menu.ok('GET', '/now?channel=delivery'))).not.toContain(dineIn);
  });

  test('a request cannot bring its own price', async () => {
    const { menu, addItem } = await world.restaurant();
    const id = await addItem();
    const res = await menu.call('POST', '/price', {
      channel: 'dine_in',
      agreed: [],
      items: [{ ...line(id), unitPaise: 1 }],
    });
    expect(res.status).toBe(400);
  });

  test('weight times price is rounded once, to the nearest paisa', async () => {
    const { menu, addItem } = await world.restaurant();
    const id = await addItem({ soldBy: 'weight', prices: rupees(33_350) });
    const paise = async (grams: number) =>
      (await menu.price([line(id, { amount: { unit: 'gram', grams } })])).value.lines[0].linePaise;
    // 333.5, 100.05 and 166.75 paise.
    expect([await paise(10), await paise(3), await paise(5)]).toEqual([334, 100, 167]);
    expect(await paise(1_000)).toBe(33_350);
  });

  test('a new tax rate counts from then on, and an agreed line says that it changed', async () => {
    const { menu, addItem, taxId, tenantId } = await world.restaurant();
    const id = await addItem();
    const chosen = line(id);
    const before = (await menu.price([chosen])).value.lines[0];
    const changeId = randomUUID();
    const edit = { version: 1, record: { name: 'GST', taxClass: 'gst_18_incl' } };
    await menu.call('PUT', `/taxes/${taxId}`, edit, changeId);
    expect(await events(tenantId, changeId)).toEqual([['menu.item.changed', id]]);

    const { lineId } = chosen;
    const agreed = [{ lineId, linePaise: before.linePaise, taxClass: before.taxClass }];
    expect(before.taxClass).toBe('gst_5');
    expect((await menu.price([chosen], { agreed })).refusal.problems).toEqual([
      {
        lineId,
        problem: 'price_changed',
        wasPaise: 10_000,
        nowPaise: 10_000,
        wasTaxClass: 'gst_5',
        nowTaxClass: 'gst_18_incl',
      },
    ]);
    const now = (await menu.price([chosen])).value.lines[0];
    expect(now.taxClass).toBe('gst_18_incl');
    expect(
      (await menu.price([chosen], { agreed: [{ ...agreed[0], taxClass: now.taxClass }] })).ok,
    ).toBe(true);
    for (const taxClass of ['gst_51', 'gst_05', 'vat_0', '18', 'gst_5.5']) {
      const res = await menu.call('PUT', `/taxes/${taxId}`, {
        version: 2,
        record: { name: 'GST', taxClass },
      });
      expect(res.status, taxClass).toBe(400);
    }
  });

  test('odd records are refused', async () => {
    const { menu, input } = await world.restaurant();
    const status = async (changes: object) =>
      (await menu.call('POST', '/items', { id: randomUUID(), record: { ...input(), ...changes } }))
        .status;
    expect(await status({})).toBe(200);
    expect(await status({ prices: null })).toBe(400);
    expect(await status({ prices: rupees(10.5) })).toBe(400);
    expect(await status({ prices: rupees(-1) })).toBe(400);
    expect(await status({ prices: rupees(10_000_001) })).toBe(400);
    expect(await status({ name: '  ' })).toBe(400);
    expect(await status({ channels: [] })).toBe(400);
    expect(await status({ tenantId: randomUUID() })).toBe(400);
    // Extras that cost something cannot be weighed.
    expect(await status({ soldBy: 'weight', groups: [bread] })).toBe(400);
  });
});

describe('sold out', () => {
  test('the later tap wins whichever arrives first, and both are kept', async () => {
    const { menu, addItem, tenantId } = await world.restaurant();
    const id = await addItem();
    const at = (minutes: number) => new Date(NOON.getTime() + minutes * 60_000);
    world.clock.now = at(60);
    expect((await menu.mark(id, false, at(10))).body.soldOut).toBe(false);
    // Tapped earlier on a device that was offline.
    expect((await menu.mark(id, true, at(5))).body.soldOut).toBe(false);
    expect((await menu.item(id)).soldOut).toBe(false);
    expect((await menu.mark(id, true, at(11))).body.soldOut).toBe(true);
    const marks = await world.superuser(
      `SELECT sold_out, applied FROM dk_menu_sold_out_marks WHERE tenant_id = $1 ORDER BY created_at`,
      [tenantId],
    );
    expect(marks).toEqual([
      { sold_out: false, applied: true },
      { sold_out: true, applied: false },
      { sold_out: true, applied: true },
    ]);
  });

  test('a device whose clock is fast does not block later marks', async () => {
    const { menu, addItem } = await world.restaurant();
    const id = await addItem();
    await menu.mark(id, true, new Date(NOON.getTime() + 86_400_000));
    world.clock.now = new Date(NOON.getTime() + 1_000);
    expect((await menu.mark(id, false)).body.soldOut).toBe(false);
  });

  test('a repeated mark does nothing, also after someone marked it back', async () => {
    const { menu, addItem } = await world.restaurant();
    const id = await addItem();
    const changeId = randomUUID();
    await menu.mark(id, true, NOON, changeId);
    await menu.mark(id, false, NOON);
    const again = await menu.mark(id, true, NOON, changeId);
    expect([again.status, again.body.soldOut]).toEqual([200, true]);
    expect((await menu.item(id)).soldOut).toBe(false);
  });

  test('an edit keeps the mark, and a mark does not disturb an edit', async () => {
    const { menu, input } = await world.restaurant();
    const id = await menu.add('/items', input({ name: 'Kheer' }));
    await menu.mark(id, true);
    await menu.ok('PUT', `/items/${id}`, { version: 1, record: input({ name: 'Rice Kheer' }) });
    expect(await menu.item(id)).toMatchObject({ name: 'Rice Kheer', soldOut: true, version: 2 });
  });

  test('a variant or choice that is out stops only what uses it', async () => {
    const { menu, addItem } = await world.restaurant();
    const [small, large, cheese, group] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const id = await addItem({
      prices: null,
      variants: [
        { id: small, name: 'Small', ...rupees(3_000) },
        { id: large, name: 'Large', ...rupees(5_000) },
      ],
      groups: [
        {
          id: group,
          name: 'Extras',
          min: 0,
          max: 1,
          choices: [{ id: cheese, name: 'Cheese', pricePaise: 1_000 }],
        },
      ],
    });
    await menu.mark(small, true);
    await menu.mark(cheese, true);
    const both = line(id, { variantId: small, choices: [{ choiceId: cheese, count: 1 }] });
    // Everything wrong with it, not only the first thing.
    expect((await menu.price([both])).refusal.problems).toEqual([
      { lineId: both.lineId, problem: 'sold_out', soldOutId: small },
      { lineId: both.lineId, problem: 'sold_out', soldOutId: cheese },
    ]);
    expect((await menu.price([line(id, { variantId: large })])).ok).toBe(true);
    const shown = async () => (await menu.ok('GET', '/now')).value.categories[0].items[0].soldOut;
    expect(await shown()).toBe(false);
    await menu.mark(large, true);
    expect(await shown()).toBe(true);
  });

  test('an item is out while a choice it requires has nothing left', async () => {
    const { menu, addItem, tenantId } = await world.restaurant();
    const [naan, roti, ghee] = [randomUUID(), randomUUID(), randomUUID()];
    const choice = (id: string, name: string) => ({ id, name, pricePaise: 0 });
    const thali = await addItem({
      name: 'Thali',
      groups: [
        {
          id: randomUUID(),
          name: 'Bread',
          min: 1,
          max: 1,
          choices: [choice(naan, 'Naan'), choice(roti, 'Roti')],
        },
        { id: randomUUID(), name: 'Extras', min: 0, max: 1, choices: [choice(ghee, 'Ghee')] },
      ],
    });
    const combo = await addItem({ name: 'Feast', parts: [{ itemId: thali, count: 1 }] });
    const out = async () => {
      const { items } = (await menu.ok('GET', '/now')).value.categories[0];
      return items.map((i: { soldOut: boolean }) => i.soldOut);
    };
    // A choice nobody has to make does not count, and one bread is enough.
    await menu.mark(ghee, true);
    await menu.mark(naan, true);
    expect(await out()).toEqual([false, false]);

    const last = randomUUID();
    await menu.mark(roti, true, undefined, last);
    expect(await out()).toEqual([true, true]);
    expect((await events(tenantId, last)).sort()).toEqual(
      [
        ['menu.item.sold_out', thali],
        ['menu.item.sold_out', combo],
      ].sort(),
    );
    const asked = line(thali, { choices: [{ choiceId: roti, count: 1 }] });
    expect((await menu.price([asked])).refusal.problems).toEqual([
      { lineId: asked.lineId, problem: 'sold_out', soldOutId: thali },
      { lineId: asked.lineId, problem: 'sold_out', soldOutId: roti },
    ]);

    await menu.mark(naan, false);
    expect(await out()).toEqual([false, false]);
    const other = line(thali, { choices: [{ choiceId: naan, count: 1 }] });
    expect((await menu.price([other])).ok).toBe(true);
  });

  test('a combo is out while a part is, and other docks hear of both', async () => {
    const { menu, addItem, categoryId, tenantId } = await world.restaurant();
    const idli = await addItem({ name: 'Idli' });
    const vada = await addItem({ name: 'Vada' });
    const combo = await addItem({
      name: 'Tiffin',
      prices: rupees(15_000),
      parts: [
        { itemId: idli, count: 2 },
        { itemId: vada, count: 1 },
      ],
    });
    const chosen = line(combo);
    expect((await menu.price([chosen])).value.lines[0]).toMatchObject({
      unitPaise: 15_000,
      parts: [
        { itemId: idli, categoryId, name: 'Idli', count: 2 },
        { itemId: vada, categoryId, name: 'Vada', count: 1 },
      ],
    });
    const mark = async (id: string, soldOut: boolean) => {
      const changeId = randomUUID();
      await menu.mark(id, soldOut, NOON, changeId);
      return (await events(tenantId, changeId)).sort();
    };
    const [out, back] = ['menu.item.sold_out', 'menu.item.back'];
    expect(await mark(idli, true)).toEqual(
      [
        [out, idli],
        [out, combo],
      ].sort(),
    );
    expect((await menu.price([chosen])).refusal.problems).toEqual([
      { lineId: chosen.lineId, problem: 'sold_out', soldOutId: idli },
    ]);
    expect(await mark(vada, true)).toEqual([[out, vada]]);
    expect(await mark(idli, false)).toEqual([[back, idli]]);
    expect(await mark(vada, false)).toEqual(
      [
        [back, vada],
        [back, combo],
      ].sort(),
    );
    // Already in: nothing happened, so nobody is told.
    expect(await mark(vada, false)).toEqual([]);
  });

  test('two parts that come back at the same moment bring the combo back', async () => {
    const { menu, addItem, tenantId } = await world.restaurant();
    const parts = [await addItem(), await addItem()];
    const combo = await addItem({ parts: parts.map((itemId) => ({ itemId, count: 1 })) });
    for (const id of parts) await menu.mark(id, true);
    await Promise.all(parts.map((id) => menu.mark(id, false)));
    const about = (await events(tenantId)).filter(([, id]) => id === combo).map(([type]) => type);
    expect(about).toEqual(['menu.item.changed', 'menu.item.sold_out', 'menu.item.back']);
  });
});

describe('combos and hours', () => {
  test('what a combo contains cannot go or change underneath it', async () => {
    const { menu, addItem, input } = await world.restaurant();
    const part = await addItem({ name: 'Part' });
    const parts = [{ itemId: part, count: 1 }];
    const combo = await addItem({ parts });
    const inUse = refusal('used_in_combo', { itemId: part, comboIds: [combo] });
    expect(await menu.call('POST', `/items/${part}/archive`, { version: 1 })).toMatchObject(inUse);
    for (const changes of [
      { soldBy: 'weight' as const },
      { parts: [{ itemId: await addItem(), count: 1 }] },
    ]) {
      const record = input({ name: 'Part', ...changes });
      expect(await menu.call('PUT', `/items/${part}`, { version: 1, record })).toMatchObject(inUse);
    }
    const add = (record: object) => menu.call('POST', '/items', { id: randomUUID(), record });
    const bad = refusal('bad_part');
    expect(await add(input({ parts: [{ itemId: combo, count: 1 }] }))).toMatchObject(bad);
    const byWeight = await addItem({ soldBy: 'weight' });
    expect(await add(input({ parts: [{ itemId: byWeight, count: 1 }] }))).toMatchObject(bad);

    await menu.ok('POST', `/items/${combo}/archive`, { version: 1 });
    await menu.ok('POST', `/items/${part}/archive`, { version: 1 });
    expect(await menu.call('POST', `/items/${combo}/restore`, { version: 2 })).toMatchObject(bad);
  });

  test('an item in a timed menu is on only at its hours, past midnight too', async () => {
    const { menu, addItem, tenantId } = await world.restaurant();
    const always = await addItem({ name: 'Water' });
    const kebab = await addItem({ name: 'Kebab' });
    const id = randomUUID();
    // Mondays, 7 in the evening to 2 at night.
    const record = { name: 'Late', fromMinute: 1140, toMinute: 120, days: [1], itemIds: [kebab] };
    await menu.ok('POST', '/timed-menus', { id, record });
    expect(await events(tenantId, id)).toEqual([['menu.item.changed', kebab]]);
    const names = async () =>
      (await menu.ok('GET', '/now')).value.categories.flatMap((c: { items: { name: string }[] }) =>
        c.items.map((i) => i.name),
      );
    const chosen = line(kebab);
    expect(await names()).toEqual(['Water']);
    expect((await menu.price([chosen, line(always)])).refusal.problems).toEqual([
      { lineId: chosen.lineId, problem: 'not_on_now' },
    ]);
    // Staff still see it when they edit the menu.
    expect((await menu.menu()).items).toHaveLength(2);

    world.clock.now = new Date('2026-12-29T01:30:00+05:30');
    expect(await names()).toEqual(['Water', 'Kebab']);
    expect((await menu.price([chosen])).ok).toBe(true);
    world.clock.now = new Date('2026-12-29T02:00:00+05:30');
    expect(await names()).toEqual(['Water']);

    // Once its last timed menu is gone, it is on all day.
    await menu.ok('POST', `/timed-menus/${id}/archive`, { version: 1 });
    expect(await names()).toEqual(['Water', 'Kebab']);
  });

  test('an archived item keeps its hours while its timed menu is edited', async () => {
    const { menu, addItem } = await world.restaurant();
    const [kebab, roll] = [await addItem({ name: 'Kebab' }), await addItem({ name: 'Roll' })];
    const days = [0, 1, 2, 3, 4, 5, 6];
    const evening = (itemIds: string[]) => ({
      name: 'Evening',
      fromMinute: 1140,
      toMinute: 1380,
      days,
      itemIds,
    });
    const id = await menu.add('/timed-menus', evening([kebab, roll]));
    await menu.ok('POST', `/items/${kebab}/archive`, { version: 1 });
    await menu.ok('PUT', `/timed-menus/${id}`, { version: 1, record: evening([]) });
    await menu.ok('POST', `/items/${kebab}/restore`, { version: 2 });
    expect((await menu.price([line(kebab)])).ok).toBe(false);
    // One that the person took out is on all day.
    expect((await menu.price([line(roll)])).ok).toBe(true);
    expect((await menu.menu()).timedMenus[0]?.itemIds).toEqual([kebab]);
  });

  test('with two timed menus, one of them is enough', async () => {
    const { menu, addItem } = await world.restaurant();
    const id = await addItem();
    const days = [0, 1, 2, 3, 4, 5, 6];
    const slot = (name: string, fromMinute: number, toMinute: number) => ({
      name,
      fromMinute,
      toMinute,
      days,
      itemIds: [id],
    });
    await menu.add('/timed-menus', slot('Morning', 420, 600));
    const second = await menu.add('/timed-menus', slot('Noon', 700, 800));
    expect((await menu.price([line(id)])).ok).toBe(true);
    await menu.ok('PUT', `/timed-menus/${second}`, {
      version: 1,
      record: slot('Noon', 721, 800),
    });
    expect((await menu.price([line(id)])).ok).toBe(false);
  });
});

describe('photos', () => {
  const send = (bytes: Uint8Array, type = 'image/jpeg') =>
    new Blob([new Uint8Array(bytes)], { type });

  test('a photo is checked by what it is, and shown as an image only', async () => {
    const { menu, addItem, as, till } = await world.restaurant();
    const { status, body } = await menu.call('POST', '/photos', send(testJpeg));
    expect(status).toBe(200);
    await addItem({ photoId: body.id });
    const shown = (await menu.ok('GET', '/now')).value.categories[0].items[0].photoUrl;
    expect(shown).toBe(`/api/docks/menu/photos/${body.id}`);
    const photo = await as(await till('waiter')).call('GET', `/photos/${body.id}`);
    expect(photo.status).toBe(200);
    expect(photo.headers.get('content-type')).toBe('image/jpeg');
    expect(photo.headers.get('x-content-type-options')).toBe('nosniff');

    expect((await menu.call('POST', '/photos', send(Buffer.from('<script>')))).status).toBe(400);
    expect((await menu.call('POST', '/photos', send(testJpeg, 'image/png'))).status).toBe(415);
    expect((await menu.call('POST', '/photos', send(Buffer.alloc(62_000)))).status).toBe(413);
  });

  test('replaced and unused photos do not fill the disk', async () => {
    const { menu, input, tenantId } = await world.restaurant();
    const add = async () => (await menu.call('POST', '/photos', send(testJpeg))).body.id as string;
    const [first, second, unused] = [await add(), await add(), await add()];
    const left = async () =>
      (
        await world.superuser<{ id: string }>(
          `SELECT id FROM dk_menu_photos WHERE tenant_id = $1`,
          [tenantId],
        )
      ).map((p) => p.id);
    const id = await menu.add('/items', input({ name: 'Dosa', photoId: first }));
    const other = await menu.add('/items', input({ photoId: first }));
    const edit = (version: number) => ({
      version,
      record: input({ name: 'Dosa', photoId: second }),
    });
    await menu.ok('PUT', `/items/${id}`, edit(1));
    // Another item still shows it.
    expect(await left()).toContain(first);
    await menu.ok('PUT', `/items/${other}`, { version: 1, record: input() });
    expect(await left()).not.toContain(first);

    await world.superuser(
      `UPDATE dk_menu_photos SET created_at = now() - interval '2 days' WHERE tenant_id = $1`,
      [tenantId],
    );
    const last = await add();
    expect((await left()).sort()).toEqual([second, last].sort());
    expect(await left()).not.toContain(unused);

    await world.superuser(
      `INSERT INTO dk_menu_photos (tenant_id, id, jpeg)
       SELECT $1, gen_random_uuid(), convert_to(repeat('x', 61440), 'UTF8') FROM generate_series(1, 342)`,
      [tenantId],
    );
    expect(await menu.call('POST', '/photos', send(testJpeg))).toMatchObject(
      refusal('no_room_for_photos'),
    );
  });
});
