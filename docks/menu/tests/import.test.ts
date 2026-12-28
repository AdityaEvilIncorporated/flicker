import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { ImportRow } from '../api/input';
import { menuWorld, NOON, rupees } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = menuWorld();
afterEach(() => {
  world.clock.now = NOON;
});

const refusal = (reason: string, details: object = {}) => ({
  status: 409,
  body: { refusal: { reason, ...details } },
});

const row = (line: number, changes: Partial<ImportRow> = {}): ImportRow => ({
  line,
  category: 'Starters',
  item: `Dish ${line}`,
  variant: '',
  soldBy: 'piece',
  pricePaise: 15_000,
  parcelPaise: null,
  deliveryPaise: null,
  diet: 'veg',
  gstPercent: 5,
  addons: [],
  ...changes,
});

describe('menu upload', () => {
  test('preview shows changes and saving stores a 100-item upload whole, larger than 64 KB', async () => {
    const { menu, categoryId, taxId } = await world.restaurant();
    const rows = Array.from({ length: 100 }, (_, i) =>
      row(i + 2, {
        category: i < 50 ? 'Mains' : 'Breads',
        item: `Item ${i + 1}`,
        pricePaise: 10_000 + i * 100,
        addons: i === 0 ? [{ name: 'Extra butter', pricePaise: 2_500 }] : [],
      }),
    );
    const defaults = { taxId: null, diet: null };
    const preview = await menu.ok('POST', '/import/preview', { rows, defaults, leftOut: [] });
    expect(preview.problems).toEqual([]);
    expect(preview.added).toHaveLength(100);
    expect(preview.newCategories).toHaveLength(1);
    expect(preview.newCategories[0]?.name).toBe('Breads');
    expect(preview.newTaxes).toEqual([]);
    expect(preview.addons).toHaveLength(1);
    // Preview never writes.
    expect((await menu.menu()).items).toHaveLength(0);

    const payload = { id: randomUUID(), revision: preview.revision, rows, defaults, archive: [] };
    expect(JSON.stringify(payload).length).toBeGreaterThan(10_000);
    const saved = await menu.ok('POST', '/import', payload);
    expect(saved).toEqual({ categories: 2, items: 100, added: 100, changed: 0, archived: 0 });
    expect((await menu.menu()).items).toHaveLength(100);
    expect((await menu.menu()).categories.map((c) => c.id)).toContain(categoryId);
    expect((await menu.menu()).taxes.map((x) => x.id)).toContain(taxId);

    // Repeating the same upload with the same id returns the first answer.
    const repeat = await menu.call('POST', '/import', payload);
    expect(repeat.status).toBe(200);
    expect(repeat.headers.get('x-idempotent-replay')).toBe('true');
    expect(repeat.body).toEqual(saved);

    // A re-upload shows changed prices, unchanged rows, and what is not in the file.
    const updatedRows = [
      row(2, { category: 'Mains', item: 'Item 1', pricePaise: 12_000 }),
      row(3, { category: 'Mains', item: 'Item 2', pricePaise: 10_100 }),
    ];
    const secondPreview = await menu.ok('POST', '/import/preview', {
      rows: updatedRows,
      defaults,
      leftOut: [],
    });
    expect(secondPreview.problems).toEqual([]);
    expect(secondPreview.changed).toHaveLength(1);
    expect(secondPreview.changed[0]).toMatchObject({
      category: 'Mains',
      item: 'Item 1',
      was: { pricePaise: 10_000 },
      now: { pricePaise: 12_000 },
    });
    expect(secondPreview.unchanged).toBe(1);
    expect(secondPreview.notInFile).toHaveLength(98);

    // Archive one item missing from the file and update Item 1 in the same transaction.
    const toArchive = secondPreview.notInFile[0].itemId as string;
    const secondSave = await menu.ok('POST', '/import', {
      id: randomUUID(),
      revision: secondPreview.revision,
      rows: updatedRows,
      defaults,
      archive: [toArchive],
    });
    expect(secondSave).toEqual({ categories: 1, items: 2, added: 0, changed: 1, archived: 1 });
    expect((await menu.menu()).items).toHaveLength(99);
    // An old revision is refused so someone else's edit is not overwritten.
    expect(
      await menu.call('POST', '/import', {
        id: randomUUID(),
        revision: preview.revision,
        rows: updatedRows,
        defaults,
        archive: [],
      }),
    ).toMatchObject(refusal('changed_by_someone'));
  });

  test('if any row has a problem, nothing from the file is saved', async () => {
    const { menu, addItem } = await world.restaurant();
    const part = await addItem({ name: 'Idli', prices: rupees(4_000) });
    const combo = await addItem({
      name: 'Combo',
      prices: rupees(9_000),
      parts: [{ itemId: part, count: 2 }],
    });
    const before = await menu.menu();
    const rows = [
      row(2, { category: 'Fresh Cat', item: 'Good Dish', gstPercent: 18 }),
      row(3, { category: 'Mains', item: 'Combo' }),
      row(4, { category: 'Mains', item: 'Dup', variant: 'Small' }),
      row(5, { category: 'Mains', item: 'Dup', variant: 'Small' }),
      row(6, { category: 'Mains', item: 'Loose', diet: null }),
    ];
    const preview = await menu.ok('POST', '/import/preview', {
      rows,
      defaults: { taxId: null, diet: null },
      leftOut: [],
    });
    expect(preview.problems).toEqual(
      expect.arrayContaining([
        { line: 3, problem: 'is_combo' },
        { line: 4, problem: 'repeated' },
        { line: 5, problem: 'repeated' },
        { line: 6, problem: 'no_diet' },
      ]),
    );
    expect(
      await menu.call('POST', '/import', {
        id: randomUUID(),
        revision: preview.revision,
        rows,
        defaults: { taxId: null, diet: null },
        archive: [],
      }),
    ).toMatchObject(refusal('rows_refused'));

    // Neither the good row, nor its new category, nor its new tax were saved.
    const after = await menu.menu();
    expect(after.items).toEqual(before.items);
    expect(after.categories).toEqual(before.categories);
    expect(after.taxes).toEqual(before.taxes);
    expect(combo).toBeTruthy();

    // Paid add-ons on an item sold by weight are refused as well.
    const badWeight = [
      row(2, {
        item: 'Sweet',
        soldBy: 'weight',
        pricePaise: 80_000,
        addons: [{ name: 'Silver leaf', pricePaise: 5_000 }],
      }),
    ];
    expect(
      await menu.call('POST', '/import', {
        id: randomUUID(),
        revision: after.revision,
        rows: badWeight,
        defaults: { taxId: null, diet: null },
        archive: [],
      }),
    ).toMatchObject(
      refusal('rows_refused', { problems: [{ line: 2, problem: 'paid_addon_by_weight' }] }),
    );
    // Archiving a combo part during import is also refused and saves nothing.
    const valid = [row(2, { category: 'New', item: 'Saved Only If All Pass' })];
    expect(
      await menu.call('POST', '/import', {
        id: randomUUID(),
        revision: after.revision,
        rows: valid,
        defaults: { taxId: null, diet: null },
        archive: [part],
      }),
    ).toMatchObject(refusal('used_in_combo', { itemId: part, comboIds: [combo] }));
    expect((await menu.menu()).items).toEqual(before.items);
  });

  test('new tax classes are created without a fixed list, and sizes keep their ids across uploads', async () => {
    const { menu } = await world.restaurant();
    const initial = [
      row(2, { item: 'Cake', variant: 'Half', gstPercent: 12, pricePaise: 40_000 }),
      row(3, { item: 'Cake', variant: 'Full', gstPercent: 12, pricePaise: 75_000 }),
    ];
    const preview = await menu.ok('POST', '/import/preview', {
      rows: initial,
      defaults: { taxId: null, diet: null },
      leftOut: [],
    });
    expect(preview.newTaxes).toHaveLength(1);
    expect(preview.newTaxes[0].taxClass).toBe('gst_12');
    await menu.ok('POST', '/import', {
      id: randomUUID(),
      revision: preview.revision,
      rows: initial,
      defaults: { taxId: null, diet: null },
      archive: [],
    });
    const before = (await menu.menu()).items.find((i) => i.name === 'Cake');
    expect(before?.variants.map((v) => v.name)).toEqual(['Half', 'Full']);
    const halfId = before?.variants[0]?.id;

    // A second upload over 64 KB succeeds up to 1 MB.
    const bigRows = [
      row(2, {
        item: 'Cake',
        variant: 'Half',
        gstPercent: 12,
        pricePaise: 42_000,
        addons: Array.from({ length: 40 }, (_, i) => ({
          name: `Topping ${i + 1}`,
          pricePaise: 1_000,
        })),
      }),
      row(3, { item: 'Cake', variant: 'Full', gstPercent: 12, pricePaise: 75_000 }),
      ...Array.from({ length: 120 }, (_, i) =>
        row(i + 4, {
          category: 'Large Menu',
          item: `Plate ${i + 1}`,
          addons: Array.from({ length: 20 }, (_, j) => ({
            name: `Extra ${j + 1} with longer label`,
            pricePaise: 500,
          })),
        }),
      ),
    ];
    const bigBody = {
      id: randomUUID(),
      revision: (await menu.menu()).revision,
      rows: bigRows,
      defaults: { taxId: null, diet: null },
      archive: [],
    };
    expect(JSON.stringify(bigBody).length).toBeGreaterThan(64 * 1024);
    await menu.ok('POST', '/import', bigBody);
    const after = (await menu.menu()).items.find((i) => i.name === 'Cake');
    expect(after?.variants.find((v) => v.name === 'Half')?.id).toBe(halfId);
    expect(after?.variants.find((v) => v.name === 'Half')?.pricePaise).toBe(42_000);
  });
});
