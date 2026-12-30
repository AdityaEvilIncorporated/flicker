import { randomUUID } from 'node:crypto';
import { checkRows, guessMapping, rowsFromTable } from '@flicker/menu-import/rows';
import { expect, test, vi } from 'vitest';
import type { ImportRow } from '../api/input';
import { toImportRows } from '../ui/staff/upload-rows';
import { menuWorld, rupees } from './world';

/**
 * The old app's acceptance tests for the menu, on these routes, with the same results (D-018).
 * The screens' own old tests are in `apps/web/e2e/docks/menu.spec.ts`. What changed, and why, is in
 * the pull request of T-041.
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

/** A file as the upload screen takes it: read by the server, checked on the screen. */
async function readFile(place: Awaited<ReturnType<typeof world.restaurant>>, lines: string[]) {
  const text = ['category,item,variant,price,gst_rate,addons', ...lines].join('\n');
  const file = new Blob([text], { type: 'text/csv' });
  const { rows } = (await place.menu.call('POST', '/import/read', file)).body as {
    rows: Parameters<typeof rowsFromTable>[0];
  };
  return checkRows(rowsFromTable(rows, guessMapping(rows[0]?.cells ?? [])), { date: '2026-12-29' });
}

test('a file with bad rows lists each error and changes nothing', async () => {
  const place = await world.restaurant();
  const before = await place.menu.menu();
  const checked = await readFile(place, [
    'Tmp,Good,,100,5,',
    'Tmp,BadPrice,,abc,5,',
    'Tmp,BadGst,,100,nil rate,',
  ]);
  const errors = checked.map((r) => [
    r.line,
    ...r.issues.filter((i) => i.level === 'error').map((i) => i.text),
  ]);
  expect(errors).toEqual([
    [2],
    // Was "Row 3: price must be a number like 250 or 250.50."
    [3, expect.stringMatching(/price/i)],
    // Was "Row 4: gst_rate must be 0, 5, 12 or 18." The rates of the law changed in 2025.
    [4, expect.stringMatching(/^GST must be a whole percentage such as 0, 5, 18/)],
  ]);
  expect(toImportRows(checked).map((r) => r.item)).toEqual(['Good']);
  expect(await place.menu.menu()).toEqual(before);

  // A screen that sends the bad row all the same is refused, and so is all it sent.
  const rows = [row('Tmp', 'Good', 10_000), row('Tmp', 'BadPrice', Number.NaN)];
  const defaults = { taxId: place.taxId, diet: 'veg' };
  const body = { id: randomUUID(), rows, defaults, revision: 'x', archive: [] };
  expect((await place.menu.call('POST', '/import', body)).status).toBe(400);
  expect(await place.menu.menu()).toEqual(before);
});

test('a file that mixes rows with and without a variant is refused', async () => {
  const place = await world.restaurant();
  const before = await place.menu.menu();
  const checked = await readFile(place, [
    'Mains,Dal Makhani,Half,180,5,',
    'Mains,Dal Makhani,,300,5,',
  ]);
  expect(checked[1]?.issues.map((i) => i.text)).toContain(
    'Dal Makhani also has rows with a variant. Name this one, like Regular.',
  );
  const rows = [
    row('Mains', 'Dal Makhani', 18_000, { variant: 'Half' }),
    row('Mains', 'Dal Makhani', 30_000, { line: 3 }),
  ];
  const defaults = { taxId: place.taxId, diet: 'veg' };
  const { problems, revision } = await place.menu.ok('POST', '/import/preview', {
    rows,
    defaults,
    leftOut: [],
  });
  expect(problems).toEqual([{ line: 3, problem: 'needs_size' }]);
  const body = { id: randomUUID(), rows, defaults, revision, archive: [] };
  expect((await place.menu.call('POST', '/import', body)).status).toBe(409);
  expect(await place.menu.menu()).toEqual(before);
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
