import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import type { ImportRow } from '../api/input';
import { menuWorld, rupees } from './world';

/**
 * The old app's acceptance tests for the menu, on these routes, with the same results (D-018).
 * Reading the CSV text itself is tested in `packages/menu-import`, the upload screen in T-041.
 */
vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();

const row = (
  category: string,
  item: string,
  pricePaise: number,
  more: Partial<ImportRow> = {},
) => ({
  line: 2,
  category,
  item,
  variant: '',
  soldBy: 'piece',
  pricePaise,
  parcelPaise: null,
  deliveryPaise: null,
  // The old files had no such column. Here the person chooses it for all of them.
  diet: null,
  gstPercent: 5,
  addons: [],
  ...more,
});

test('owner creates a category and an item with variants and add-ons', async () => {
  const { menu, taxId, input } = await world.restaurant();
  const categoryId = await menu.add('/categories', { name: 'Soups' });
  const extras = [{ id: randomUUID(), name: 'Croutons', pricePaise: 2_000 }];
  await menu.add(
    '/items',
    input({
      name: 'Tomato',
      categoryId,
      prices: null,
      variants: [
        { id: randomUUID(), name: 'Small', ...rupees(9_000) },
        { id: randomUUID(), name: 'Large', ...rupees(12_000) },
      ],
      groups: [{ id: randomUUID(), name: 'Add-ons', min: 0, max: 1, choices: extras }],
    }),
  );
  const now = await menu.menu();
  const item = now.items.find((i) => i.name === 'Tomato');
  expect(now.taxes.find((x) => x.id === item?.taxId)).toMatchObject({
    id: taxId,
    taxClass: 'gst_5',
  });
  expect(item?.variants.map((v) => [v.name, v.pricePaise])).toEqual([
    ['Small', 9_000],
    ['Large', 12_000],
  ]);
  expect(item?.groups[0]?.choices.map((c) => [c.name, c.pricePaise])).toEqual([
    ['Croutons', 2_000],
  ]);
});

test('a file imports, stores 250.50 as 25050 and importing again updates in place', async () => {
  const { menu, taxId } = await world.restaurant();
  const defaults = { taxId, diet: 'veg' };
  const upload = async (rows: object[]) => {
    const { revision } = await menu.ok('POST', '/import/preview', { rows, defaults, leftOut: [] });
    return menu.ok('POST', '/import', { id: randomUUID(), rows, defaults, revision, archive: [] });
  };
  const addons = [
    { name: 'Extra butter', pricePaise: 1_500 },
    { name: 'Raita', pricePaise: 4_000 },
  ];
  const first = await upload([
    row('CatA', 'Tikka', 25_000, { addons }),
    row('CatA', 'Curry', 25_050),
    row('CatB', 'Tea', 5_000, { gstPercent: 12 }),
  ]);
  expect(first).toMatchObject({ categories: 2, items: 3 });
  const price = async (name: string) => {
    const found = (await menu.menu()).items.filter((i) => i.name === name);
    expect(found).toHaveLength(1);
    return found[0]?.prices?.pricePaise;
  };
  expect(await price('Curry')).toBe(25_050);
  await upload([row('CatA', 'TIKKA', 26_000)]);
  expect(await price('Tikka')).toBe(26_000);
  expect((await menu.menu()).items).toHaveLength(3);
});

test('waiter can mark stock but cannot change the menu', async () => {
  const place = await world.restaurant();
  const id = await place.addItem({ name: 'Paneer Tikka' });
  const waiter = place.as(await place.till('waiter'));
  expect((await waiter.mark(id, true)).status).toBe(200);
  expect((await waiter.item(id)).soldOut).toBe(true);
  await place.menu.mark(id, false);
  const denied = await waiter.call('POST', '/items', { id: randomUUID(), record: place.input() });
  // Was "Only the owner can change the menu." Managers may as well here, and screens say the words.
  expect([denied.status, denied.body.error.code]).toEqual([403, 'FORBIDDEN']);
});
