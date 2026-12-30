import { randomUUID } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { planImport } from '../api/import';
import { MOST_KEPT, type ImportRow } from '../api/input';
import { line, menuWorld, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();

let lines = 1;
const row = (category: string, item: string, pricePaise: number, more: Partial<ImportRow> = {}) =>
  ({
    line: ++lines,
    category,
    item,
    variant: '',
    soldBy: 'piece',
    pricePaise,
    parcelPaise: null,
    deliveryPaise: null,
    diet: 'veg',
    gstPercent: 5,
    addons: [],
    ...more,
  }) satisfies ImportRow;

async function place() {
  const made = await world.restaurant();
  const { menu } = made;
  const none = { taxId: null, diet: null };
  const preview = (rows: ImportRow[], more: object = {}) =>
    menu.ok('POST', '/import/preview', { rows, defaults: none, leftOut: [], ...more });
  /** What the person does: looks at the changes, then agrees. */
  const upload = async (rows: ImportRow[], more: object = {}) => {
    const { revision } = await preview(rows);
    const id = randomUUID();
    return menu.call('POST', '/import', {
      id,
      rows,
      defaults: none,
      revision,
      archive: [],
      ...more,
    });
  };
  const named = async (name: string) => {
    const found = (await menu.menu()).items.filter((i) => i.name === name);
    expect(found, name).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    return found[0]!;
  };
  return { ...made, preview, upload, named };
}
const problems = (...list: [number, string][]) =>
  list.map(([at, problem]) => ({ line: at, problem }));

describe('a menu from a file', () => {
  test('makes categories, taxes, sizes and add-ons, in the order of the file', async () => {
    const { menu, upload, named, tenantId } = await place();
    const res = await upload([
      row('Starters', 'Paneer Tikka', 18_000, { variant: 'Half', parcelPaise: 19_000 }),
      row('Starters', 'Paneer Tikka', 32_000, { variant: 'Full' }),
      row('Mains', 'Dal', 26_000, { addons: [{ name: 'Extra butter', pricePaise: 1_500 }] }),
      row('Mains', 'Chicken Curry', 34_000, { diet: 'non_veg' }),
      row('Sweets', 'Kaju Katli', 90_000, { soldBy: 'weight', gstPercent: 18 }),
    ]);
    expect(res).toMatchObject({ status: 200, body: { categories: 3, items: 4, added: 5 } });
    const now = await menu.menu();
    expect(now.categories.map((c) => c.name)).toEqual(['Mains', 'Starters', 'Sweets']);
    expect(now.items.map((i) => i.name)).toEqual([
      'Paneer Tikka',
      'Dal',
      'Chicken Curry',
      'Kaju Katli',
    ]);
    // The tax that was there is used. The other one is new.
    expect(now.taxes.map((x) => [x.name, x.taxClass])).toEqual([
      ['GST 5%', 'gst_5'],
      ['GST 18%', 'gst_18'],
    ]);
    expect(await named('Paneer Tikka')).toMatchObject({
      prices: null,
      variants: [
        { name: 'Half', pricePaise: 18_000, parcelPaise: 19_000, deliveryPaise: null },
        { name: 'Full', pricePaise: 32_000 },
      ],
    });
    expect((await named('Dal')).groups).toMatchObject([
      { name: 'Add-ons', min: 0, max: 1, choices: [{ name: 'Extra butter', pricePaise: 1_500 }] },
    ]);
    const sent = await world.superuser(
      `SELECT 1 FROM events WHERE tenant_id = $1 AND type = 'menu.item.changed'`,
      [tenantId],
    );
    expect(sent).toHaveLength(4);
  });

  test('saves all rows or none', async () => {
    const { menu, upload, addItem } = await place();
    await addItem({ name: 'Dal' });
    const before = await menu.menu();
    const bad = row('New', 'No diet', 5_000, { diet: null });
    const res = await upload([row('Mains', 'Dal', 1_000), row('New', 'Fine', 5_000), bad]);
    expect(res.status).toBe(409);
    expect(res.body.refusal).toEqual({
      reason: 'rows_refused',
      problems: problems([bad.line, 'no_diet']),
    });
    expect(await menu.menu()).toEqual(before);
  });

  test('every mistake is pointed at, and none is guessed away', async () => {
    const { menu, preview, addItem, input } = await place();
    const sized = [{ id: randomUUID(), name: 'Half', ...rupees(5_000) }];
    await addItem({ name: 'Biryani', prices: null, variants: sized });
    const idli = await addItem({ name: 'Idli' });
    await addItem({ name: 'Tiffin', parts: [{ itemId: idli, count: 2 }] });
    await menu.add('/taxes', { name: 'With 18%', taxClass: 'gst_18_incl' });
    await menu.add('/taxes', { name: 'GST 18%', taxClass: 'gst_18' });
    const rows = {
      same: [row('A', 'Tea', 1_000), row('a ', ' TEA', 2_000)],
      mixed: [row('A', 'Dal', 1_000), row('A', 'Dal', 2_000, { variant: 'Full' })],
      onMenu: [row('Mains', 'Biryani', 9_000)],
      disagree: [
        row('A', 'Rice', 1_000, { variant: 'S' }),
        row('A', 'Rice', 1_000, { variant: 'L', gstPercent: 18 }),
      ],
      combo: [row('Mains', 'Tiffin', 9_000)],
      tax: [row('A', 'Cola', 4_000, { gstPercent: 18 })],
      noTax: [row('A', 'Water', 2_000, { gstPercent: null })],
      weight: [
        row('A', 'Sweet', 9_000, {
          soldBy: 'weight',
          addons: [{ name: 'Box', pricePaise: 500 }],
        }),
      ],
      part: [row('Mains', 'Idli', 9_000, { soldBy: 'weight' })],
    };
    const at = (list: ImportRow[], problem: string) =>
      list.map((r): [number, string] => [r.line, problem]);
    const found = await preview(Object.values(rows).flat());
    expect(found.problems).toEqual(
      problems(
        ...at(rows.same, 'repeated'),
        ...at(rows.mixed.slice(0, 1), 'needs_size'),
        ...at(rows.onMenu, 'needs_size'),
        ...at(rows.disagree, 'rows_disagree'),
        ...at(rows.combo, 'is_combo'),
        ...at(rows.tax, 'unclear_tax'),
        ...at(rows.noTax, 'no_tax'),
        ...at(rows.weight, 'paid_addon_by_weight'),
        ...at(rows.part, 'used_in_combo'),
      ),
    );
    expect(found).not.toHaveProperty('drafts');
    expect((await menu.item(idli)).prices).toEqual(input().prices);
  });

  test('blanks use what the person chose, for new items only', async () => {
    const { menu, taxId, named, upload, addItem } = await place();
    const old = await addItem({ name: 'Omelette', diet: 'egg' });
    const blank = { diet: null, gstPercent: null };
    const defaults = { taxId, diet: 'veg' };
    const rows = [row('Mains', 'Omelette', 6_000, blank), row('Mains', 'Poha', 4_000, blank)];
    expect((await upload(rows, { defaults })).status).toBe(200);
    expect(await menu.item(old)).toMatchObject({ diet: 'egg', prices: rupees(6_000) });
    expect(await named('Poha')).toMatchObject({ diet: 'veg', taxId });
  });

  test('uploading again shows the changes first, then makes exactly those', async () => {
    const { menu, preview, upload, addItem, categoryId } = await place();
    const cheese = { id: randomUUID(), name: 'Cheese', pricePaise: 3_000 };
    const dosa = await addItem({
      name: 'Dosa',
      description: 'Crisp',
      prices: { pricePaise: 12_000, parcelPaise: 13_000, deliveryPaise: null },
      groups: [{ id: randomUUID(), name: 'Extras', min: 0, max: 1, choices: [cheese] }],
    });
    const tea = await addItem({ name: 'Tea', prices: rupees(1_500) });
    const pongal = await addItem({ name: 'Pongal' });
    const lassi = { id: randomUUID(), name: 'Large', ...rupees(6_000) };
    const small = { id: randomUUID(), name: 'Small', ...rupees(4_000) };
    const drink = await addItem({ name: 'Lassi', prices: null, variants: [small, lassi] });
    await menu.mark(dosa, true);

    const rows = [
      row('mains', 'DOSA', 14_000, {
        addons: [
          { name: 'cheese', pricePaise: 3_500 },
          { name: 'Ghee', pricePaise: 2_000 },
        ],
      }),
      row('Mains', 'Tea', 1_500),
      row('Mains', 'Lassi', 4_000, { variant: 'small' }),
      row('Mains', 'Uttapam', 13_000),
    ];
    const seen = await preview(rows);
    const facts = { soldBy: 'piece', diet: 'veg', taxClass: 'gst_5' };
    expect(seen).toMatchObject({
      problems: [],
      newCategories: [],
      newTaxes: [],
      unchanged: 2,
      added: [{ item: 'Uttapam', now: { pricePaise: 13_000 } }],
      changed: [
        {
          itemId: dosa,
          item: 'Dosa',
          // A blank parcel price is not a change.
          was: { pricePaise: 12_000, parcelPaise: 13_000, ...facts },
          now: { pricePaise: 14_000, parcelPaise: 13_000, ...facts },
        },
      ],
      addons: [
        { itemId: dosa, name: 'Cheese', wasPaise: 3_000, nowPaise: 3_500 },
        { itemId: dosa, name: 'Ghee', wasPaise: null, nowPaise: 2_000 },
      ],
      notInFile: [
        { itemId: pongal, variantId: null, item: 'Pongal' },
        { itemId: drink, variantId: lassi.id, variant: 'Large', pricePaise: 6_000 },
      ],
    });
    const archive = [pongal, lassi.id];
    expect((await upload(rows, { archive })).body).toMatchObject({
      added: 1,
      changed: 1,
      archived: 2,
    });

    // The same records, with what a file does not hold left alone.
    expect(await menu.item(dosa)).toMatchObject({
      name: 'Dosa',
      description: 'Crisp',
      categoryId,
      soldOut: true,
      version: 2,
      prices: { pricePaise: 14_000, parcelPaise: 13_000, deliveryPaise: null },
      groups: [
        { name: 'Extras', max: 1, choices: [{ id: cheese.id, pricePaise: 3_500 }] },
        { name: 'Add-ons', choices: [{ name: 'Ghee', pricePaise: 2_000 }] },
      ],
    });
    expect((await menu.item(tea)).version).toBe(1);
    expect((await menu.item(drink)).variants.map((v) => v.id)).toEqual([small.id]);
    expect((await menu.menu()).items.some((i) => i.id === pongal)).toBe(false);
    expect((await menu.ok('GET', '/archive')).items.map((i: { id: string }) => i.id)).toEqual([
      pongal,
    ]);
    const after = await preview(rows);
    expect(after).toMatchObject({
      added: [],
      changed: [],
      addons: [],
      notInFile: [],
      unchanged: 4,
    });
  });

  test('a row with a mistake is in the file, so its item is not offered for archiving', async () => {
    const { preview, addItem } = await place();
    await addItem({ name: 'Dal' });
    const leftOut = [{ category: 'mains', item: 'dal', variant: '' }];
    const seen = await preview([row('Mains', 'Rice', 9_000)], { leftOut });
    expect(seen.notInFile).toEqual([]);
  });

  test('a menu that changed after the preview is not overwritten', async () => {
    const { menu, preview, addItem, input } = await place();
    const dal = await addItem({ name: 'Dal' });
    const rows = [row('Mains', 'Dal', 9_000)];
    const { revision } = await preview(rows);
    const send = {
      id: randomUUID(),
      rows,
      defaults: { taxId: null, diet: null },
      revision,
      archive: [],
    };
    await menu.mark(dal, true);
    const record = input({ name: 'Dal', prices: rupees(20_000) });
    await menu.ok('PUT', `/items/${dal}`, { version: 1, record });
    expect((await menu.call('POST', '/import', send)).body).toEqual({
      refusal: { reason: 'changed_by_someone' },
    });
    expect((await menu.item(dal)).prices?.pricePaise).toBe(20_000);

    // Marking something sold out is not a change to the menu. A repeat saves nothing twice.
    const again = { ...send, revision: (await preview(rows)).revision };
    await menu.mark(dal, false);
    const [first, second] = [
      await menu.call('POST', '/import', again),
      await menu.call('POST', '/import', again),
    ];
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    expect((await menu.item(dal)).version).toBe(3);
  });

  test('archiving and uploading in turns ends, and what is there still works', async () => {
    const { menu, upload, named, input, addItem, tenantId, categoryId, taxId } = await place();
    const count = async (table: string) =>
      (await world.superuser(`SELECT 1 FROM ${table} WHERE tenant_id = $1`, [tenantId])).length;
    const fill = (table: string, columns: string, values: string, most: number, left: number) =>
      world.superuser(
        `INSERT INTO ${table} (tenant_id, id, name, archived_at, ${columns})
         SELECT $1, gen_random_uuid(), 'Old ' || n, now(), ${values}
           FROM generate_series(1, $2::int - $3::int
                  - (SELECT count(*)::int FROM ${table} WHERE tenant_id = $1)) n`,
        [tenantId, most, left],
      );
    const full = (kind: keyof typeof MOST_KEPT) => ({
      status: 409,
      body: { refusal: { reason: 'archive_full', most: MOST_KEPT[kind] } },
    });
    const old = await addItem({ name: 'Old favourite' });
    await fill(
      'dk_menu_items',
      'category_id, tax_id, diet, sold_by, price_paise',
      `'${categoryId}', '${taxId}', 'veg', 'piece', 100`,
      MOST_KEPT.items,
      1,
    );

    // The last one goes in. Then archiving it makes no room for another.
    expect((await upload([row('Mains', 'Idli', 5000)])).status).toBe(200);
    const idli = await named('Idli');
    const next = await upload([row('Mains', 'Vada', 5000)], { archive: [idli.id, old] });
    expect(next).toMatchObject(full('items'));
    await menu.ok('POST', `/items/${idli.id}/archive`, { version: idli.version });
    expect(await upload([row('Mains', 'Vada', 5000)])).toMatchObject(full('items'));
    expect(await menu.call('POST', '/items', { id: randomUUID(), record: input() })).toMatchObject(
      full('items'),
    );
    expect(await count('dk_menu_items')).toBe(MOST_KEPT.items);

    // Nothing was removed, so what is there can still be changed, archived and brought back.
    await menu.ok('POST', `/items/${idli.id}/restore`, { version: idli.version + 1 });
    expect((await upload([row('Mains', 'Idli', 6000)])).status).toBe(200);

    // The same for sizes, categories, taxes and timed menus.
    await fill('dk_menu_variants', 'item_id, price_paise', `'${old}', 1`, MOST_KEPT.variants, 1);
    const sizes = [1, 2].map((n) => row('Mains', 'Idli', 5000, { variant: `Size ${n}` }));
    expect(await upload(sizes)).toMatchObject(full('variants'));
    await fill('dk_menu_categories', 'position', '1', MOST_KEPT.categories, 0);
    expect(await upload([row('New', 'Idli', 5000)])).toMatchObject(full('categories'));
    expect(
      await menu.call('POST', '/categories', { id: randomUUID(), record: { name: 'New' } }),
    ).toMatchObject(full('categories'));
    await fill('dk_menu_taxes', 'tax_class', `'gst_5'`, MOST_KEPT.taxes, 0);
    expect(await upload([row('Mains', 'Idli', 5000, { gstPercent: 18 })])).toMatchObject(
      full('taxes'),
    );
    const tax = { name: 'GST 18%', taxClass: 'gst_18' };
    expect(await menu.call('POST', '/taxes', { id: randomUUID(), record: tax })).toMatchObject(
      full('taxes'),
    );
    await fill(
      'dk_menu_timed_menus',
      'from_minute, to_minute, days',
      `1, 2, '{1}'`,
      MOST_KEPT.timedMenus,
      0,
    );
    const breakfast = { name: 'Breakfast', fromMinute: 420, toMinute: 660, days: [1], itemIds: [] };
    expect(
      await menu.call('POST', '/timed-menus', { id: randomUUID(), record: breakfast }),
    ).toMatchObject(full('timedMenus'));
  });

  test('what cannot be archived stops the whole upload', async () => {
    const { menu, upload, addItem } = await place();
    const [size, part] = [randomUUID(), await addItem({ name: 'Part' })];
    const combo = await addItem({ name: 'Combo', parts: [{ itemId: part, count: 1 }] });
    const sized = await addItem({
      name: 'Sized',
      prices: null,
      variants: [{ id: size, name: 'One', ...rupees(5_000) }],
    });
    const before = await menu.menu();
    const rows = [row('Mains', 'New', 9_000)];
    const reason = async (archive: string[]) =>
      (await upload(rows, { archive })).body.refusal.reason;
    expect(await reason([part])).toBe('used_in_combo');
    expect(await reason([combo])).toBe('not_on_menu');
    expect(await reason([size])).toBe('no_size_left');
    expect(await reason([randomUUID()])).toBe('not_on_menu');
    // An item and one of its sizes: saving the item without that size would bring it back.
    expect(await reason([sized, size])).toBe('item_archived_too');
    // What the file itself holds, also when the file changes nothing about it.
    const inFile = [row('Mains', 'Sized', 5_000, { variant: 'One' })];
    for (const id of [size, sized]) {
      const res = await upload(inFile, { archive: [id] });
      expect(res.body.refusal).toEqual({ reason: 'in_file', id });
    }
    expect(await menu.menu()).toEqual(before);
    expect((await upload(rows, { archive: [sized] })).status).toBe(200);
  });

  test('a price that sizes replace is in the preview', async () => {
    const { menu, preview, upload, addItem } = await place();
    const prices = { pricePaise: 10_000, parcelPaise: 11_000, deliveryPaise: 12_000 };
    const dal = await addItem({ name: 'Dal', prices });
    const rows = [row('Mains', 'Dal', 9_000, { variant: 'Half' })];
    const seen = await preview(rows);
    expect(seen.added).toHaveLength(1);
    expect(seen.replaced).toEqual([
      { itemId: dal, variantId: null, category: 'Mains', item: 'Dal', variant: '', was: prices },
    ]);
    expect((await upload(rows)).status).toBe(200);
    expect(await menu.item(dal)).toMatchObject({ prices: null, variants: [{ name: 'Half' }] });
    // Once it has sizes, nothing is replaced any more.
    expect((await preview(rows)).replaced).toEqual([]);
  });

  test('an add-on in two groups changes in both, and the preview says so', async () => {
    const { menu, preview, upload, addItem } = await place();
    const group = (name: string, pricePaise: number) => {
      const cheese = { id: randomUUID(), name: 'Cheese', pricePaise };
      return { id: randomUUID(), name, min: 0, max: 1, choices: [cheese] };
    };
    const groups = [group('Base', 100), group('Top', 300), group('Side', 500)];
    const pizza = await addItem({ name: 'Pizza', groups });
    const { pricePaise } = (await menu.item(pizza)).prices ?? { pricePaise: 0 };
    const rows = [
      row('Mains', 'Pizza', pricePaise, { addons: [{ name: 'cheese', pricePaise: 500 }] }),
    ];
    expect((await preview(rows)).addons).toMatchObject([
      { itemId: pizza, group: 'Base', name: 'Cheese', wasPaise: 100, nowPaise: 500 },
      { itemId: pizza, group: 'Top', name: 'Cheese', wasPaise: 300, nowPaise: 500 },
    ]);
    expect((await upload(rows)).status).toBe(200);
    const after = (await menu.item(pizza)).groups;
    expect(after.map((g) => g.choices.map((c) => c.pricePaise))).toEqual([[500], [500], [500]]);
  });

  test('a file made to be slow is refused quickly', async () => {
    const { menu } = await place();
    const rowsWith = (variant: (n: number) => string) =>
      Array.from({ length: 1_000 }, (_, n) =>
        row('A', 'Same', 5_000, {
          variant: variant(n),
          addons: Array.from({ length: 20 }, (_, k) => ({ name: `a${n}-${k}`, pricePaise: 1 })),
        }),
      );
    const { items, ...rest } = await menu.menu();
    expect(items).toEqual([]);
    const defaults = { taxId: null, diet: null };
    for (const [rows, problem] of [
      [rowsWith((n) => `v${n}`), 'too_many_sizes_or_addons'],
      [rowsWith((n) => `v${n % 50}`), 'repeated'],
    ] as const) {
      const started = performance.now();
      const plan = planImport({ ...rest, items }, { rows, defaults });
      // It took 19 seconds before. Nobody else is served meanwhile.
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(plan.problems[0]?.problem).toBe(problem);
      expect(plan.drafts).toEqual([]);
    }
  });

  test('more add-ons than fit in one statement are all saved, and saved again', async () => {
    const { menu, upload } = await place();
    const rows = Array.from({ length: 1_000 }, (_, n) =>
      row('Mains', `D${n}`, 5_000, {
        addons: Array.from({ length: 25 }, (_, k) => ({ name: `a${k}`, pricePaise: 1 })),
      }),
    );
    const total = async () =>
      (await menu.menu()).items.reduce(
        (sum, i) => sum + i.groups.reduce((n, g) => n + g.choices.length, 0),
        0,
      );
    expect((await upload(rows)).status).toBe(200);
    expect(await total()).toBe(25_000);
    const dearer = rows.map((r) => ({ ...r, pricePaise: 6_000 }));
    expect((await upload(dearer)).body).toMatchObject({ changed: 1_000 });
    expect(await total()).toBe(25_000);
  });

  test('a file of 1,000 rows is saved and priced', async () => {
    const { menu, upload } = await place();
    const rows = Array.from({ length: 1_000 }, (_, n) =>
      row(`Category ${n % 40}`, `A dish with a rather long name, number ${n}`, 5_000 + n, {
        addons: [
          { name: 'Extra butter', pricePaise: 1_500 },
          { name: 'Extra cheese', pricePaise: 3_000 },
        ],
      }),
    );
    expect(JSON.stringify(rows).length).toBeGreaterThan(200_000);
    expect((await upload(rows)).body).toMatchObject({ categories: 40, items: 1_000, added: 1_000 });
    const { items } = await menu.menu();
    expect(items).toHaveLength(1_000);
    expect(new Set(items.map((i) => i.id)).size).toBe(1_000);
    expect(items[999]?.name).toContain('number 999');
    const id = items[999]?.id ?? '';
    expect((await menu.price([line(id)])).value.totalPaise).toBe(5_999);
    // Every price changes at once.
    const dearer = rows.map((r) => ({ ...r, pricePaise: r.pricePaise + 500 }));
    expect((await upload(dearer)).body).toMatchObject({ added: 0, changed: 1_000 });
  });
});
