import { describe, expect, test } from 'vitest';
import { outNow, type Item } from '../ui/staff/model';

const item = (id: string, more: Partial<Item> = {}): Item => ({
  id,
  name: id,
  version: 1,
  categoryId: 'c',
  taxId: 't',
  photoId: null,
  description: null,
  diet: 'veg',
  soldBy: 'piece',
  channels: ['dine_in'],
  prices: { pricePaise: 100, parcelPaise: null, deliveryPaise: null },
  variants: [],
  groups: [],
  parts: [],
  soldOut: false,
  soldOutAt: null,
  ...more,
});
const mark = (soldOut: boolean) => ({ soldOut, soldOutAt: null });
const size = (id: string, soldOut: boolean) => ({
  id,
  name: id,
  pricePaise: 100,
  parcelPaise: null,
  deliveryPaise: null,
  ...mark(soldOut),
});

describe('what the screens show as out, as the server decides it', () => {
  test('every size out, or a needed choice with nothing left', () => {
    expect(outNow(item('a', { variants: [size('s', true), size('l', false)] }), [])).toBe(false);
    expect(outNow(item('a', { variants: [size('s', true), size('l', true)] }), [])).toBe(true);
    const choices = [{ id: 'x', name: 'x', pricePaise: 0, ...mark(true) }];
    const group = { id: 'g', name: 'g', max: 1, choices };
    expect(outNow(item('a', { groups: [{ ...group, min: 1 }] }), [])).toBe(true);
    expect(outNow(item('a', { groups: [{ ...group, min: 0 }] }), [])).toBe(false);
  });

  test('a combo is out while a part is', () => {
    const coffee = item('coffee', { soldOut: true });
    const combo = item('combo', { parts: [{ itemId: 'coffee', count: 1 }] });
    expect(outNow(combo, [coffee, combo])).toBe(true);
  });
});
