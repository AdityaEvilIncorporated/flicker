import { describe, expect, it } from 'vitest';
import { findItems } from './find';
import type { MenuItem } from './model';

const item = (name: string, soldOut = false): MenuItem => ({
  itemId: name,
  name,
  soldBy: 'piece',
  unitPaise: 5000,
  variants: [],
  groups: [],
  parts: [],
  taxClass: 'gst_5',
  soldOut,
});
const MENU = ['Ghee masala dosa', 'Masala dosa', 'Plain dosa', '7 Up', 'Chai (masala)'].map((n) =>
  item(n),
);
const names = (text: string, menu = MENU) => findItems(menu, text).found.map((i) => i.name);

describe('finding an item by typing', () => {
  it('leaves the menu as it is while nothing is typed', () => {
    expect(names('  ')).toEqual(MENU.map((i) => i.name));
  });
  it('puts a name that begins with it first, and else keeps the order of the menu', () => {
    expect(names('masala')).toEqual(['Masala dosa', 'Ghee masala dosa', 'Chai (masala)']);
    expect(names('DOSA')).toEqual(['Ghee masala dosa', 'Masala dosa', 'Plain dosa']);
  });
  it('knows initials', () => {
    expect(names('md')).toEqual(['Masala dosa']);
    expect(names('gmd')).toEqual(['Ghee masala dosa']);
  });
  it('puts what is sold out last', () => {
    expect(names('dosa', [item('Dosa', true), item('Set dosa')])).toEqual(['Set dosa', 'Dosa']);
  });
  it('takes a number in front as how many', () => {
    expect(findItems(MENU, '3 plain')).toMatchObject({ count: 3, found: [{ name: 'Plain dosa' }] });
    expect(findItems(MENU, '12 x md')).toMatchObject({ count: 12 });
    expect(findItems(MENU, '0 plain')).toMatchObject({ found: [], count: 1 });
  });
  it('does not take the number out of a name', () => {
    expect(findItems(MENU, '7 up')).toMatchObject({ count: 1, found: [{ name: '7 Up' }] });
    expect(findItems(MENU, '2 7 up')).toMatchObject({ count: 2, found: [{ name: '7 Up' }] });
  });
  it('finds nothing for a word that is nowhere', () => {
    expect(names('pizza')).toEqual([]);
    expect(names('2 pizza')).toEqual([]);
  });
});
