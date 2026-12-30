import type { DeviceRecord, OpenRecord } from '@flicker/dock-sdk/ui';
import { describe, expect, test } from 'vitest';
import { itemRecord } from '../../records';
import { differences, linesOfItem } from '../differences';
import { kinds } from '../records';
import type { Item, Menu } from './model';
import { withDevice } from './unsent';

const prices = (pricePaise: number) => ({ pricePaise, parcelPaise: null, deliveryPaise: null });
const dosa: Item = {
  id: 'dosa',
  name: 'Dosa',
  version: 3,
  ...{ categoryId: 'tiffin', taxId: 'gst', photoId: null, description: null, diet: 'veg' },
  soldBy: 'piece',
  channels: ['dine_in', 'parcel'],
  prices: prices(14_000),
  variants: [],
  groups: [
    {
      ...{ id: 'extra', name: 'Extras', min: 0, max: 1 },
      choices: [
        {
          id: 'ghee',
          name: 'Ghee',
          pricePaise: 500,
          soldOut: true,
          soldOutAt: '2026-12-28T06:00:00Z',
        },
      ],
    },
  ],
  parts: [],
  ...{ soldOut: false, soldOutAt: null },
};
const menu: Menu = {
  revision: null,
  categories: [{ id: 'tiffin', name: 'Tiffin', version: 1 }],
  taxes: [],
  timedMenus: [],
  items: [dosa],
};
const record = (kind: string, body: unknown, more: Partial<DeviceRecord> = {}) =>
  ({
    ...{ id: 'r', kind, body, state: 'waiting', staffId: 's', madeAt: '2026-12-28T07:00:00Z' },
    ...more,
  }) as DeviceRecord;
const was = itemRecord(dosa);
const edit = (paise: number, from = was) => ({
  ...{ id: 'dosa', version: 3, was: from },
  record: { ...from, prices: prices(paise) },
});
const show = (records: DeviceRecord[], open: OpenRecord[] = [], loadedAt = 100) =>
  withDevice(menu, { loadedAt, records, open });
const priceIn = (m: Menu) => m.items[0]?.prices?.pricePaise;

describe('the menu with what this device saved', () => {
  test('changes on top of each other, with the marks kept', () => {
    const first = edit(15_000);
    const shown = show([
      record('menu.item.edit', first),
      record('menu.item.edit', edit(16_000, first.record)),
      record('menu.category.add', { record: { name: 'Drinks' } }, { id: 'drinks' }),
      record('menu.item.add', { record: { ...was, name: 'Tea' } }, { id: 'tea' }),
    ]);
    expect(shown.items).toMatchObject([
      { id: 'dosa', version: 5, unsent: true, guessed: true, prices: prices(16_000) },
      { id: 'tea', version: 1, onlyHere: true, soldOut: false },
    ]);
    expect(shown.items[0]?.groups[0]?.choices[0]).toMatchObject({ soldOut: true });
    expect(shown.categories.map((c) => c.name)).toEqual(['Tiffin', 'Drinks']);
    const archived = show([record('menu.item.archive', { id: 'dosa', version: 3, was })]);
    expect(archived.items).toEqual([]);
  });

  test('what the server took counts until its answer has it, and what it holds does not', () => {
    const sent = { state: 'sent', sentAt: 100, outcome: { status: 'saved' } } as const;
    const body = edit(15_000);
    const news = show([record('menu.item.edit', body, sent)]);
    expect(priceIn(news)).toBe(15_000);
    expect(news.items[0]).toMatchObject({ unsent: false, guessed: true });
    expect(priceIn(show([record('menu.item.edit', body, { ...sent, sentAt: 99 })]))).toBe(14_000);

    const held = { ...sent, outcome: { status: 'held', reason: 'changed_by_someone' } } as const;
    const open = { id: 'r', kind: 'menu.item.edit', status: 'held', body: undefined };
    const shown = show([record('menu.item.edit', body, held)], [open as unknown as OpenRecord]);
    expect(priceIn(shown)).toBe(14_000);
    expect(shown.toCheck).toBe(1);
    expect(shown.items[0]?.held).toMatchObject([{ id: 'r', record: { prices: prices(15_000) } }]);
  });

  test('the later sold-out tap counts, and a record nobody can read is left out', () => {
    const mark = (soldOut: boolean, markedAt: string) =>
      record('menu.stock.mark', { targetId: 'ghee', name: 'Ghee', soldOut, markedAt });
    const ghee = (m: Menu) => m.items[0]?.groups[0]?.choices[0]?.soldOut;
    expect(ghee(show([mark(false, '2026-12-28T05:00:00Z')]))).toBe(true);
    expect(ghee(show([mark(false, '2026-12-28T07:00:00Z')]))).toBe(false);
    expect(show([record('menu.item.edit', { id: 'dosa' }), record('menu.new', {})])).toEqual(menu);
  });
});

test('a change is told in words, and a price that comes in by QR asks for a manager', () => {
  const now = {
    ...was,
    ...{
      description: 'Crisp',
      categoryId: 'other',
      prices: { ...prices(15_050), parcelPaise: 16_000 },
    },
    groups: [],
  };
  expect(differences(linesOfItem(was), linesOfItem(now))).toEqual([
    'Dine-in: ₹140 to ₹150.50',
    'Parcel: same as dine-in to ₹160',
    'Extras: taken off',
    'Extras, Ghee: taken off',
    'Category changed',
    'Description: none to Crisp',
  ]);
  const editing = kinds.find((k) => k.kind === 'menu.item.edit');
  const asks = (to: object) => editing?.approval?.({ id: 'dosa', version: 3, was, record: to }, {});
  expect(asks({ ...was, prices: prices(15_000) })).toEqual({
    action: 'prices.override',
    text: 'Dosa: Dine-in: ₹140 to ₹150',
  });
  expect(asks({ ...was, name: 'Plain dosa' })).toBeUndefined();
});
